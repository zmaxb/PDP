import { spawnSync } from 'node:child_process';

function read(root, ...args) {
    const result = spawnSync('git', ['--no-optional-locks', '--no-replace-objects', ...args], {
        cwd: root, encoding: 'utf8', stdio: 'pipe', maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
    });
    if (result.status !== 0 || (args.includes('status') && result.stderr)) {
        const error = result.error ?? new Error(result.stderr?.trim() || 'Cannot read Git state');
        error.status = result.status;
        throw error;
    }
    return result.stdout;
}

// Status and Prune use the same Git-visible changes.
export function worktreeState(path, ref, sha) {
    if (!path) return { count: null, reason: 'Ambiguous worktree' };
    try {
        const records = read(path, '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false',
            'status', '--porcelain=v2', '--branch', '--renames', '-z', '--untracked-files=all',
            '--ignore-submodules=none').split('\0');
        if (!records.includes('# branch.oid ' + sha) || !records.includes('# branch.head ' + ref))
            return { count: null, reason: 'Worktree revision or branch changed' };
        let count = 0, reason;
        for (let i = 0; i < records.length; i++) {
            const line = records[i];
            if (!line || line.startsWith('#')) continue;
            const [type, xy] = line.split(' ', 2);
            if (type === '?') reason ??= 'Untracked file: ' + line.slice(2);
            else {
                const name = line.split(' ').slice(type === '2' ? 9 : type === 'u' ? 10 : 8).join(' ');
                const kind = type === 'u' ? 'Conflict' : xy[0] === '.' ? 'Unstaged' : 'Staged';
                reason ??= kind + (xy.includes('D') ? ' deletion: ' : ' change: ') + name;
                if (type === '2') i++;
            }
            count++;
        }
        return { count, reason };
    } catch (error) { return { count: null, reason: 'Cannot inspect worktree: ' + error.message }; }
}

function relation(root, first, last) {
    try { read(root, 'merge-base', '--is-ancestor', first, last); return true; }
    catch (error) { return error.status === 1 ? false : null; }
}

export function integrationStatus(root, tip, firstParent = true) {
    if (!tip) return () => 'unknown';
    const recorded = new Map();
    const shallow = read(root, 'rev-parse', '--is-shallow-repository').trim() === 'true';
    try {
        // MAIN may contain DEV squash commits through the second parent of a release merge.
        const history = read(root, 'log', firstParent ? '--first-parent' : '--topo-order', '--format=%(trailers:key=PDP-Feature,valueonly,unfold)', tip);
        for (const line of history.split('\n').filter(Boolean)) {
            const [branch, sha, extra] = line.split(' ');
            if (firstParent && (extra !== undefined || !/^[a-f0-9]{40}$/.test(sha))) return () => 'unknown';
            if (!recorded.has(branch)) recorded.set(branch, extra ? null : sha);
        }
    } catch { return () => 'unknown'; }
    return (branch, sha, changes) => {
        if (changes === null) return 'unknown';
        const prior = recorded.get(branch);
        const included = relation(root, sha, tip);
        if (prior === sha) return changes ? 'partial' : 'integrated';
        if (included && !changes) return 'integrated';
        if (included === null) return 'unknown';
        if (included || !recorded.has(branch)) {
            if (shallow) return 'unknown';
            // A shared base alone may just be the previous DEV release. Count a
            // direct merge only if this branch actually held that tip after creation.
            try {
                const tips = read(root, 'reflog', 'show', '--format=%H', 'refs/heads/' + branch)
                    .trim().split('\n');
                if (included) {
                    if (tips[0] !== sha) return 'unknown';
                    return tips.at(-1) === sha ? 'pending' : 'partial';
                }
                if (tips.length > 2 && tips.slice(1, -1).includes(read(root, 'merge-base', sha, tip).trim())) return 'partial';
            } catch { return 'unknown'; }
            return 'pending';
        }
        if (!/^[a-f0-9]{40}$/.test(prior)) return 'unknown';
        return relation(root, prior, sha) ? 'partial' : 'unknown';
    };
}

export function featureStatus({ root, git: { remote, dev, main, feature } }) {
    if (!remote || !dev || !main || !feature) throw Error('Missing GitFlow branch settings.');
    const trees = new Map();
    for (const entry of read(root, 'worktree', 'list', '--porcelain', '-z').split('\0\0')) {
        const [path, ...fields] = entry.split('\0');
        const branch = fields.find(f => f.startsWith('branch refs/heads/'))?.slice(18);
        if (branch) trees.set(branch, trees.has(branch) ? null : path.slice(9));
    }
    const refs = read(root, 'for-each-ref', '--sort=refname', '--format=%(refname:strip=2) %(objectname)',
        'refs/heads/' + feature).split('\n').filter(Boolean);
    const tips = new Map();
    if (refs.length) {
        try {
            for (const line of read(root, 'ls-remote', '--heads', '--', remote, 'refs/heads/' + dev,
                'refs/heads/' + main).trim().split('\n')) {
                const [sha, name] = line.split('\t');
                if (name) tips.set(name.slice(11), sha);
            }
        } catch { /* No fallback to stale tracking refs. */ }
    }
    const inDev = integrationStatus(root, tips.get(dev)), inMain = integrationStatus(root, tips.get(main), false);
    return refs.map(line => {
        const [branch, sha] = line.split(' ');
        const changes = trees.has(branch) ? worktreeState(trees.get(branch), branch, sha).count : 0;
        return { branch, sha, changes, dev: inDev(branch, sha, changes), main: inMain(branch, sha, changes) };
    });
}

export function formatStatus(rows, prefix) {
    const icons = { integrated: '✅', partial: '🟡', pending: '❌', unknown: '⚪' };
    const changes = rows.reduce((sum, item) => sum + item.changes, 0);
    const pending = rows.filter(item => ['pending', 'partial'].includes(item.dev)).length;
    const unknown = rows.filter(item => item.dev === 'unknown').length;
    const files = rows.some(r => r.changes === null) ? '?' : changes;
    return ['| Feature | Changes | DEV | MAIN |', '| --- | ---: | :---: | :---: |',
        ...rows.map(item => {
            const name = item.branch.slice(prefix.length).replaceAll('|', '\\|').replaceAll('`', '\\`');
            const count = item.changes === null ? '⚪' : (item.changes ? '🟡 ' : '🟢 ') + item.changes;
            return `| ${name} | ${count} | ${icons[item.dev]} | ${icons[item.main]} |`;
        }), '',
        `${rows.length} ${rows.length === 1 ? 'branch' : 'branches'} · ${files} uncommitted ${files === 1 ? 'file' : 'files'} · ${pending} pending DEV` +
            (unknown ? ` · ${unknown} unknown DEV` : '')].join('\n');
}
