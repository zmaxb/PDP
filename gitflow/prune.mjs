import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { sep } from 'node:path';
import { Blocked } from '../src/pdp.mjs';
import { integratedInputs, localRef, require } from './source.mjs';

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
        if (!ref) continue;
        const path = lines[0].slice('worktree '.length);
        const sha = lines.find(line => line.startsWith('HEAD '))?.slice(5);
        const protectedTree = [primary, root].some(dir => dir === path || dir.startsWith(path + sep));
        if (!trees.has(ref)) trees.set(ref, []);
        trees.get(ref).push({ path, sha, protectedTree });
    }
    return trees;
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
        const recorded = integratedInputs(repo.root, revision, ['--no-replace-objects']);
        const local = heads(repo, false);
        const trees = worktrees(repo);
        const selected = new Set([...local.keys(), ...upstream.keys()]);
        for (const branch of [...selected].sort()) {
            if (!branch.startsWith(feature) || branch === dev || branch === main) continue;
            const ref = localRef(branch);
            const item = { branch, local: local.get(branch), remote: upstream.get(branch) };
            const tips = new Set([item.local, item.remote].filter(Boolean));
            const unconfirmed = [...tips].some(sha => recorded.get(branch) !== sha &&
                spawnSync('git', ['--no-replace-objects', 'merge-base', '--is-ancestor', sha, revision],
                    { cwd: repo.root }).status !== 0);
            const linked = trees.get(ref) ?? [];
            const reason = unconfirmed ? 'Tip not confirmed in ' + remote + '/' + dev
                : linked.some(tree => tree.protectedTree) ? 'Primary or calling worktree'
                : linked.some(tree => tree.sha !== item.local) ? 'Worktree revision changed' : undefined;
            branches.push({ ...item, ...(reason ? { result: 'KEPT', reason } : {}) });
        }
        const ready = branches.filter(item => !item.result);
        const remove = ready.filter(item => item.remote);
        if (ready.length) require(repo.tip(dev) === revision, 'Remote DEV changed before pruning.');
        if (remove.length) {
            repo.git('push', '--atomic', '--no-follow-tags', '--recurse-submodules=no',
                ...remove.map(item => '--force-with-lease=' + localRef(item.branch) + ':' + item.remote),
                '--', remote, ...remove.map(item => ':' + localRef(item.branch)));
            for (const item of remove) changes.push({ branch: item.branch, removed: remote, revision: item.remote });
        }
        for (const item of ready) {
            const ref = localRef(item.branch);
            if (item.local) {
                for (const { path } of trees.get(ref) ?? []) {
                    const current = worktrees(repo).get(ref)?.find(tree => tree.path === path);
                    require(current && !current.protectedTree && current.sha === item.local,
                        'Worktree changed for ' + item.branch + ': ' + path);
                    // Git requires force twice to remove a locked worktree.
                    repo.git('worktree', 'remove', '--force', '--force', '--', path);
                    changes.push({ branch: item.branch, removed: 'worktree', path });
                }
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
