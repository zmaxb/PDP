import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { Blocked } from '../src/pdp.mjs';

export function require(condition, message) {
    if (!condition) throw new Blocked(message);
}

export const localRef = name => 'refs/heads/' + name;
function fullSha(value) {
    require(/^[0-9a-f]{40}$/.test(value), 'Expected a full Git revision.');
    return value;
}

function execute(args, options) {
    return spawnSync('git', args, { encoding: 'utf8', ...options });
}

export function checked(args, options) {
    const { status, stdout, stderr, error } = execute(args, options);
    if (status !== 0) throw error ?? new Error(stderr.trim() || stdout.trim() || 'Git failed.');
    return stdout.trimEnd();
}

export function repository({ root, state, git: gitflow }) {
    const git = (...args) => checked(args, { cwd: root });
    return {
        root, state, git, gitflow,
        get origin() { return git('remote', 'get-url', gitflow.remote); },
        currentBranch: () => git('symbolic-ref', '--short', 'HEAD'),
        clean: () => require(!git('status', '--porcelain'), 'Commit or set aside local changes first.'),
        tip: branch => fullSha(git('ls-remote', '--exit-code', '--heads', gitflow.remote, localRef(branch)).split('\t')[0]),
    };
}

const options = source => ({ cwd: source });
export const gitAt = (source, ...args) => checked(args, options(source));
const unmerged = source => gitAt(source, 'diff', '--name-only', '--diff-filter=U', '-z').split('\0').filter(Boolean);

function mergeOptions(source, sha) {
    const parents = [gitAt(source, 'show', '-s', '--format=%ct', 'HEAD'), gitAt(source, 'show', '-s', '--format=%ct', sha)];
    const date = '@' + (Math.max(...parents.map(Number)) + 1) + ' +0000';
    return {
        cwd: source,
        env: {
            ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date,
            GIT_AUTHOR_NAME: 'PDP Review', GIT_AUTHOR_EMAIL: 'review@localhost',
            GIT_COMMITTER_NAME: 'PDP Review', GIT_COMMITTER_EMAIL: 'review@localhost',
        },
    };
}

function initialize(project, source, branch, base) {
    mkdirSync(source);
    gitAt(source, 'init', '--quiet');
    gitAt(source, 'config', 'core.hooksPath', '/dev/null');
    gitAt(source, 'config', 'commit.gpgSign', 'false');
    const available = execute(['cat-file', '-e', base + '^{commit}'], options(project.root)).status === 0;
    gitAt(source, 'fetch', '--no-tags', '--quiet', '--', available ? project.root : project.origin,
        available ? base : localRef(branch));
    require(gitAt(source, 'rev-parse', 'FETCH_HEAD') === base, 'The shared branch moved during Review preparation.');
    gitAt(source, 'checkout', '--quiet', '--detach', base);
}

export function integratedInputs(source, base, options = []) {
    const history = gitAt(source, ...options, 'log', '--first-parent', '--format=%(trailers:key=PDP-Feature,valueonly,unfold)', base);
    const revisions = new Map();
    for (const line of history.split('\n').filter(Boolean)) {
        const match = /^(\S+) ([a-f0-9]{40})$/.exec(line);
        require(match, 'Invalid PDP-Feature trailer in the base history.');
        if (!revisions.has(match[1])) revisions.set(match[1], match[2]);
    }
    return revisions;
}

function includeIntegratedParent(source, base, input, previous) {
    if (!previous) return;
    const ancestor = (first, last) =>
        execute(['merge-base', '--is-ancestor', first, last], options(source)).status === 0;
    if (ancestor(base, input.sha)) return;
    if (!ancestor(previous, input.sha))
        throw new Blocked(input.branch + ' no longer descends from the recorded integration ' + previous +
            '. Confirm its history before composing it again.');
    if (ancestor(previous, 'HEAD')) return;

    // Restore the squash ancestry only in the isolated checkout. The next merge still uses Git's normal conflict handling.
    const tree = gitAt(source, 'rev-parse', 'HEAD^{tree}');
    const parent = checked(['commit-tree', tree, '-p', 'HEAD', '-p', previous,
        '-m', 'Previously integrated ' + previous], mergeOptions(source, previous));
    gitAt(source, 'checkout', '--quiet', '--detach', parent);
}

