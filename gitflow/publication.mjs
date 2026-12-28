import { checkInputs, gitAt, localRef, require, workspace } from './source.mjs';

export function checkoutMatches({ source, revision, tree }) {
    return gitAt(source, 'rev-parse', 'HEAD') === revision &&
        gitAt(source, 'rev-parse', 'HEAD^{tree}') === tree &&
        !gitAt(source, 'status', '--porcelain', '--untracked-files=no');
}

export function productionSource(project, request, production) {
    const { main, dev } = project.gitflow;
    const release = request.values.releaseScope;
    const scope = release ?? 'server';
    let head = project.tip(dev);
    const base = project.tip(main);
    const source = workspace(project, main, base);
    const git = (...args) => gitAt(source, ...args);
    const fetchHead = () => {
        git('fetch', '--no-tags', '--quiet', '--', project.origin, localRef(dev));
        require(git('rev-parse', 'FETCH_HEAD') === head, 'DEV changed during preparation.');
        return git('merge-tree', '--write-tree', base, head);
    };
    let tree = fetchHead();
    const unchanged = () => project.tip(main) === base && project.tip(dev) === head;
    require(production?.approvedPR && production.merge, 'Missing project PR authorization or merge tool.');
    if (release) {
        require(production.releaseHead && production.preparePR, 'Missing release version or PR tool.');
        const versioned = production.releaseHead({ source, base, head, tree, scope }, request, unchanged);
        if (head !== versioned.head) {
            head = versioned.head;
            tree = fetchHead();
        }
        require(tree === versioned.tree, 'Unexpected versioned merge tree.');
    }
    const same = tree === git('rev-parse', base + '^{tree}');
    const revision = same ? base : tree === git('rev-parse', head + '^{tree}') ? head :
        git('-c', 'user.name=PDP', '-c', 'user.email=pdp@localhost',
            'commit-tree', tree, '-p', base, '-p', head, '-m', 'Production merge candidate');
    git('checkout', '--quiet', '--detach', revision);
    const inputs = [{ branch: main, sha: base }, { branch: dev, sha: head }];
    const candidate = { source, branch: main, base, head, inputs, tree, revision, same, scope };
    require(unchanged(), 'Production inputs changed during preparation.');
    if (release && !same) {
        production.preparePR(candidate, request);
        candidate.pr = approval(production, candidate, request);
    }
    return { candidate, revision, inputs, tree };
}

function approval(production, candidate, request) {
    const pr = production.approvedPR(candidate, request);
    require(pr?.number && pr.approvalSha256, 'Missing authorized PR for the tested candidate and scope.');
    if (candidate.pr) require(candidate.pr.number === pr.number && candidate.pr.approvalSha256 === pr.approvalSha256,
        'Release approval changed before merge.');
    return pr;
}

function mergedCandidate(project, candidate, revision) {
    const { source, base, head, branch, tree } = candidate;
    const git = (...args) => gitAt(source, ...args);
    git('fetch', '--quiet', '--no-tags', '--', project.origin, localRef(branch));
    require(git('rev-parse', 'FETCH_HEAD') === revision &&
        git('show', '-s', '--format=%P', revision) === base + ' ' + head &&
        git('rev-parse', revision + '^{tree}') === tree,
        'The merged main revision differs from the tested candidate.');
    git('checkout', '--quiet', '--detach', revision);
    return { candidate: { ...candidate, revision, published: true }, revision, published: true };
}

export function publish(project, { candidate, request }, production) {
    const { revision, source, base, head, branch } = candidate;
    checkInputs(project, candidate);
    require(checkoutMatches(candidate), 'The tested checkout changed.');
    if (head && !candidate.same) {
        const pr = approval(production, candidate, request);
        require(project.tip(project.gitflow.dev) === head && project.tip(branch) === base,
            'Production inputs changed before merge.');
        const merged = production.merge(pr, candidate);
        require(merged?.merged, merged?.message || 'The Production PR was not merged.');
        return mergedCandidate(project, candidate, merged.sha);
    }
    if (revision !== base) {
        require(branch === project.gitflow.dev && gitAt(source, 'show', '-s', '--format=%P', revision) === base,
            'DEV integration must have exactly one parent.');
        gitAt(source, 'push', '--no-follow-tags', '--', project.origin, revision + ':' + localRef(branch));
    }
    require(project.tip(branch) === revision, 'Cannot confirm publication of ' + revision);
    return { candidate: { ...candidate, published: true }, revision, published: revision !== base };
}

export function reconcilePublication(project, block, production) {
    const { candidate } = block;
    const remote = project.tip(candidate.branch);
    if (remote === candidate.base) return false;
    if (candidate.head) {
        const receipt = production.mergedPR?.(candidate, block.request);
        require(receipt?.merged && receipt.sha === remote, 'Cannot confirm the original PR merge.');
        return mergedCandidate(project, candidate, remote);
    }
    require(remote === candidate.revision, 'Unexpected DEV revision after interrupted publication.');
    return { candidate: { ...candidate, published: true }, revision: remote, published: true };
}

// Sync only the revision that passed verification, even when the remote has moved since publication.
export function syncLocalDev(project, { branch, revision, published }) {
    const { git, gitflow: { dev, remote } } = project;
    require(published && branch === dev, 'Expected a published DEV candidate.');
    const ref = localRef(dev);
    const tracking = 'refs/remotes/' + remote + '/' + dev;
    const fetch = ['fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--refmap=', '--'];
    let local, path;
    try {
        local = git('rev-parse', '--verify', ref);
        git(...fetch, remote, ref + ':' + tracking);
        const tip = git('rev-parse', '--verify', tracking);
        require(tip === revision, 'Remote DEV moved to ' + tip + ' after publication.');
        if (local === revision) return { revision, local, changed: false };
        require(git('merge-base', local, revision) === local, dev + ' cannot fast-forward from ' + local + ' to ' + revision);
        const trees = git('worktree', 'list', '--porcelain', '-z').split('\0\0')
            .map(entry => entry.split('\0')).filter(fields => fields.includes('branch ' + ref));
        require(trees.length <= 1, dev + ' is checked out in multiple worktrees.');
        if (trees.length) {
            path = trees[0][0].slice('worktree '.length);
            const at = (...args) => gitAt(path, ...args);
            require(!at('status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none'),
                'Uncommitted changes');
            require(at('symbolic-ref', 'HEAD') === ref && at('rev-parse', 'HEAD') === local,
                'DEV worktree changed during synchronization.');
            at('merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', revision);
        } else {
            // Local fetch enforces fast-forward and refuses to write a checked-out branch.
            git(...fetch, '.', revision + ':' + ref);
        }
        local = git('rev-parse', '--verify', ref);
        require(local === revision, 'Unexpected local DEV revision ' + local);
        return { revision, local, changed: true };
    } catch (error) {
        const warning = (path ?? ref) + ' — ' + error.message;
        return { revision, local, status: 'WARN', warning,
            impact: 'DEV deployment was verified. Local synchronization could not be confirmed.' };
    }
}
