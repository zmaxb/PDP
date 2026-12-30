import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { repository } from '../gitflow/source.mjs';
import { aliases, pruneFeatures, runGitFlow } from '../gitflow/index.mjs';
import { Blocked } from '../src/pdp.mjs';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const commit = (root, file, text) => {
    writeFileSync(join(root, file), text + '\n');
    git(root, 'add', file);
    git(root, 'commit', '-qm', text);
    return git(root, 'rev-parse', 'HEAD');
};

function fixture(t) {
    const dir = mkdtempSync(join(tmpdir(), 'pdp-git-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const root = join(dir, 'work'), origin = join(dir, 'remote.git'), state = join(dir, 'state');
    mkdirSync(state);
    git(dir, 'init', '--bare', '-b', 'main', origin);
    git(dir, 'init', '-b', 'main', root);
    const local = (...args) => git(root, ...args);
    local('config', 'user.name', 'Test');
    local('config', 'user.email', 'test@localhost');
    local('config', 'commit.gpgSign', 'false');
    local('remote', 'add', 'origin', origin);
    const base = commit(root, 'base', 'initial');
    local('branch', 'dev');
    local('push', 'origin', 'main', 'dev');
    local('switch', '-qc', 'feature/a');
    const a = commit(root, 'a', 'alpha');
    local('switch', '-qc', 'feature/b', 'dev');
    const b = commit(root, 'b', 'beta');
    const calls = [];
    let saved;
    const project = {
        root, state, git: { remote: 'origin', dev: 'dev', main: 'main', feature: 'feature/' },
        message: 'Integrate two features',
        environments: { prev: {}, dev: {}, prod: {} },
        general: {}, applications: { web: { components: ['server', 'web-client'] } }, profiles: {},
        checkpoint: {
            save: data => { saved = structuredClone(data); },
            load: () => structuredClone(saved),
            applicable: () => true,
            complete: () => { saved = undefined; },
        },
        resolve() {},
        actions: {},
        confirmed: (_, output, candidate) => output.revision === candidate.revision,
    };
    for (const [environment, driver] of Object.entries({ prev: 'review', dev: 'dev', prod: 'production' })) {
        project.general['default-' + environment] = environment + '-web';
        project.profiles[environment + '-web'] = { application: 'web', environment, driver };
    }
    for (const application of ['linux', 'windows', 'macos', 'ios', 'android']) {
        project.applications[application] = { components: [application] };
        for (const env of ['dev', 'prod', 'prod-personal']) {
            const environment = env.split('-')[0];
            const key = environment + '-' + application + (env.endsWith('personal') ? '-personal' : '');
            project.profiles[key] = { application, environment, driver: 'native', explicit: key.endsWith('personal') };
        }
    }
    for (const action of ['build', 'test', 'deploy', 'verify', 'public']) {
        project.actions[action] = ({ candidate }, id) => {
            calls.push([id, candidate.revision]);
            return { revision: candidate.revision };
        };
    }
    return { project, root, origin, local, calls, a, b, base,
        run: (...args) => runGitFlow(args, project), tip: branch => git(origin, 'rev-parse', branch) };
}

function pass(result) {
    assert.equal(result.status, 'PASS', result.error);
    return result;
}

test('exact alias vectors, current, explicit and composed Preview preserve local refs', t => {
    const { run, a, b, local, base, tip } = fixture(t);
    assert.deepEqual(Object.fromEntries(Object.entries(aliases).map(([k,v]) => [k, v.args])), {
        status: ['status'], prune: ['prune','dev'], commit: ['commit','current'], commits: ['commit','all'], pupc: ['update','prev-checked','--commit'],
        pupsc: ['update','prev-checked','--all-features','--commit'], dupc: ['update','dev-checked','--commit'],
        dupsc: ['update','dev-checked','--all-features','--commit'],
        pup: ['update', 'prev-checked'], pups: ['update', 'prev-checked', '--all-features'],
        dup: ['update', 'dev-checked'], dups: ['update', 'dev-checked', '--all-features'], prerelease: ['prerelease', 'dev'],
        release: ['release', 'prod'], public: ['public', 'personal'],
    });
    const pup = pass(run('-pup'));
    assert.equal(pup.children[0].output.revision, b);
    assert.deepEqual(pup.children.map(s => s.id), ['prepare/prev','build/prev','test/basic','deploy/prev','verify/prev']);
    const single = pass(run('update','prev','web','--branch','feature/a'));
    assert.equal(single.children[0].output.revision, a);
    assert.equal(single.children.length, 4);
    const all = pass(run('-pups')).children[0].output;
    assert.deepEqual(all.inputs.map(i => i.sha), [a,b]);
    assert.equal(pass(run('update','prev','--branch','feature/a','--branch','feature/b')).children[0].output.tree,
        all.tree);
    assert.equal(local('rev-parse','HEAD'), b);
    assert.equal(tip('dev'), base);
});

test('current DEV integration preserves remote changes and excludes other features', t => {
    const { run, local, root, tip, a, b, origin } = fixture(t);
    local('switch', 'dev');
    const base = commit(root, 'remote', 'independent');
    local('push', 'origin', 'dev');
    for (const alias of ['-dup', '-dupc']) assert.equal(run(alias).status, 'BLOCKED');
    assert.equal(tip('dev'), base);
    local('switch', 'feature/b');
    const first = pass(run('-dup'));
    assert.deepEqual(first.children[0].output.inputs, [{ branch: 'feature/b', sha: b }]);
    assert.deepEqual(first.children.map(step => step.id), ['prepare/dev', 'squash/dev', 'build/dev',
        'test/basic', 'publish/dev', 'deploy/dev', 'verify/dev', 'sync/local-dev']);
    assert.equal(git(origin, 'rev-parse', 'dev^'), base);
    assert.equal(git(origin, 'ls-tree', '--name-only', 'dev'), 'b\nbase\nremote');
    assert.equal(git(origin, 'log', '-1', '--format=%(trailers:key=PDP-Feature,valueonly)', 'dev'), 'feature/b ' + b);
    const integrated = tip('dev');
    assert.equal(pass(run('-dup')).children[1].output.created, false);
    assert.equal(tip('dev'), integrated);
    assert.equal(local('rev-parse', 'feature/a'), a);
    assert.equal(local('rev-parse', 'feature/b'), b);
    pass(run('-dups'));
    assert.equal(git(origin, 'show', 'dev:a'), 'alpha');
});

test('DEV commit scope follows the selected feature worktrees', t => {
    const { run, root, local, a, origin } = fixture(t);
    const other = join(root, '..', 'other');
    local('worktree', 'add', other, 'feature/a');
    writeFileSync(join(other, 'a'), 'pending');
    writeFileSync(join(root, 'b'), 'current');
    const current = pass(run('-dupc'));
    assert.deepEqual(current.children[0].output.inputs, current.children[1].output.inputs);
    assert.equal(local('rev-parse', 'feature/a'), a);
    assert.equal(git(other, 'status', '--porcelain'), 'M a');
    assert.equal(git(origin, 'show', 'dev:b'), 'current');
    assert.equal(git(origin, 'ls-tree', '--name-only', 'dev', 'a'), '');
    writeFileSync(join(root, 'b'), 'next');
    const all = pass(run('-dupsc'));
    assert.equal(all.children[0].output.changes.length, 2);
    assert.equal(git(origin, 'show', 'dev:a'), 'pending');
    assert.equal(git(origin, 'show', 'dev:b'), 'next');
});

test('one squash, repeat, incremental changes and intervening DEV content', t => {
    const { run, a, b, local, base, tip, root, origin } = fixture(t);
    const first = pass(run('-dups'));
    const sha = tip('dev');
    assert.equal(first.children.length, 8);
    assert.equal(first.children.at(-1).id, 'sync/local-dev');
    assert.equal(local('rev-parse', 'dev'), sha);
    assert.equal(local('rev-parse', 'origin/dev'), sha);
    assert.equal(local('symbolic-ref', '--short', 'HEAD'), 'feature/b');
    assert.equal(git(origin,'show','-s','--format=%P',sha), base);
    const message = git(origin,'log','-1','--format=%B',sha);
    for (const [branch, rev] of [['a',a],['b',b]]) {
        assert.ok(message.includes('PDP-Feature: feature/' + branch + ' ' + rev));
        assert.equal(local('rev-parse','feature/'+branch),rev);
    }
    const repeat = pass(run('-dups'));
    assert.equal(repeat.children[1].output.created, false);
    assert.equal(repeat.children.at(-1).output.changed, false);
    assert.equal(tip('dev'), sha);
    local('fetch','origin');
    local('switch','--detach','origin/dev');
    const external = commit(root, 'a', 'external');
    local('push','origin','HEAD:dev');
    local('switch','feature/b');
    commit(root,'b','new');
    pass(run('-dups'));
    assert.equal(git(origin,'rev-parse','dev^'), external);
    assert.equal(git(origin,'show','dev:a'), 'external');
    assert.equal(git(origin,'show','dev:b'), 'new');
    assert.equal(tip('main'),base);
});

test('conflict pauses, staged resolution and original message survive resume', t => {
    const { root, local, run, project, origin } = fixture(t);
    commit(root,'a','conflicting');
    const result = run('-dups');
    assert.equal(result.status,'BLOCKED',result.error);
    const { source } = result.children[0].output.pending;
    assert.equal(run('--resume').status,'BLOCKED');
    writeFileSync(join(source,'a'),'resolved\n');
    git(source,'add','a');
    project.message = 'different';
    const old = local('rev-parse','HEAD');
    commit(root,'other','later');
    assert.equal(run('--resume').status,'BLOCKED');
    assert.equal(readFileSync(join(source,'a'),'utf8'),'resolved\n');
    local('update-ref','refs/heads/feature/b',old);
    local('restore','--staged','--worktree','.');
    pass(run('--resume'));
    assert.equal(git(origin,'show','dev:a'),'resolved');
    assert.equal(git(origin,'log','-1','--format=%s','dev'),'Integrate two features');
});

test('failed tests stop publication, resume after push preserves completed actions', t => {
    const { run, project, tip, base, calls } = fixture(t);
    const { test, deploy } = project.actions;
    project.actions.test = () => ({ status:'FAIL', error:'suite failed', uncertain:false });
    assert.equal(run('-dups').status,'FAIL');
    assert.equal(tip('dev'),base);
    project.actions.test = test;
    project.actions.deploy = () => ({ status:'BLOCKED', error:'offline', uncertain:false });
    assert.equal(run('--resume').status,'BLOCKED');
    const sha = tip('dev');
    assert.notEqual(sha,base);
    project.actions.deploy = deploy;
    pass(run('--resume'));
    assert.equal(tip('dev'),sha);
    assert.deepEqual(calls.map(c=>c[0]),['build/dev','test/basic','deploy/dev','verify/dev']);
});

test('prerelease stays on DEV and personal delivery stays on main despite a missing destination', t => {
    const { run, project, calls, base } = fixture(t);
    pass(run('-dups'));
    calls.length = 0;
    const pre = pass(run('-prerelease'));
    assert.equal(pre.children.length,20);
    assert.ok(calls.every(c => c[1] === pre.children[0].output.revision));
    calls.length = 0;
    project.resolve = (_, step) => { if (step.id === 'public/personal-windows') throw new Blocked('No EXE'); };
    const result = run('-public');
    assert.equal(result.status,'BLOCKED',result.error);
    assert.deepEqual(calls.map(c=>c[0]),['public/personal-linux','public/personal-macos','public/personal-android','public/personal-ios']);
    assert.ok(calls.every(c=>c[1]===base));
});

function production(f) {
    const { project, local, tip } = f;
    const events = [];
    let merged;
    project.production = {
        releaseHead({ head, tree }) {
            events.push('versions');
            return { head, tree };
        },
        preparePR() { events.push('preparePR'); },
        approvedPR(candidate) {
            events.push('approve:' + candidate.scope);
            return { number: 7, approvalSha256: 'test-receipt' };
        },
        merge(pr, candidate) {
            assert.equal(pr.number,7);
            events.push('merge');
            local('fetch','origin');
            const sha = local('commit-tree',candidate.tree,'-p',candidate.base,'-p',candidate.head,'-m','Merge approved PR');
            local('push','origin',sha + ':main');
            assert.equal(tip('main'),sha);
            merged = { merged:true, sha };
            return merged;
        },
        mergedPR: () => merged,
    };
    return events;
}

test('Release resumes after an interrupted PR response, checks parents and tree, then packages main', t => {
    const f = fixture(t);
    const { run, project, tip, calls } = f;
    pass(run('-dups'));
    calls.length = 0;
    const events = production(f);
    const merge = project.production.merge;
    project.production.merge = (...args) => { merge(...args); throw new Error('lost response'); };
    const first = run('-release');
    assert.equal(first.status,'FAIL',first.error);
    assert.equal(first.error,'lost response');
    assert.equal(first.children.length,25);
    assert.ok(calls.every(c => c[1] === tip('dev')));
    calls.length = 0;
    pass(run('--resume','--profile','prod-web'));
    assert.deepEqual(events,['versions','preparePR','approve:server,desktop','approve:server,desktop','merge']);
    assert.deepEqual(calls.map(c=>c[0]),['build/prod','build/prod','build/package-prod','deploy/prod','verify/prod','public/release-prod']);
    assert.ok(calls.every(c => c[1] === tip('main')));
});

test('Production Update uses the server PR without release versioning, product tests or public assets', t => {
    const f = fixture(t);
    pass(f.run('-dups'));
    const events = production(f);
    f.calls.length = 0;
    pass(f.run('update','prod','web'));
    assert.deepEqual(events,['approve:server','merge']);
    assert.deepEqual(f.calls.map(c=>c[0]),['build/prod','build/package-prod','deploy/prod','verify/prod']);
});

test('a different approval blocks Release before merge', t => {
    const f = fixture(t);
    pass(f.run('-dups'));
    production(f);
    let count = 0;
    f.project.production.approvedPR = () => ({ number: ++count, approvalSha256:'test' });
    assert.match(f.run('-release').error, /approval changed/);
    assert.equal(f.tip('main'), f.base);
});

test('standalone operations use their own pinned source, never implicitly deploy', t => {
    const { run, calls } = fixture(t);
    pass(run('build','dev','linux'));
    pass(run('test','prev','web'));
    pass(run('test','dev','web'));
    pass(run('test','prod','web'));
    pass(run('public','prod','web'));
    assert.deepEqual(calls.map(c=>c[0]), ['build/dev','test/basic','test/basic','test/basic',
        'test/integration/server','test/e2e/web','public/prod']);
});

test('formal suite and component selection retains the requested environment', t => {
    const { run, calls, base } = fixture(t);
    pass(run('test','prev','web','--integration','--components','server'));
    pass(run('test','prod','web','--e2e'));
    assert.equal(run('test','prev','--integration','--e2e').status,'BLOCKED');
    assert.deepEqual(calls.map(c=>c[0]), ['test/integration/server','test/e2e/web']);
    assert.equal(calls[1][1],base);
});

test('rewritten feature history blocks composition without publishing a guess', t => {
    const { run, root, local, tip } = fixture(t);
    pass(run('-dups'));
    const integrated = tip('dev');
    local('switch','--detach','main');
    const rewritten = commit(root,'b','replacement');
    local('update-ref','refs/heads/feature/b',rewritten);
    const result = run('-pups');
    assert.equal(result.status,'BLOCKED');
    assert.match(result.error,/no longer descends/);
    assert.equal(tip('dev'),integrated);
});

test('missing squash text can be supplied on explicit resume without recomposing', t => {
    const { run, project, origin } = fixture(t);
    delete project.message;
    const initial = run('-dups');
    assert.equal(initial.status,'BLOCKED');
    project.message = 'Publish existing candidate';
    const result = pass(run('--resume'));
    assert.equal(result.children[0].reused,true);
    assert.equal(git(origin,'log','-1','--format=%s','dev'),project.message);
});

test('checked DEV fast-forwards its clean linked worktree without switching the caller', t => {
    const { run, root, local, tip, b } = fixture(t);
    const path = join(root, '..', 'dev worktree');
    local('worktree', 'add', path, 'dev');
    const sync = pass(run('-dups')).children.at(-1);
    assert.equal(sync.output.changed, true);
    assert.equal(git(path, 'rev-parse', 'HEAD'), tip('dev'));
    assert.equal(git(path, 'status', '--porcelain'), '');
    assert.equal(readFileSync(join(path, 'a'), 'utf8'), 'alpha\n');
    assert.equal(local('rev-parse', 'HEAD'), b);
});

test('dirty DEV produces WARN and preserves the index, working files and untracked files', t => {
    const { run, root, local, tip, base } = fixture(t);
    const path = join(root, '..', 'dev');
    local('worktree', 'add', path, 'dev');
    writeFileSync(join(path, 'base'), 'staged');
    git(path, 'add', 'base');
    writeFileSync(join(path, 'base'), 'unstaged');
    writeFileSync(join(path, 'a'), 'untracked');
    const result = run('-dups');
    assert.equal(result.status, 'WARN');
    assert.equal(result.children.at(-1).status, 'WARN');
    assert.match(result.warning, /Uncommitted changes/);
    assert.equal(local('rev-parse', 'dev'), base);
    assert.equal(local('rev-parse', 'origin/dev'), tip('dev'));
    assert.notEqual(tip('dev'), base);
    assert.equal(git(path, 'show', ':base'), 'staged');
    assert.equal(readFileSync(join(path, 'base'), 'utf8'), 'unstaged');
    assert.equal(readFileSync(join(path, 'a'), 'utf8'), 'untracked');
});

test('divergent local DEV commits survive a successful remote update', t => {
    const { run, root, local, tip } = fixture(t);
    local('switch', 'dev');
    const own = commit(root, 'work', 'local only');
    local('switch', 'feature/b');
    const result = run('-dups');
    assert.equal(result.status, 'WARN');
    assert.match(result.warning, /cannot fast-forward/);
    assert.equal(local('rev-parse', 'dev'), own);
    assert.notEqual(tip('dev'), own);
});

test('unavailable linked worktree never falls back to changing its branch ref', t => {
    const { run, root, local, base } = fixture(t);
    const path = join(root, '..', 'unavailable');
    local('worktree', 'add', path, 'dev');
    rmSync(path, { recursive: true });
    assert.equal(run('-dups').status, 'WARN');
    assert.equal(local('rev-parse', 'dev'), base);
});

test('failed verification delays local synchronization until explicit resume', t => {
    const { run, project, local, tip, base } = fixture(t);
    const verify = project.actions.verify;
    project.actions.verify = () => ({ status: 'FAIL', error: 'wrong revision', uncertain: false });
    const result = run('-dups');
    assert.equal(result.status, 'FAIL');
    assert.equal(result.children.at(-1).status, 'NOT_RUN');
    assert.equal(local('rev-parse', 'dev'), base);
    project.actions.verify = verify;
    pass(run('--resume'));
    assert.equal(local('rev-parse', 'dev'), tip('dev'));
});

test('a concurrent remote change cannot substitute another revision during local sync', t => {
    const { run, project, local, origin, tip, base } = fixture(t);
    project.actions.verify = ({ candidate }) => {
        const next = git(candidate.source, '-c', 'user.name=Test', '-c', 'user.email=test@localhost',
            'commit-tree', candidate.tree, '-p', candidate.revision, '-m', 'Concurrent update');
        git(candidate.source, 'push', origin, next + ':dev');
        return { revision: candidate.revision };
    };
    const result = run('-dups');
    assert.equal(result.status, 'WARN');
    assert.match(result.warning, /Remote DEV moved/);
    assert.equal(local('rev-parse', 'dev'), base);
    assert.equal(local('rev-parse', 'origin/dev'), tip('dev'));
});

test('standalone DEV selects the current feature unless all features are requested', t => {
    const { run, local, tip, origin, base, a, b } = fixture(t);
    const current = pass(run('update', 'dev'));
    assert.deepEqual(current.children[0].output.inputs, [{ branch: 'feature/b', sha: b }]);
    assert.deepEqual(current.children.map(step => step.id),
        ['prepare/dev', 'squash/dev', 'build/dev', 'publish/dev', 'deploy/dev', 'verify/dev']);
    assert.equal(git(origin, 'ls-tree', '--name-only', 'dev'), 'b\nbase');
    const first = tip('dev');
    assert.equal(pass(run('update', 'dev', 'web')).children[1].output.created, false);
    local('switch', 'dev');
    assert.equal(run('update', 'dev').status, 'BLOCKED');
    assert.equal(tip('dev'), first);
    const all = pass(run('update', 'dev', 'web', '--all-features'));
    assert.deepEqual(all.children[0].output.inputs.map(input => input.sha), [a, b]);
    assert.equal(git(origin, 'rev-parse', 'dev^'), first);
    assert.equal(git(origin, 'ls-tree', '--name-only', 'dev'), 'a\nb\nbase');
    assert.equal(local('rev-parse', 'dev'), base);
});

test('checked DEV advances the current DEV worktree even without a new squash', t => {
    const { run, local, tip, base } = fixture(t);
    pass(run('update', 'dev', '--all-features', '--message', 'Publish without local sync'));
    assert.equal(local('rev-parse', 'dev'), base);
    local('switch', 'dev');
    const result = pass(run('-dups'));
    assert.equal(result.children[1].output.created, false);
    assert.equal(result.children.at(-1).output.changed, true);
    assert.equal(local('rev-parse', 'HEAD'), tip('dev'));
    assert.equal(local('status', '--porcelain'), '');
});

test('Commit selects current or all worktrees, preserves other branches and skips clean tips', t => {
    const { run, project, local, a, root, tip, base } = fixture(t);
    const other = join(root, '..', 'other tree');
    local('worktree','add',other,'feature/a');
    writeFileSync(join(other,'new file'),'other');
    writeFileSync(join(root,'b'),'edited');
    local('add','b');
    local('rm','base');
    writeFileSync(join(root,'new'),'new');
    project.commitMessages = { 'feature/b': { type: 'fix', summary: 'Replace base with new' } };
    const first = pass(run('-commit'));
    assert.equal(first.output.changes.length, 1);
    assert.equal(local('log','-1','--format=%s'), 'fix(b): Replace base with new');
    assert.equal(local('status','--porcelain'), '');
    assert.equal(local('rev-parse','feature/a'), a);
    assert.equal(pass(run('-commits')).output.changes[0].branch,'feature/a');
    assert.equal(git(other,'status','--porcelain'),'');
    assert.deepEqual(pass(run('-commits')).output.changes, []);
    assert.equal(tip('dev'),base);
    local('switch','dev');
    assert.equal(run('-commit').status,'BLOCKED');
});

test('Commit accepts project .npmrc settings, environment references and deletion', t => {
    const { run, root, local } = fixture(t);
    mkdirSync(join(root, 'desktop'));
    const file = join(root, 'desktop/.npmrc');
    const config = '# project defaults\nomit=peer\n//example.org/:_authToken=${NPM_TOKEN}';
    writeFileSync(file, config);
    pass(run('-commit'));
    assert.equal(local('show', 'HEAD:desktop/.npmrc'), config);
    rmSync(file);
    pass(run('-commit'));
    assert.equal(local('ls-files', 'desktop/.npmrc'), '');
});

test('Commit leaves file policy to the project and respects ignored files', t => {
    const { run, root, local } = fixture(t);
    writeFileSync(join(root, '.gitignore'), '.env.local\n');
    writeFileSync(join(root, '.env.local'), 'ignored fixture');
    writeFileSync(join(root, '.env'), 'MODE=test');
    writeFileSync(join(root, 'example.key'), '-----BEGIN PRIVATE KEY-----\nfixture header only');
    pass(run('-commit'));
    assert.equal(local('show', 'HEAD:.env'), 'MODE=test');
    assert.match(local('show', 'HEAD:example.key'), /fixture header only/);
    assert.equal(local('ls-files', '.env.local'), '');
});

test('Commit honors a rejecting project hook', t => {
    const { run, root, local, b } = fixture(t);
    const hooks = join(root, '.git', 'test-hooks');
    mkdirSync(hooks);
    local('config', 'core.hooksPath', hooks);
    writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\necho project-policy >&2\nexit 1\n', { mode: 0o755 });
    writeFileSync(join(root, '.npmrc'), 'omit=peer');
    const result = run('-commit');
    assert.equal(result.status, 'FAIL');
    assert.match(result.error, /project-policy/);
    assert.equal(local('rev-parse', 'HEAD'), b);
    assert.equal(local('show', ':.npmrc'), 'omit=peer');
});

test('Commit checks every worktree before writes and stops the checked update on partial staging', t => {
    const { run, root, local, a, calls } = fixture(t);
    const other = join(root,'..','other');
    local('worktree','add',other,'feature/a');
    writeFileSync(join(other,'a'),'edits');
    writeFileSync(join(root, 'b'), 'staged');
    local('add', 'b');
    writeFileSync(join(root, 'b'), 'unstaged');
    const result = run('-dupsc');
    assert.equal(result.status,'BLOCKED');
    assert.ok(result.children.slice(1).every(item => item.status === 'NOT_RUN'));
    assert.equal(local('rev-parse','feature/a'),a);
    assert.deepEqual(calls,[]);
});

for (const alias of ['-pupc','-pupsc','-dupsc']) test(alias + ' commits before pinning the checked source', t => {
    const { run, root, local, calls, tip } = fixture(t);
    writeFileSync(join(root,'new'),'change');
    const result = pass(run(alias));
    const [saved, prepared] = result.children;
    assert.equal(saved.id,'commit/features');
    assert.deepEqual(prepared.output.inputs, saved.output.inputs);
    assert.equal(saved.output.inputs.length, alias === '-pupc' ? 1 : 2);
    assert.equal(saved.output.changes[0].revision,local('rev-parse','HEAD'));
    assert.equal(calls.filter(([id]) => id === 'test/basic').length,1);
    if (alias === '-dupsc') assert.equal(tip('dev'),local('rev-parse','dev'));
});

test('Conventions render project overrides and omit empty optional sections', async () => {
    const { naming, render, format } = await import('../conventions/index.mjs');
    const rules = naming({ pullRequests: { release: 'Ship {version}' } });
    assert.equal(format(rules.pullRequests.release, { version: '1' }), 'Ship 1');
    assert.equal(rules.commits.subject, '{type}({scope}): {summary}');
    assert.equal(rules.branches, undefined);
    assert.equal(render('pull-request', { summary: 'One change' }), '## Summary\nOne change');
    assert.equal(render('commit',{ subject: 'Subject' }), 'Subject');
});

test('Commit blocks partial staging without changing the index or HEAD', t => {
    const { run, root, local, b } = fixture(t);
    writeFileSync(join(root,'b'),'staged');
    local('add','b');
    writeFileSync(join(root,'b'),'worktree');
    assert.equal(run('-commit').status,'BLOCKED');
    assert.equal(local('show',':b'),'staged');
    assert.equal(local('rev-parse','HEAD'),b);
});

test('Resume after a failed test reuses the saved feature commits', t => {
    const { run, root, local, project, tip, base } = fixture(t);
    writeFileSync(join(root,'new'),'work');
    const test = project.actions.test;
    project.actions.test = () => ({ status: 'FAIL', error: 'controlled failure', uncertain: false });
    assert.equal(run('-dupsc').status,'FAIL');
    const saved = local('rev-parse','HEAD');
    assert.equal(tip('dev'),base);
    project.actions.test = test;
    const result = pass(run('--resume'));
    assert.equal(result.children[0].reused,true);
    assert.equal(local('rev-parse','HEAD'), saved);
});

test('structured feature and squash text reaches real Git commits with both trailers', t => {
    const { project, run, root, local, origin } = fixture(t);
    delete project.message;
    project.commitMessages = { 'feature/b': { type: 'feat', summary: 'Add a file', body: 'Include the second input.' } };
    project.squash = { summary: 'Integrate two branches', changes: ['Include alpha', 'Add a file'] };
    writeFileSync(join(root, 'second'), 'input');
    pass(run('-dupsc'));
    assert.equal(local('log','-1','--format=%B'), 'feat(b): Add a file\n\nInclude the second input.');
    assert.equal(git(origin,'log','-1','--format=%B','dev'),
        'Integrate two branches\n\n- Include alpha\n- Add a file\n\n' +
        ['a','b'].map(key => 'PDP-Feature: feature/' + key + ' ' + local('rev-parse','feature/' + key)).join('\n'));
});

test('owner text takes priority over project templates', t => {
    const { project, run, root, local, origin } = fixture(t);
    project.commitMessages = { 'feature/b': 'Owner text' };
    project.conventions = { templates: { commit: 'Ignored', squash: 'Ignored' } };
    project.squash = { summary: 'Generated' };
    writeFileSync(join(root, 'second'), 'input');
    pass(run('update','dev-checked','--commit','--message','Owner integration'));
    assert.equal(local('log','-1','--format=%s'), 'Owner text');
    assert.equal(git(origin,'log','-1','--format=%s','dev'), 'Owner integration');
});

test('release notes omit empty sections and preserve the original evidence', async () => {
    const { render } = await import('../conventions/index.mjs');
    const notes = render('release-notes', { project: 'Demo', version: '1', features: ['Search'],
        improvements: [], fixes: ['Keep selection'], downloads: ['[Linux](https://example.org)'] });
    assert.equal(notes, "# Demo 1\n\n## What's New\n- Search\n\n## Bug Fixes\n- Keep selection\n\n## Downloads\n- [Linux](https://example.org)");
    assert.equal(render('pull-request', { summary:'Demo', changes:['Initial import'], verification:'2 passed' }),
        '## Summary\nDemo\n\n## Changes\n- Initial import\n\n## Verification\n2 passed');
});

test('Release PR combines project title and public notes without invented verification', async () => {
    const { releasePR } = await import('../conventions/index.mjs');
    const versions = { project: 'Demo', version: '2' };
    const rules = { naming: { pullRequests: { release: 'Ship {project} {version}' } } };
    assert.deepEqual(releasePR(versions, { improvements: ['Faster search'] }, rules),
        { title: 'Ship Demo 2', body: '## Summary\nShip Demo 2\n\n## Improvements\n- Faster search' });
    assert.equal(releasePR(versions, '## Owner text').body, '## Summary\nRelease Demo 2\n\n## Owner text');
    assert.throws(() => releasePR(versions, {}), /Missing release notes/);
});

test('prune removes ordinary and squash integrations on both sides only on explicit request', t => {
    const { run, local, root, origin, tip, base, a, b, calls } = fixture(t);
    const tree = join(root, '..', 'linked feature');
    local('worktree','add',tree,'feature/a');
    local('push','origin','feature/a','feature/b', 'dev:refs/heads/feature/remote-only');
    local('branch','feature/local-only','dev');
    local('branch','fix/keep','dev');
    pass(run('-dups'));
    assert.equal(local('rev-parse','feature/a'),a);
    assert.equal(tip('feature/b'),b);
    const dev = tip('dev');
    local('switch','dev');
    calls.length = 0;
    const result = pass(run('-prune'));
    assert.equal(result.output.revision,dev);
    assert.equal(result.output.branches.length,4);
    assert.ok(result.output.branches.every(item => item.result === 'DELETED'));
    assert.equal(local('branch','--list','feature/*'),'');
    assert.equal(git(origin,'branch','--list','feature/*'),'');
    assert.equal(existsSync(tree),false);
    assert.equal(local('rev-parse','fix/keep'),base);
    assert.equal(tip('main'),base);
    assert.equal(tip('dev'),dev);
    assert.deepEqual(calls,[]);
    assert.deepEqual(pass(run('prune','dev')).output.branches,[]);
});

test('prune protects both the primary and calling worktrees', t => {
    const { run, project, local, root, a, b, tip } = fixture(t);
    const tree = join(root, '..', 'caller');
    local('worktree', 'add', tree, 'feature/a');
    local('push', 'origin', 'feature/a', 'feature/b');
    pass(run('-dups'));
    const result = pass(runGitFlow(['-prune'], { ...project, root: tree }));
    assert.equal(result.output.branches.length, 2);
    for (const item of result.output.branches) {
        assert.equal(item.result, 'KEPT');
        assert.match(item.reason, /Primary or calling/);
    }
    assert.equal(tip('feature/a'), a);
    assert.equal(tip('feature/b'), b);
    assert.equal(git(tree, 'rev-parse', 'HEAD'), a);
    assert.equal(local('rev-parse', 'HEAD'), b);
});

test('prune keeps both copies when the local tip advances after integration', t => {
    const { run, local, root, a, tip } = fixture(t);
    const tree = join(root, '..', 'other');
    local('worktree', 'add', tree, 'feature/a');
    local('push', 'origin', 'feature/a');
    pass(run('-dups'));
    const next = commit(tree,'unsaved','new changes');
    local('switch','dev');
    const kept = pass(run('-prune')).output.branches.find(i=>i.branch === 'feature/a');
    assert.equal(kept.result,'KEPT');
    assert.equal(local('rev-parse','feature/a'),next);
    assert.equal(tip('feature/a'),a);
});

test('prune uses remote DEV, preserves newer remote work and ignores a local-only merge', t => {
    const { run, local, root, tip, a, b } = fixture(t);
    local('push','origin','feature/a','feature/b');
    const remoteTip = commit(root,'b','new remote work');
    local('push','origin','feature/b');
    local('switch','dev');
    local('branch','-f','feature/b',b);
    local('merge','--ff-only','feature/a');
    const kept = pass(run('-prune')).output.branches;
    assert.ok(kept.every(item=>item.result === 'KEPT'));
    assert.equal(local('rev-parse','feature/a'),a);
    local('push','origin','dev');
    pass(run('-prune'));
    assert.equal(local('branch','--list','feature/a'),'');
    assert.equal(tip('feature/b'),remoteTip);
    assert.equal(local('rev-parse','feature/b'),b);
    assert.equal(run('prune','prod').status,'BLOCKED');
    assert.equal(run('-prune','--all-features').status,'BLOCKED');
});

function pruneFixture(t) {
    const f = fixture(t);
    const tree = join(f.root, '..', 'working feature');
    const branch = 'feature/new';
    f.local('worktree', 'add', '-b', branch, tree, 'dev');
    f.local('push', 'origin', branch);
    const repo = repository(f.project);
    const at = (...args) => git(tree, ...args);
    function kept(pattern) {
        const result = pruneFeatures(repo);
        assert.equal(result.status, undefined, result.error);
        const row = result.branches.find(item => item.branch === branch);
        assert.equal(row.result, 'KEPT');
        assert.match(row.reason, pattern);
        assert.equal(f.local('rev-parse', branch), f.base);
        assert.equal(f.tip(branch), f.base);
        assert.deepEqual(result.changes, []);
    }
    return { ...f, tree, branch, at, repo, kept };
}

test('Status and Prune agree on ignored files, directories and external links', t => {
    const { run, at, root, tree, branch, local, origin } = pruneFixture(t);
    writeFileSync(join(root, '.git/info/exclude'), '.env\nbuild/\nsettings\n');
    writeFileSync(join(tree, '.env'), 'local fixture');
    mkdirSync(join(tree, 'build'));
    writeFileSync(join(tree, 'build/output'), 'generated');
    symlinkSync(join(root, 'base'), join(tree, 'settings'));
    assert.equal(at('status', '--porcelain'), '');
    const row = pass(run('-status')).output.branches.find(item => item.branch === branch);
    assert.equal(row.changes, 0);
    assert.equal(row.dev, 'integrated');
    assert.equal(pass(run('-prune')).output.branches.find(item => item.branch === branch).result, 'DELETED');
    assert.equal(existsSync(tree), false);
    assert.equal(local('branch', '--list', branch), '');
    assert.equal(git(origin, 'branch', '--list', branch), '');
    assert.equal(readFileSync(join(root, 'base'), 'utf8'), 'initial\n');
});

test('a Git ignore exception keeps the entire checkout and both refs', t => {
    const f = pruneFixture(t);
    writeFileSync(join(f.root, '.git/info/exclude'), 'build/*\n!build/draft\n');
    mkdirSync(join(f.tree, 'build'));
    writeFileSync(join(f.tree, 'build/output'), 'generated');
    writeFileSync(join(f.tree, 'build/draft'), 'work');
    f.kept(/Untracked.*draft/);
    assert.equal(readFileSync(join(f.tree, 'build/output'), 'utf8'), 'generated');
});

test('tracked changes remain protected even when the path matches an ignore rule', t => {
    const f = pruneFixture(t);
    writeFileSync(join(f.root, '.git/info/exclude'), 'base\n');
    writeFileSync(join(f.tree, 'base'), 'editing');
    f.kept(/Unstaged.*base/);
});

for (const [kind, pattern, change] of [
    ['unstaged edits', /Unstaged.*base/, ({ tree }) => writeFileSync(join(tree, 'base'), 'editing')],
    ['staged edits', /Staged.*base/, ({ tree, at }) => { writeFileSync(join(tree, 'base'), 'editing'); at('add', 'base'); }],
    ['deletions', /delet.*base/i, ({ tree }) => rmSync(join(tree, 'base'))],
    ['staged deletions', /delet.*base/i, ({ at }) => at('rm', 'base')],
    ['untracked files', /Untracked.*draft/, ({ tree }) => writeFileSync(join(tree, 'draft'), 'editing')],
    ['locked checkouts', /Locked/, ({ local, tree }) => local('worktree', 'lock', tree)],
    ['hidden edits', /base/, ({ at, tree }) => {
        at('update-index', '--assume-unchanged', 'base');
        writeFileSync(join(tree, 'base'), 'hidden');
    }],
    ['unfinished merges', /MERGE_HEAD/, ({ at }) => writeFileSync(at('rev-parse', '--git-path', 'MERGE_HEAD'), at('rev-parse', 'HEAD'))],
    ['index writes', /index.lock/, ({ at }) => writeFileSync(at('rev-parse', '--git-path', 'index.lock'), '')],
]) test('prune keeps both refs and the entire worktree with ' + kind, t => {
    const f = pruneFixture(t);
    change(f);
    const snapshot = () => [f.at('status', '--porcelain', '--ignored'), f.at('ls-files', '-s')];
    const before = snapshot();
    f.kept(pattern);
    assert.deepEqual(snapshot(), before);
});

test('prune preserves both refs when a linked checkout cannot be inspected', t => {
    const f = pruneFixture(t);
    rmSync(f.tree, { recursive: true });
    f.kept(/unavailable/i);
});

test('prune protects the original branch during a detached rebase', t => {
    const f = pruneFixture(t);
    f.at('switch', '--detach');
    const dir = f.at('rev-parse', '--git-path', 'rebase-merge');
    mkdirSync(dir);
    writeFileSync(join(dir, 'head-name'), 'refs/heads/' + f.branch + '\n');
    f.kept(/rebase/);
});

test('status and prune protect both new work and edits after a squash alongside a clean feature', t => {
    const { run, local, root, tip, a } = fixture(t);
    const tree = join(root, '..', 'editing');
    local('worktree', 'add', tree, 'feature/a');
    local('push', 'origin', 'feature/a');
    pass(run('-dups'));
    local('switch', 'dev');
    const fresh = join(root, '..', 'fresh');
    local('worktree', 'add', '-b', 'feature/fresh', fresh, 'dev');
    writeFileSync(join(fresh, 'draft'), 'new');
    writeFileSync(join(tree, 'a'), 'continued');
    const status = pass(run('-status')).output.branches;
    assert.deepEqual(status.map(i => i.dev), ['partial', 'integrated', 'pending']);
    assert.deepEqual(pass(run('-prune')).output.branches.map(i => i.result), ['KEPT', 'DELETED', 'KEPT']);
    assert.equal(tip('feature/a'), a);
    assert.equal(readFileSync(join(tree, 'a'), 'utf8'), 'continued');
    assert.equal(readFileSync(join(fresh, 'draft'), 'utf8'), 'new');
});

test('prune rechecks after planning when another agent starts editing', t => {
    const f = pruneFixture(t);
    const tip = f.repo.tip;
    f.repo.tip = name => {
        writeFileSync(join(f.tree, 'late'), 'parallel edit');
        return tip(name);
    };
    f.kept(/late/);
    assert.equal(readFileSync(join(f.tree, 'late'), 'utf8'), 'parallel edit');
});

test('prune returns a worktree with a late untracked file to its original path', t => {
    const f = pruneFixture(t);
    writeFileSync(join(f.root, '.git/info/exclude'), '.env\n');
    const gitCommand = f.repo.git;
    f.repo.git = (...args) => {
        if (args[1] === 'move' && args[3] === f.tree) writeFileSync(join(f.tree, 'draft'), 'parallel edit');
        return gitCommand(...args);
    };
    f.kept(/Untracked.*draft/);
    assert.equal(readFileSync(join(f.tree, 'draft'), 'utf8'), 'parallel edit');
    assert.equal(f.at('branch', '--show-current'), f.branch);
});

test('prune never overwrites a parallel writer that recreates the original path', t => {
    const f = pruneFixture(t);
    const command = f.repo.git;
    let moved;
    f.repo.git = (...args) => {
        const result = command(...args);
        if (args[1] === 'move' && args[3] === f.tree) {
            moved = args.at(-1);
            mkdirSync(f.tree);
            writeFileSync(join(f.tree, 'draft'), 'new file');
            writeFileSync(join(moved, 'base'), 'open editor');
        }
        return result;
    };
    f.kept(/Original path in use.*Preserved worktree/);
    assert.equal(readFileSync(join(f.tree, 'draft'), 'utf8'), 'new file');
    assert.equal(readFileSync(join(moved, 'base'), 'utf8'), 'open editor');
    assert.equal(git(moved, 'branch', '--show-current'), f.branch);
});

test('Git can refuse the final removal when a parallel writer adds an untracked file', t => {
    const f = pruneFixture(t);
    const gitCommand = f.repo.git;
    f.repo.git = (...args) => {
        if (args[0] === 'worktree' && args[1] === 'remove') {
            assert.ok(!args.includes('--force'));
            writeFileSync(join(args.at(-1), 'late'), 'still here');
        }
        return gitCommand(...args);
    };
    f.kept(/Git refused/);
    assert.equal(readFileSync(join(f.tree, 'late'), 'utf8'), 'still here');
});

test('prune preserves a concurrent commit made after the initial inspection', t => {
    const f = pruneFixture(t);
    const tip = f.repo.tip;
    let next;
    f.repo.tip = name => {
        next ??= commit(f.tree, 'late', 'new work');
        return tip(name);
    };
    const result = pruneFeatures(f.repo);
    assert.equal(result.branches.find(item => item.branch === f.branch).result, 'KEPT');
    assert.equal(f.at('rev-parse', 'HEAD'), next);
    assert.equal(f.tip(f.branch), f.base);
    assert.equal(readFileSync(join(f.tree, 'late'), 'utf8'), 'new work\n');
});

test('Status and Prune ignore feature trailers from side histories of DEV', t => {
    const { run, local, root, a } = fixture(t);
    local('switch', '-c', 'side', 'dev');
    commit(root, 'side', 'unrelated');
    local('commit', '--amend', '--no-edit', '--trailer', 'PDP-Feature: feature/a ' + a);
    local('switch', 'dev');
    local('merge', '--no-ff', 'side', '-m', 'Merge side');
    local('push', 'origin', 'dev');
    assert.equal(pass(run('-status')).output.branches[0].dev, 'pending');
    assert.equal(pass(run('-prune')).output.branches[0].result, 'KEPT');
    assert.equal(local('rev-parse', 'feature/a'), a);
});

test('prune preserves local branches when the remote rejects deletion', t => {
    const { run, local, root, origin, tip, a } = fixture(t);
    local('push','origin','feature/a');
    pass(run('-dups'));
    git(origin,'config','receive.denyDeletes','true');
    const result = run('-prune');
    assert.equal(result.status,'FAIL');
    assert.equal(local('rev-parse','feature/a'),a);
    assert.equal(tip('feature/a'),a);
    assert.deepEqual(result.output.changes,[]);
    assert.equal(result.output.branches[0].result,'UNCONFIRMED');
});

test('prune cannot delete a remote tip that moves between inspection and push', t => {
    const { project, local, tip, base, a } = fixture(t);
    local('branch','feature/moving','dev');
    local('push','origin','feature/moving');
    const repo = repository(project);
    const command = repo.git;
    repo.git = (...args) => {
        if (args[0] === 'push') local('push','origin','feature/a:refs/heads/feature/moving');
        return command(...args);
    };
    const result = pruneFeatures(repo);
    assert.equal(result.status,'FAIL');
    assert.equal(tip('feature/moving'),a);
    assert.equal(local('rev-parse','feature/moving'),base);
});

test('edits on a new branch are pending even when it shares both remote tips', t => {
    const { run, local, root } = fixture(t);
    local('switch', '-c', 'feature/new', 'dev');
    const status = () => pass(run('-status'));
    assert.match(status().text, /new [|] 🟢 0 [|] ✅ [|] ✅/);
    for (let i = 0; i < 7; i++) writeFileSync(join(root, 'file' + i), 'edit');
    local('add', 'file0');
    const result = status();
    assert.match(result.text, /new [|] 🟡 7 [|] ❌ [|] ❌/);
    assert.match(result.text, /7 uncommitted files · 3 pending DEV/);
    assert.equal(result.text, pass(run('status')).text);
});

test('edits after squash count as partial only on the integrated target', t => {
    const { run, root, local } = fixture(t);
    pass(run('-dups'));
    writeFileSync(join(root, 'b'), 'local edit');
    const result = pass(run('-status'));
    assert.match(result.text, /b [|] 🟡 1 [|] 🟡 [|] ❌/);
    assert.match(result.text, /1 pending DEV/);
    local('restore', 'b');
    assert.match(pass(run('-status')).text, /0 pending DEV/);
});

test('unreadable linked worktrees cannot report complete integration', t => {
    const { run, root, local } = fixture(t);
    const path = join(root, '..', 'missing');
    local('worktree', 'add', '-b', 'feature/missing', path, 'dev');
    rmSync(path, { recursive: true });
    const result = pass(run('-status'));
    assert.match(result.text, /missing [|] ⚪ [|] ⚪ [|] ⚪/);
    assert.match(result.text, /1 unknown DEV/);
});

test('status reads linked worktrees and both remote lines without modifying refs or checkpoints', t => {
    const { run, local, root, project, a, b } = fixture(t);
    const linked = join(root, '..', 'linked a');
    local('worktree', 'add', '-q', linked, 'feature/a');
    git(linked, 'mv', 'a', 'renamed');
    writeFileSync(join(linked, 'renamed'), 'also unstaged');
    mkdirSync(join(linked, 'new'));
    for (const name of ['x', 'line\nbreak']) writeFileSync(join(linked, 'new', name), name);
    writeFileSync(join(root, 'b'), 'unstaged');
    local('push', 'origin', 'feature/a:dev');
    project.checkpoint.save = () => assert.fail('Unexpected write');
    const before = local('show-ref');
    const status = pass(run('-status'));
    assert.deepEqual(status.output.branches, [
        { branch: 'feature/a', sha: a, changes: 3, dev: 'partial', main: 'pending' },
        { branch: 'feature/b', sha: b, changes: 1, dev: 'pending', main: 'pending' },
    ]);
    assert.equal(status.text, pass(run('status')).text);
    assert.match(status.text, /4 uncommitted files · 2 pending DEV/);
    assert.equal(local('show-ref'), before);
    assert.equal(run('-status','--commit').status, 'BLOCKED');
});

test('status follows squash evidence through a merge and distinguishes later and rewritten work', t => {
    const { run, local, root, base } = fixture(t);
    pass(run('-dups'));
    local('switch','main');
    local('merge','--no-ff','dev','-m','Promotion');
    local('push','origin','main');
    local('switch','feature/b');
    commit(root, 'more', 'additional work');
    const rows = () => pass(run('-status')).output.branches.map(({ dev, main }) => [dev, main]);
    assert.deepEqual(rows(), [['integrated','integrated'],['partial','partial']]);
    local('branch','-f','feature/a',base);
    local('switch','feature/a');
    commit(root, 'unrelated', 'different work');
    assert.deepEqual(rows()[0], ['unknown','unknown']);
    local('remote','remove','origin');
    assert.deepEqual(rows(), [['unknown','unknown'],['unknown','unknown']]);
    local('switch','dev');
    local('branch','-D','feature/a','feature/b');
    assert.deepEqual(rows(), []);
});

test('status recognizes a previous merge side tip and leaves missing remote objects unknown', t => {
    const { run, local, root, origin } = fixture(t);
    local('switch','dev');
    local('merge','--no-ff','feature/b','-m','Integrate b');
    local('push','origin','dev');
    local('switch','feature/b');
    commit(root, 'extra', 'after merge');
    const remote = join(root, '..', 'other');
    git(root, 'clone', origin, remote);
    git(remote, 'config', 'user.name', 'Test');
    git(remote, 'config', 'user.email', 'test@localhost');
    const next = commit(remote,'other','remote only');
    git(remote, 'push', 'origin', 'main');
    const rows = pass(run('-status')).output.branches;
    assert.equal(rows[1].dev, 'partial');
    assert.equal(rows[1].main, 'unknown');
    assert.throws(() => local('cat-file','-e',next));
});

test('a previous release merge is not a partial integration of newer features', t => {
    const { run, local, root } = fixture(t);
    local('switch','dev');
    commit(root,'first','previous release');
    local('switch','main');
    local('merge','--no-ff','dev','-m','Release DEV');
    local('push','origin','main');
    local('switch','dev');
    commit(root,'next','later work');
    local('switch','-c','feature/new');
    commit(root,'new','new work');
    const row = pass(run('-status')).output.branches.find(item => item.branch === 'feature/new');
    assert.equal(row.main, 'pending');
});