function sourceInputs(project, request) {
    const { values } = request;
    const { gitflow: git } = project;
    project.clean();
    const names = [...values.branch ?? []];
    require(!values['all-features'] || !names.length, 'Choose explicit branches or all feature branches.');
    require(new Set(names).size === names.length, 'Select distinct local branches.');
    if (values['all-features']) {
        const refs = project.git('for-each-ref', '--sort=refname', '--format=%(refname:strip=2)', 'refs/heads/' + git.feature);
        require(refs, 'No local feature branches found.');
        names.push(...refs.split('\n'));
    }
    const current = !names.length;
    if (current) {
        const branch = project.currentBranch();
        require(branch.startsWith(git.feature), 'Select a local feature branch.');
        names.push(branch);
    }
    const inputs = names.map(branch => {
        project.git('check-ref-format', 'refs/heads/' + branch);
        return { branch, sha: fullSha(project.git('rev-parse', '--verify', 'refs/heads/' + branch + '^{commit}')) };
    });
    if (values.commit) require(JSON.stringify(request.commitInputs) === JSON.stringify(inputs),
        'Feature inputs changed after Commit.');
    if (current) require(inputs[0].sha === project.git('rev-parse', 'HEAD'), 'Expected the current feature HEAD.');
    // A squash always starts from remote DEV, even with one selected feature.
    const compose = !!values['all-features'] || inputs.length > 1 ||
        request.tree.children.some(step => step.action === 'squash');
    return { inputs, current, compose };
}

export function workspace(project, branch, revision) {
    const folder = mkdtempSync(join(realpathSync(project.state), 'review-slice-'));
    const source = join(folder, 'source');
    try {
        initialize(project, source, branch, revision);
        return source;
    } catch (error) {
        rmSync(folder, { recursive: true, force: true });
        throw error;
    }
}

export function ownedSource(project, source) {
    const folder = dirname(source);
    require(basename(source) === 'source' && dirname(folder) === realpathSync(project.state) &&
        /^review-slice-[a-zA-Z0-9]+$/.test(basename(folder)) && realpathSync(source) === source,
        'Candidate workspace is outside project state.');
    return folder;
}

export function checkInputs(project, record) {
    if (record.published) return require(project.tip(record.branch) === record.revision, 'Published revision changed.');
    if (record.head) require(project.tip(project.gitflow.dev) === record.head, 'DEV changed.');
    if (record.base) require(project.tip(record.branch) === record.base, 'Remote base changed.');
    if (record.local) {
        if (record.current) require(project.currentBranch() === record.inputs[0].branch, 'Current branch changed.');
        for (const { branch, sha } of record.inputs)
            require(project.git('rev-parse', '--verify', localRef(branch) + '^{commit}') === sha, branch + ' changed.');
    }
}

function advance(project, record, start) {
    const { source, inputs } = record;
    // A resolved merge no longer has MERGE_HEAD. Resume from its committed tree.
    const saveProgress = next => {
        record.progress = { next, revision: gitAt(source, 'rev-parse', 'HEAD') };
    };
    saveProgress(start);
    const integrated = integratedInputs(source, record.base);
    for (let index = start; index < inputs.length; index += 1) {
        const input = inputs[index];
        gitAt(source, 'fetch', '--no-tags', '--quiet', '--', project.root, localRef(input.branch));
        require(gitAt(source, 'rev-parse', 'FETCH_HEAD') === input.sha, 'A working branch moved during Review preparation.');
        const previous = integrated.get(input.branch);
        if (previous === input.sha) continue;
        includeIntegratedParent(source, record.base, input, previous);
        const parent = gitAt(source, 'rev-parse', 'HEAD');
        if (record.progress && record.progress.revision !== parent) saveProgress(index);
        const merge = execute(['merge', '--no-ff', '-m', 'Review input ' + input.sha, input.sha],
            mergeOptions(source, input.sha));
        if (merge.status !== 0) {
            const files = unmerged(source);
            require(files.length > 0, `Review could not merge ${input.branch}: ${merge.stderr?.trim() ?? ''}`);
            record.conflict = { index, parent, branch: input.branch, files };
            throw new Blocked('Resolve and stage ' + files.join(', ') + ' in ' + source);
        }
        saveProgress(index + 1);
    }

    const revision = gitAt(source, 'rev-parse', 'HEAD');
    const tree = gitAt(source, 'rev-parse', 'HEAD^{tree}');
    Object.assign(record, { revision, tree });

    checkInputs(project, record);
    return { candidate: record, revision, inputs };
}

