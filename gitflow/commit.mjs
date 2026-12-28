import { copyFileSync, mkdtempSync, rmSync, existsSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Blocked } from '../src/pdp.mjs';
import { commitText } from '../conventions/index.mjs';
import { checked, gitAt, localRef, require } from './source.mjs';

const status = cwd => gitAt(cwd, 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all');

// Snapshot the final content without changing the developer's index during preflight.
function stagedTree(cwd, dir, branch) {
    const temp = mkdtempSync(join(tmpdir(), 'pdp-index-'));
    try {
        const index = join(temp, 'index');
        copyFileSync(join(dir, 'index'), index);
        const git = (...args) => checked(args, { cwd, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_INDEX_FILE: index } });
        git('add', '-A', '--', '.');
        return git('write-tree');
    } finally {
        rmSync(temp, { recursive: true, force: true });
    }
}

function inspect(repo, cwd, branch, sha, messages, conventions) {
    require(existsSync(cwd) && gitAt(cwd, 'symbolic-ref', 'HEAD') === localRef(branch) &&
        gitAt(cwd, 'rev-parse', 'HEAD') === sha, 'Worktree changed or unavailable for ' + branch);
    const dir = gitAt(cwd, 'rev-parse', '--absolute-git-dir');
    for (const marker of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'BISECT_LOG'])
        require(!existsSync(join(dir, marker)), branch + ' has an unfinished Git operation: ' + marker);
    const snapshot = status(cwd);
    if (!snapshot) return { branch, sha, cwd, snapshot };
    const paths = new Set();
    for (const line of snapshot.split('\0').filter(Boolean)) {
        const path = line.slice(3);
        require(!paths.has(path) && /^(?:\?\?|[MADT] | [MADT])$/.test(line.slice(0, 2)) && !path.endsWith('/'),
            'Review conflicting, partial or nested changes in ' + branch + ': ' + path);
        paths.add(path);
    }
    const files = [...paths];
    const supplied = messages?.[branch];
    const fields = { type: 'chore', scope: branch.slice(repo.gitflow.feature.length),
        summary: 'Update ' + files[0] + (files.length > 1 ? ' and ' + (files.length - 1) + ' more' : ''),
        ...(typeof supplied === 'object' && supplied) };
    const message = commitText(typeof supplied === 'string' ? supplied : fields, conventions);
    require(message, 'Empty commit message for ' + branch);
    return { branch, sha, cwd, snapshot, message, tree: stagedTree(cwd, dir, branch) };
}

export function confirmCommits(repo, output) {
    return output.inputs?.length > 0 && output.inputs.every(({ branch, sha }) =>
        repo.git('rev-parse', '--verify', localRef(branch)) === sha);
}

export function commitFeatures(repo, request, messages, conventions) {
    const changes = [];
    try {
        const { feature, main, dev } = repo.gitflow;
        const all = request.values['all-features'];
        require(feature && !request.values.branch, 'Commit requires current or all feature worktrees.');
        const trees = new Map();
        for (const record of repo.git('worktree', 'list', '--porcelain', '-z').split('\0\0')) {
            const lines = record.split('\0');
            const cwd = lines[0].slice('worktree '.length);
            if (!all && (!existsSync(cwd) || realpathSync(cwd) !== realpathSync(repo.root))) continue;
            const ref = lines.find(line => line.startsWith('branch refs/heads/'));
            if (!ref) {
                if (existsSync(cwd) && !lines.includes('bare')) {
                    const dotGit = join(cwd, '.git');
                    if (!existsSync(dotGit)) continue;
                    const dir = gitAt(cwd, 'rev-parse', '--absolute-git-dir');
                    for (const marker of ['rebase-merge', 'rebase-apply']) {
                        const head = join(dir, marker, 'head-name');
                        if (existsSync(head)) require(!readFileSync(head, 'utf8').startsWith(localRef(feature)),
                            'Unfinished feature rebase in ' + cwd);
                    }
                }
                continue;
            }
            const branch = ref.slice('branch refs/heads/'.length);
            if (!branch.startsWith(feature)) continue;
            require(!trees.has(branch), 'Multiple worktrees for ' + branch);
            trees.set(branch, cwd);
        }
        const branches = all ? repo.git('for-each-ref', '--sort=refname', '--format=%(refname:strip=2)',
            localRef(feature)).split('\n').filter(Boolean) : [...trees.keys()];
        require(branches.length, 'Select a local feature branch.');
        const targets = branches.map(branch => {
            require(branch.startsWith(feature) && branch !== main && branch !== dev, 'Invalid feature branch ' + branch);
            const sha = repo.git('rev-parse', '--verify', localRef(branch));
            const cwd = trees.get(branch);
            return cwd ? inspect(repo, cwd, branch, sha, messages, conventions) : { branch, sha };
        });
        for (const { branch, sha, cwd, snapshot, message, tree } of targets) {
            if (!snapshot) continue;
            const git = (...args) => gitAt(cwd, ...args);
            require(git('symbolic-ref', 'HEAD') === localRef(branch) && git('rev-parse', 'HEAD') === sha &&
                status(cwd) === snapshot, 'Worktree changed before Commit: ' + branch);
            git('add', '-A', '--', '.');
            require(git('write-tree') === tree, 'Worktree content changed during Commit: ' + branch);
            git('commit', '-m', message);
            const revision = git('rev-parse', 'HEAD');
            changes.push({ branch, previous: sha, revision });
            require(git('show', '-s', '--format=%P', revision) === sha && git('rev-parse', 'HEAD^{tree}') === tree &&
                !status(cwd), 'Unexpected Git result for ' + branch);
        }
        const inputs = targets.map(({ branch, sha }) => ({ branch,
            sha: changes.find(change => change.branch === branch)?.revision ?? sha }));
        require(confirmCommits(repo, { inputs }), 'Feature tips changed during Commit.');
        return { changes, inputs };
    } catch (error) {
        return { status: error instanceof Blocked ? 'BLOCKED' : 'FAIL', error: error.message, changes,
            impact: 'Commit stopped. Earlier commits remain in their worktrees. Check the index of the failing worktree.' };
    }
}
