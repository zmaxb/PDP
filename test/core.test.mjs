import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pdp, plan, summary, Blocked } from '../src/pdp.mjs';
import { fixture } from './project.mjs';

const run = project => pdp(['-go'], project);
const resume = project => pdp(['--resume', '--profile', 'a'], project);

test('one exact alias, one command, only assigned resources and measured stages', () => {
    const p = fixture();
    for (const args of [['-GO'], ['-go', '--extra'], ['-unknown']])
        assert.equal(pdp(args, p).status, 'BLOCKED');
    assert.deepEqual(p.calls, []);
    const announced = [];
    const result = pdp(['-go'], p, (...args) => announced.push(args));
    assert.deepEqual(announced, [['-go', p.aliases.go.description]]);
    assert.equal(result.status, 'PASS');
    assert.deepEqual(p.calls, ['pin', 'compile', 'basic', 'ship']);
    assert.ok(result.children.every(item => item.durationMs >= 0));
    assert.doesNotMatch(summary(result), /extra/);
    assert.deepEqual([...plan('check/lab', {}, p).resources], []);
    assert.deepEqual([...plan('check/lab', { extra: true }, p).resources], ['special']);
    assert.equal(pdp(['check', 'lab', '--extra'], p).error, 'Missing resource special');
});

test('explicit selection never falls back or silently expands', () => {
    const p = fixture();
    for (const args of [['--component', 'front'], ['--profile', 'unknown'], ['unknown'],
        ['--profile', 'a', '--profile', 'b'], ['--profile', 'a', '--application', 'other']])
        assert.equal(pdp(['check', 'lab', ...args], p).status, 'BLOCKED');
    assert.deepEqual(p.calls, []);
    assert.deepEqual(pdp(['check', 'lab', 'other'], p).profiles, ['b']);
});

test('cycles, missing actions and invalid step order stop before work', () => {
    for (const step of ['check/lab', 'absent', 'ship']) {
        const p = fixture();
        p.contracts.absent = { action: 'missing' };
        p.contracts['check/lab'].steps.unshift(step);
        assert.equal(run(p).status, 'BLOCKED');
        assert.deepEqual(p.calls, []);
    }
});

test('FAIL and BLOCKED stop required children and cannot produce a parent PASS', () => {
    for (const [failure, status] of [[new Error('failed'), 'FAIL'], [new Blocked('blocked'), 'BLOCKED']]) {
        const p = fixture();
        p.actions.check = () => { throw failure; };
        const result = run(p);
        assert.equal(result.status, status);
        assert.equal(result.error, failure.message);
        assert.deepEqual(result.children.map(item => item.status), ['PASS', 'PASS', status, 'NOT_RUN']);
        assert.ok(!p.calls.includes('ship'));
    }
});

test('confirmation rejects incorrect suite, revision and empty results', () => {
    for (const change of [{ suite: 'other' }, { revision: 'S' }, { passed: 0 }, { failed: 1 }]) {
        const p = fixture();
        p.actions.check = () => ({ suite: 'basic', revision: 'R', passed: 1, ...change });
        assert.equal(run(p).status, 'FAIL');
        assert.ok(!p.calls.includes('ship'));
    }
});

test('new suite, warning and explicit runtime skip retain separate results', () => {
    const p = fixture();
    p.contracts.more = { action: 'check', suite: 'another' };
    p.contracts['check/lab'].steps.splice(3, 0, 'more');
    p.actions.compile = () => ({ revision: 'R', artifact: 'A', warning: 'Slow storage' });
    p.contracts.ship.allowSkip = true;
    p.actions.ship = () => ({ status: 'SKIPPED', reason: 'Already active' });
    const result = run(p);
    assert.equal(result.status, 'WARN');
    assert.equal(result.warning, 'Slow storage');
    assert.equal(result.children[3].output.suite, 'another');
    assert.equal(result.children.at(-1).status, 'SKIPPED');
    delete p.contracts.ship.allowSkip;
    assert.equal(run(p).status, 'FAIL');
});

test('independent targets share one pinned candidate, failure outranks blocker', () => {
    const p = fixture();
    p.contracts['check/lab'].steps = ['pin', 'group'];
    p.contracts.group = { independent: true, steps: ['basic', 'second', 'third'] };
    p.contracts.second = { action: 'check', profile: 'b' };
    p.contracts.third = { action: 'check', suite: 'third' };
    p.actions.check = ({ execution, candidate }, id) => {
        assert.equal(candidate, 'R');
        if (id === 'basic') throw new Blocked('unavailable');
        if (execution.profile.id === 'b') throw new Error('device error');
        return { revision: candidate, passed: 2, suite: id };
    };
    const result = run(p);
    assert.equal(result.status, 'FAIL');
    assert.deepEqual(result.children[1].children.map(x => x.status), ['BLOCKED', 'FAIL', 'PASS']);
    p.actions.pin = () => { throw new Blocked('missing shared source'); };
    assert.ok(run(p).children[1].children.every(x => x.status === 'NOT_RUN'));
});