function resume(project, record) {
    const { source, progress, conflict } = record;
    ownedSource(project, source);
    checkInputs(project, record);
    if (!conflict) {
        require(gitAt(source, 'rev-parse', 'HEAD') === progress.revision && !gitAt(source, 'status', '--porcelain'),
            'Resolved source changed.');
        return advance(project, record, progress.next);
    }
    const { index, parent } = conflict;
    const input = record.inputs[index];
    require(gitAt(source, 'rev-parse', 'HEAD') === parent && gitAt(source, 'rev-parse', 'MERGE_HEAD') === input.sha,
        'The pending merge no longer matches the original Review inputs.');
    require(unmerged(source).length === 0 && !gitAt(source, 'diff', '--name-only') &&
        !gitAt(source, 'ls-files', '--others', '--exclude-standard'),
        'Resolve and stage all changes in the Review workspace before resuming.');
    gitAt(source, 'diff', '--cached', '--check');
    checked(['commit', '--quiet', '-m', 'Review input ' + input.sha], mergeOptions(source, input.sha));
    record.resolutions.push({ ...conflict, input: input.sha, revision: gitAt(source, 'rev-parse', 'HEAD') });
    delete record.conflict;
    return advance(project, record, index + 1);
}

export function prepare(project, { request, previous }) {
    const { dev, main } = project.gitflow;
    const local = request.source === 'features';
    require(local || (!request.values.branch && !request.values['all-features']), 'This operation requires the remote base.');
    let record = previous?.output?.pending;
    try {
        if (record) return resume(project, record);
        const { inputs, current, compose } = local ? sourceInputs(project, request) : {};
        if (compose) require(inputs.every(({ branch }) => !branch.startsWith('-') && ![dev, main].includes(branch)),
            'Select only local working branches.');
        const branch = local && !compose ? inputs[0].branch : request.execution.profile.environment === 'prod' ? main : dev;
        const revision = local && !compose ? inputs[0].sha : project.tip(branch);
        const source = workspace(project, branch, revision);
        record = { branch, source, local, current, base: local && !compose ? undefined : revision,
            inputs: inputs ?? [{ branch, sha: revision }], resolutions: [], message: request.values.message ?? project.message };
        if (compose) return advance(project, record, 0);
        const tree = gitAt(source, 'rev-parse', 'HEAD^{tree}');
        checkInputs(project, record);
        return { candidate: { ...record, revision, tree }, revision, inputs: record.inputs };
    } catch (error) {
        if (!record?.progress) throw error;
        return { status: error instanceof Blocked ? 'BLOCKED' : 'FAIL', error: error.message, pending: record, uncertain: false };
    }
}

export function squash(project, { candidate, request }) {
    const { source: cwd, base, tree } = candidate;
    require(candidate.branch === project.gitflow.dev && candidate.local && base, 'Expected a DEV composition.');
    const git = (...args) => gitAt(cwd, ...args);
    const changed = git('rev-parse', base + '^{tree}') !== tree;
    let revision = base;
    if (changed) {
        const message = candidate.message ?? request.values.message ?? project.message;
        if (!message?.trim()) throw new Blocked('Supply --message or a project commit message for the DEV commit.');
        require(!/^PDP-Feature\s*:/im.test(message), 'PDP-Feature trailers are reserved for the integrated inputs.');
        const trailers = candidate.inputs.flatMap(({ branch, sha }) => ['--trailer', 'PDP-Feature: ' + branch + ' ' + sha]);
        const data = checked(['interpret-trailers', '--no-divider', ...trailers], { cwd, input: message });
        const identity = ['user.name', 'user.email'].flatMap(key => ['-c', key + '=' + project.git('config', '--get', key)]);
        revision = checked([...identity, 'commit-tree', tree, '-p', base, '-F', '-'], { cwd, input: data });
    }
    git('checkout', '--quiet', '--detach', revision);
    require(git('rev-parse', 'HEAD') === revision && git('rev-parse', 'HEAD^{tree}') === tree,
        'DEV integration checkout does not match the composed tree.');
    candidate.revision = revision;
    return { candidate, revision, base, created: changed };
}
