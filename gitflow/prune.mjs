import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmdirSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { Blocked } from '../src/pdp.mjs';
import { gitAt, localRef, require } from './source.mjs';
import { integrationStatus, worktreeState } from './status.mjs';

function heads(repo, remote) {
    const lines = remote ? repo.git('ls-remote', '--heads', '--', repo.gitflow.remote)
        : repo.git('for-each-ref', '--format=%(objectname)%09%(refname)', 'refs/heads/');
    const refs = new Map();
    for (const line of lines.split('\n').filter(Boolean)) {
        const [sha, ref] = line.split('\t');
        require(/^[a-f0-9]{40}$/.test(sha) && ref.startsWith('refs/heads/'), 'Invalid branch listing.');
        refs.set(ref.slice('refs/heads/'.length), sha);
    }
    return refs;
}

function worktrees(repo) {
    const trees = new Map();
    const root = realpathSync(repo.root);
    const records = repo.git('worktree', 'list', '--porcelain', '-z').split('\0\0').filter(Boolean);
    const primary = records[0].split('\0')[0].slice('worktree '.length);
    for (const record of records) {
        const lines = record.split('\0');
        const ref = lines.find(line => line.startsWith('branch '))?.slice(7);
        const path = lines[0].slice('worktree '.length);
        const sha = lines.find(line => line.startsWith('HEAD '))?.slice(5);
        let reason;
        if (!ref) continue;
        if (trees.has(ref)) reason = 'Multiple worktrees';
        else if ([primary, root].some(dir => dir === path || dir.startsWith(path + sep)))
            reason = 'Primary or calling worktree';
        else if (lines.some(line => /^locked\b/.test(line))) reason = 'Locked worktree';
        else if (lines.some(line => /^prunable\b/.test(line))) reason = 'Unavailable worktree';
        trees.set(ref, { path, sha, reason });
    }
    // A rebase or bisect can detach HEAD. Read Git's administrative records
    // even when a linked checkout is temporarily inaccessible.
    const common = repo.git('rev-parse', '--path-format=absolute', '--git-common-dir');
    const linked = join(common, 'worktrees');
    const dirs = [common];
    if (lstatSync(linked, { throwIfNoEntry: false }))
        for (const id of readdirSync(linked)) dirs.push(join(linked, id));
    for (const dir of dirs) {
        for (const marker of ['rebase-merge/head-name', 'rebase-apply/head-name', 'BISECT_START']) {
            const file = join(dir, marker);
            if (!lstatSync(file, { throwIfNoEntry: false })) continue;
            const name = readFileSync(file, 'utf8').trim();
            const ref = name.startsWith('refs/') ? name : localRef(name);
            trees.set(ref, { path: dir, reason: 'Unfinished Git operation: ' + marker });
        }
    }
    return trees;
}

function inspect(tree, item) {
    if (!tree) return;
    const { path, sha, reason } = tree;
    if (reason) return reason + ': ' + path;
    if (sha !== item.local) return 'Worktree revision changed: ' + path;
    try {
        if (realpathSync(path) !== path || !lstatSync(join(path, '.git')).isFile())
            return 'Cannot verify worktree: ' + path;
        const dir = gitAt(path, 'rev-parse', '--absolute-git-dir');
        if (realpathSync(readFileSync(join(dir, 'gitdir'), 'utf8').trimEnd()) !== join(path, '.git'))
            return 'Cannot verify worktree registration: ' + path;
        for (const marker of ['locked', 'index.lock', 'HEAD.lock', 'MERGE_HEAD', 'CHERRY_PICK_HEAD',
            'REVERT_HEAD', 'sequencer', 'BISECT_START', 'rebase-apply', 'rebase-merge']) {
            if (lstatSync(join(dir, marker), { throwIfNoEntry: false }))
                return 'Unfinished Git operation: ' + marker + ' in ' + path;
        }
        const hidden = gitAt(path, '-c', 'core.fsmonitor=false', 'ls-files', '-v', '-z').split('\0').find(line => /^[a-zS] /.test(line));
        if (hidden) return 'Cannot verify tracked file: ' + hidden.slice(2);
        return worktreeState(path, item.branch, sha).reason;
    } catch (error) { return 'Cannot inspect ' + path + ': ' + error.message; }
}

// Isolate the checked directory from writers using its original pathname.
// Recheck after the move and let Git refuse removal if new changes appear.
function removeCleanTree(repo, item, path) {
    let parent;
    try { parent = mkdtempSync(join(dirname(path), '.pdp-prune-')); }
    catch (error) { return 'Cannot isolate ' + path + ': ' + error.message; }
    const moved = join(parent, 'tree');
    const ref = localRef(item.branch);
    let reason;
    try {
        repo.git('worktree', 'move', '--', path, moved);
        const tree = worktrees(repo).get(ref);
        reason = tree?.path !== moved ? 'Checkout changed' : inspect(tree, item);
        if (!reason && !existsSync(path)) repo.git('worktree', 'remove', '--', moved);
    } catch (error) {
        reason = 'Git refused worktree removal: ' + error.message;
    }
    if (existsSync(moved)) {
        // Never overwrite a new checkout or files created at the original path.
        if (lstatSync(path, { throwIfNoEntry: false }))
            return 'Original path in use: ' + path + '. Preserved worktree at ' + moved;
        try { repo.git('worktree', 'move', '--', moved, path); }
        catch (error) { return 'Preserved worktree at ' + moved + ': ' + error.message; }
    }
    rmdirSync(parent);
    return reason;
}