test('resume reuses verified outputs, reconciles uncertain delivery and never repeats a write', () => {
    const p = fixture();
    p.actions.ship = () => { p.calls.push('ship'); throw new Error('connection lost'); };
    assert.equal(run(p).status, 'FAIL');
    assert.equal(resume(p).status, 'BLOCKED');
    p.reconcile = () => ({ revision: 'R', artifact: 'A' });
    const result = resume(p);
    assert.equal(result.status, 'PASS');
    assert.match(summary(result), /reused/);
    assert.ok(result.children.every(x => x.reused));
    assert.deepEqual(p.calls, ['pin', 'compile', 'basic', 'ship']);
});

test('resume continues unfinished checks and keeps saved results on mismatch', () => {
    const p = fixture();
    const check = p.actions.check;
    p.actions.check = () => ({ status: 'FAIL', error: 'test failed', uncertain: false });
    assert.equal(run(p).status, 'FAIL');
    p.actions.check = check;
    p.profiles.a.instance = 'changed';
    assert.equal(resume(p).status, 'BLOCKED');
    delete p.profiles.a.instance;
    const valid = p.confirmed;
    p.confirmed = (action, ...args) => action !== 'compile' && valid(action, ...args);
    assert.equal(resume(p).status, 'BLOCKED');
    p.confirmed = valid;
    assert.equal(resume(p).status, 'PASS');
    assert.deepEqual(p.calls, ['pin', 'compile', 'basic', 'ship']);
});

test('second project reads a Markdown contract with a different action and no checkpoint', t => {
    const operations = mkdtempSync(join(tmpdir(), 'pdp-'));
    t.after(() => rmSync(operations, { recursive: true }));
    writeFileSync(join(operations, 'inspect.md'), '# Inspect\n\n```json\n{"action":"count","environment":"desk"}\n```\n');
    const project = {
        operations, general: { 'default-desk': 'local' }, environments: { desk: {} },
        profiles: { local: { application: 'notes', environment: 'desk' } },
        applications: { notes: { components: ['index'] } },
        actions: { count: () => ({ count: 4 }) }, confirmed: (_, output) => output.count === 4,
    };
    assert.equal(pdp(['inspect'], project).status, 'PASS');
    assert.equal(pdp(['--resume'], project).status, 'BLOCKED');
});

test('CLI reports the result and the summary', () => {
    const output = spawnSync(process.execPath, ['src/pdp.mjs', 'test/project.mjs', '-go'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(output.status, 0, output.stderr);
    assert.equal(JSON.parse(output.stdout).status, 'PASS');
    assert.match(output.stderr, /-go Check the lab candidate/);
    assert.match(output.stderr, /Total . PASS/);
});

test('a candidate transition must be confirmed against its predecessor and prior evidence', () => {
    const p = fixture();
    p.contracts.publish = { action: 'publish' };
    p.contracts['check/lab'].steps.splice(3, 0, 'publish');
    p.actions.publish = () => ({ candidate: 'S', tested: 'wrong' });
    const confirm = p.confirmed;
    p.confirmed = (action, output, candidate, request, step, block) => action === 'publish'
        ? output.tested === candidate && block.outputs.get('0.2').revision === candidate
        : confirm(action, output, candidate, request, step);
    assert.equal(run(p).status, 'FAIL');
    assert.ok(!p.calls.includes('ship'));
    p.actions.publish = () => ({ candidate: 'S', tested: 'R' });
    const result = run(p);
    assert.equal(result.status, 'PASS');
    assert.equal(result.children.at(-1).output.revision, 'S');
});

test('missing checkpoint storage stops execution before the next write', () => {
    const p = fixture();
    p.checkpoint.save = () => { throw new Error('disk full'); };
    assert.match(run(p).error, /disk full/);
    assert.deepEqual(p.calls, []);
});

test('resume preserves confirmed independent deliveries and repeats only unfinished work', () => {
    const p = fixture();
    p.contracts['check/lab'].steps = ['pin', 'group'];
    p.contracts.group = { independent: true, steps: ['basic', 'other'] };
    p.contracts.other = { action: 'check', profile: 'b', suite: 'other' };
    const check = p.actions.check;
    p.actions.check = (block, id, step) => id === 'basic'
        ? { status: 'BLOCKED', error: 'offline', uncertain: false } : check(block, id, step);
    assert.equal(run(p).status, 'BLOCKED');
    p.actions.check = check;
    assert.equal(resume(p).status, 'PASS');
    assert.deepEqual(p.calls, ['pin', 'other', 'basic']);
});
