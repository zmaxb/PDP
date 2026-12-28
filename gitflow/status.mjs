import { execFileSync } from 'node:child_process';

function read(root, ...args) {
    return execFileSync('git', ['--no-optional-locks', '--no-replace-objects', ...args], {
        cwd: root, encoding: 'utf8', stdio: 'pipe', maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
    });
}

function changedFiles(path, ref, sha) {
    if (!path) return null;
    try {
        const records = read(path, 'status', '--porcelain=v2', '--branch', '--renames', '-z', '--untracked-files=all',
            '--ignore-submodules=none').split('\0');
        if (!records.includes('# branch.oid ' + sha) || !records.includes('# branch.head ' + ref)) return null;
        let count = 0;
        for (let i = 0; i < records.length; i++) {
            if (!records[i] || records[i].startsWith('#')) continue;
            if (records[i].startsWith('2 ')) i++; // Original path of a rename.
            count++;
        }
        return count;
    } catch { return null; }
}

function relation(root, first, last) {
    try { read(root, 'merge-base', '--is-ancestor', first, last); return true; }
    catch (error) { return error.status === 1 ? false : null; }
}

function target(root, tip) {
    if (!tip) return () => 'unknown';
    const recorded = new Map();
    const shallow = read(root, 'rev-parse', '--is-shallow-repository').trim() === 'true';
    try {
        // MAIN may contain DEV squash commits through the second parent of a release merge.
        const history = read(root, 'log', '--topo-order', '--format=%(trailers:key=PDP-Feature,valueonly,unfold)', tip);
        for (const line of history.split('\n').filter(Boolean)) {
            const [branch, sha, extra] = line.split(' ');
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
    const inDev = target(root, tips.get(dev)), inMain = target(root, tips.get(main));
    return refs.map(line => {
        const [branch, sha] = line.split(' ');
        const changes = trees.has(branch) ? changedFiles(trees.get(branch), branch, sha) : 0;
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