export function pruneFeatures(repo) {
    const { remote, feature, dev, main } = repo.gitflow;
    const changes = [], branches = [];
    let revision;
    try {
        require(remote && dev && main && feature?.endsWith('/') && feature !== '/' && dev !== main,
            'Missing or incompatible GitFlow branch settings.');
        const url = repo.git('remote', 'get-url', '--all', remote);
        require(!url.includes('\n') && repo.git('remote', 'get-url', '--push', '--all', remote) === url,
            'Prune requires one matching fetch and push destination.');
        const upstream = heads(repo, true);
        revision = upstream.get(dev);
        require(revision, 'Missing remote branch ' + dev);
        repo.git('fetch', '--no-tags', '--no-prune', '--no-write-fetch-head', '--no-recurse-submodules',
            '--refmap=', '--', remote, localRef(dev));
        const inDev = integrationStatus(repo.root, revision);
        const local = heads(repo, false);
        const trees = worktrees(repo);
        const selected = new Set([...local.keys(), ...upstream.keys()]);
        for (const branch of [...selected].sort()) {
            if (!branch.startsWith(feature) || branch === dev || branch === main) continue;
            const ref = localRef(branch);
            const item = { branch, local: local.get(branch), remote: upstream.get(branch) };
            let reason = inspect(trees.get(ref), item);
            if (!reason) {
                for (const sha of new Set([item.local, item.remote].filter(Boolean))) {
                    if (inDev(branch, sha, 0) === 'integrated') continue;
                    reason = 'Tip ' + sha + ' not confirmed in ' + remote + '/' + dev;
                    break;
                }
            }
            branches.push({ ...item, ...(reason ? { result: 'KEPT', reason } : {}) });
        }
        const planned = branches.filter(item => !item.result);
        if (planned.length) require(repo.tip(dev) === revision, 'Remote DEV changed before pruning.');
        for (const item of planned) {
            const ref = localRef(item.branch);
            const current = worktrees(repo).get(ref);
            let reason = current?.path !== trees.get(ref)?.path ? 'Worktree changed during prune' : inspect(current, item);
            if (!reason && current) {
                reason = removeCleanTree(repo, item, current.path);
                if (!reason) changes.push({ branch: item.branch, removed: 'worktree', path: current.path });
            }
            if (reason) Object.assign(item, { result: 'KEPT', reason });
        }
        // Never delete a remote ref for a worktree Git could not safely remove.
        if (planned.some(item => !item.result))
            require(repo.tip(dev) === revision, 'Remote DEV changed before ref deletion.');
        const remainingTrees = worktrees(repo);
        const currentHeads = heads(repo, false);
        for (const item of planned) {
            if (!item.result && (remainingTrees.has(localRef(item.branch)) || currentHeads.get(item.branch) !== item.local))
                Object.assign(item, { result: 'KEPT', reason: 'Local branch or worktree changed during prune' });
        }
        const ready = planned.filter(item => !item.result);
        const remove = ready.filter(item => item.remote);
        if (remove.length) {
            repo.git('push', '--atomic', '--no-follow-tags', '--recurse-submodules=no',
                ...remove.map(item => '--force-with-lease=' + localRef(item.branch) + ':' + item.remote),
                '--', remote, ...remove.map(item => ':' + localRef(item.branch)));
            for (const item of remove) changes.push({ branch: item.branch, removed: remote, revision: item.remote });
        }
        for (const item of ready) {
            const ref = localRef(item.branch);
            if (item.local) {
                require(!worktrees(repo).has(ref), 'Branch checked out during pruning: ' + item.branch);
                repo.git('update-ref', '--no-deref', '-d', ref, item.local);
                changes.push({ branch: item.branch, removed: 'local', revision: item.local });
            }
        }
        const remaining = heads(repo, false);
        const remoteHeads = heads(repo, true);
        require(remoteHeads.get(dev) === revision, 'Remote DEV changed during pruning.');
        for (const item of ready) require(!remaining.has(item.branch) && !remoteHeads.has(item.branch),
            'Cannot confirm deletion of ' + item.branch);
        for (const item of ready) item.result = 'DELETED';
        return { revision, branches, changes };
    } catch (error) {
        for (const item of branches) if (!item.result) item.result = 'UNCONFIRMED';
        return { status: error instanceof Blocked ? 'BLOCKED' : 'FAIL', error: error.message, revision, branches, changes,
            impact: 'Prune stopped. Check the reported changes and remaining refs before another request.' };
    }
}
