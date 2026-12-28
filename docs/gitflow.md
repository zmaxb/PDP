# PDP GitFlow

[Overview](../README.md) · [Concept](concept.md) · **GitFlow** · [Core specification](core-specification.md)

GitFlow connects [shared commands](../gitflow/aliases.json) to [operation contracts](../gitflow/contracts.json). Your project supplies the checkout, profiles, credentials and tools.

[Commands](#commands) · [Commit](#commit) · [Recovery](#git-effects-and-continuation) · [Conventions](#conventions) · [Project setup](#bind-a-project)

## Commands

Send an alias on its own. The middle column shows the exact arguments a project launcher receives. To change options, use a formal command.

| Alias | Command | Assigned work |
| --- | --- | --- |
| `-status` | `status` | [Show feature branches](#status) without changing Git or operation state |
| `-commit` | `commit current` | Commit only the current feature worktree |
| `-commits` | `commit all` | Commit each dirty local feature worktree |
| `-pup` | `update prev-checked` | Current local feature tip, Build, Basic, Preview deployment and verification |
| `-pupc` | `update prev-checked --commit` | Commit current, then the same checked Preview as `-pup` |
| `-pups` | `update prev-checked --all-features` | Same sequence on an isolated composition of all local features over remote DEV |
| `-pupsc` | `update prev-checked --all-features --commit` | Commit all, then the same checked Preview as `-pups` |
| `-dup` | `update dev-checked` | Integrate the current feature into DEV |
| `-dupc` | `update dev-checked --commit` | Commit the current feature, then run the same update as `-dup` |
| `-dups` | `update dev-checked --all-features` | Integrate all local features into DEV |
| `-dupsc` | `update dev-checked --all-features --commit` | Commit all changed feature worktrees, then run the same update as `-dups` |
| `-prune` | `prune dev` | [Remove integrated feature branches](#prune) locally and on the remote |
| `-prerelease` | `prerelease dev` | Pin remote DEV, build and test Web and native platforms, then deploy and verify DEV Web |
| `-release` | `release prod` | Prepare the versioned candidate and PR, build and test, merge, prepare personal mobile and official packages, deploy, verify and publish Server and Desktop |
| `-public` | `public personal` | Pin remote main once and independently deliver existing Linux, Windows, macOS, Android and iOS packages |

### Choose the source

For Preview, the current feature or a single `--branch feature/search` uses that branch’s committed tip directly. Repeat `--branch` to combine branches in argument order. Use `--all-features` to combine every local feature in refname order.

Both combinations start from remote DEV in an isolated checkout. Preview leaves DEV untouched. For DEV, GitFlow always integrates the selected tips on top of remote DEV. Run `-dup` or `-dupc` from the feature worktree you want to integrate. Both stop outside a feature branch. Use `-dups` or `-dupsc` for the all-feature behavior of `-dup` or `-dupc` in v1.0.0.

Start with a clean working tree or use a commit-first alias for local edits. When a DEV update changes the tree, supply a [squash message](#conventions) through the project or pass `--message` to the formal command.

All four checked DEV updates follow this sequence.

```text
Prepare → Squash → Build → Basic → Publish revision → Deploy → Verify → Sync local DEV
```

With `-dupc` or `-dupsc`, Commit runs first. A failed Basic suite prevents publication and deployment.

### Choose the action

- `build dev windows` builds the Windows application from remote DEV.
- `test prev web` and `test dev web` run Basic. `test prod web` runs Basic, Integration and E2E. These commands leave deployments alone.
- `update prev web` and `update dev web` omit product tests by default. Both select the current feature branch by default. Add `--all-features` to include all local features. Request `--integration` or `--e2e` explicitly to include that suite.
- `update prod web` follows the protected PR path for the server scope. It leaves release versions and public packages alone.

Standalone Build, Test and Public acquire their own source. Nested steps share the prepared candidate. Personal delivery uses one main revision across Linux, Windows, macOS, Android and iOS. A missing package blocks only its destination.

## Commit

Use `-commit` for one feature or `-commits` for all local features. Both use the default Preview profile for planning and require no deployment resources.

- Commit uses `git add -A` in each selected worktree. This includes staged and unstaged changes, deletions and new nonignored files such as `.npmrc`.
- GitFlow does not scan filenames or contents for secrets. Review changes before invoking Commit. Keep local credentials outside tracked files and use project ignore rules and Git hooks for project policy. Ignore rules do not exclude files Git already tracks.
- GitFlow checks all selected worktrees before writing. Conflicts, partial staging and unfinished Git operations stop the command.
- Clean branches and tips without worktrees need no commit. Hooks stay enabled. Commit never switches, rebases, pushes or deletes a source feature branch.
- If a later commit fails, earlier commits remain. The failing index may contain staged files. Inspect the reported changes before continuing.

The combined commands pin the resulting tips. Resume verifies the saved Commit result before proceeding.

## Status

`-status` returns one compact table and totals. The Changes column counts staged, unstaged and untracked files per local feature worktree, excluding ignored files. Renames count once. DEV and MAIN each account for both the committed tip and local edits.

| Feature | Changes | DEV | MAIN |
| --- | ---: | :---: | :---: |
| search | 🟡 2 | ❌ | ❌ |
| filters | 🟡 1 | 🟡 | ❌ |
| player | 🟢 0 | 🟡 | ⚪ |

- ✅ The worktree is clean and Git ancestry or a `PDP-Feature` trailer confirms the tip.
- 🟡 An earlier integration is confirmed, but newer commits or local edits remain.
- ❌ Work is pending with no confirmed integration of the feature. A new branch with edits still shows ❌ when its only commit is the shared starting point.
- ⚪ The worktree or remote evidence is unavailable or inconclusive.

GitFlow uses squash trailers and local branch history to distinguish earlier integrations from a shared base. Pending DEV counts 🟡 and ❌ once per branch. Unknown DEV results are counted separately.

GitFlow reads both remote tips in one request. It never fetches missing objects or substitutes stale tracking branches. A custom launcher can call `statusQuery(args, project)` before opening execution state and print the returned `text`. This query needs only the repository root and Git settings. Omit the Execution Summary.

## Prune

**Destructive.** `-prune` (`prune dev`) deletes integrated feature branches locally and on the configured remote. It forcibly removes their linked worktrees, including locked ones. Staged and unstaged edits, untracked files, ignored files, local settings and build outputs can be lost permanently. There is no file inspection, backup or confirmation prompt.

Save anything you need before running it. Run from a checkout you intend to keep. DEV updates never trigger Prune.

- **Integration.** Every existing local and remote tip must be an ancestor of remote DEV or match the latest first-parent `PDP-Feature` entry for that branch. One unconfirmed tip keeps both copies. Only configured feature branches are eligible.
- **Worktrees.** The primary and calling worktrees and their branches stay in place.
- **Revisions.** GitFlow checks remote DEV again before deletion, uses an atomic push with explicit leases, rechecks worktree branches and revisions before removal and deletes local refs at the inspected SHA only.

`DELETED` confirms removal. `KEPT` gives the reason for retaining a branch. Remote deletion happens first. If the operation stops, inspect `changes` and `UNCONFIRMED` entries for partial results.

## Git effects and continuation

### Repeating a squash

GitFlow reads `PDP-Feature` trailers along the first-parent history of the remote base. It skips matching inputs and restores prior ancestry only in the temporary checkout. Without a trailer it uses Git ancestry. Divergent recorded history blocks composition unless the branch already descends from the current base.

If the DEV tree is unchanged, GitFlow skips the commit and push. Otherwise one single-parent commit records all pinned inputs.

### Continuing after an interruption

For a conflict, resolve and stage the indicated files in the pending checkout, then request `--resume`. GitFlow checks the original tips, base and merge parents. A mismatch leaves staged work intact.

After an interrupted push or merge, check the remote result before writing again. Keep the candidate and evidence until completion. Successful compositions remove only their own temporary checkout. Standalone source preparation retains its checkout.

### Local DEV after verification

Checked DEV updates refresh the tracking ref and fast-forward local DEV to the verified revision when safe. A matching branch needs no write. A checked-out DEV worktree must be clean. Divergence, an unavailable or dirty worktree, a moved remote or another sync error produces `WARN` with the reason. The deployment remains verified. No automatic stash or checkout switch occurs. Standalone Update and Prerelease omit this step.

## Conventions

[Name patterns](../conventions/naming.json) · [Writing templates](../conventions/templates) · [Formatters](../conventions/index.mjs)

Supply only project differences in `project.conventions.naming` and `project.conventions.templates`. Explicit owner text wins. Use actual diffs and observed results. Arrays become bullets and empty optional sections disappear. Project rules govern branch names, worktree paths, tags and package versions.

For a feature commit, supply `project.commitMessages` keyed by local branch.

```json
{
  "feature/search": {
    "type": "fix",
    "scope": "search",
    "summary": "keep the selected album after filtering"
  }
}
```

This produces **`fix(search): keep the selected album after filtering`**. Without supplied text GitFlow describes the changed paths.

| Output | How to supply it |
| --- | --- |
| Commit | `commitText(fields, rules)` accepts the fields above and optional `body`, or a literal message. Common types include feat, fix, refactor, perf, docs, test and chore. |
| Squash | Pass `summary` and `changes` in `project.squash`. Literal `--message` takes precedence over `project.message`, then structured text. GitFlow appends the input trailers. |
| Pull request | Call `render('pull-request', fields)` with `summary`, `changes` and any observed `verification`. |
| Release PR | Call `releasePR({ project, version }, notes, rules)` with features, improvements, fixes and downloads or owner Markdown. The returned body can serve as the approved release notes. |

Import these helpers from `@zmaxb/pdp/conventions`. Use `naming(overrides)` for names and `format(pattern, fields)` for plain substitutions. Templates never create report files on their own.

## Bind a project

1. Pin a PDP revision and make it available to the project launcher. Start with the [Core interface](core-specification.md#2-minimum-project-contract) and the [temporary Git fixture](../test/gitflow.test.mjs).
2. Supply absolute `root` and `state` directories and a local checkout. Set `git.remote`, `git.feature`, `git.dev` and `git.main`, typically `origin`, `feature/`, `dev` and `main`. The isolated checkout needs remote access.
3. Bind applications, profiles and components. Override individual definitions through `project.contracts`. Supply synchronous `build`, `test`, `deploy`, `verify` and `public` actions for supported operations. Resolve resources and confirm effects using the step, suite, profile and candidate.
4. Keep artifacts outside the temporary checkout. For Resume, provide [durable checkpoints](core-specification.md#resume), protect pending records and reconcile external effects. Optional `checkpoint.complete(result)` retires a successful record.

```js
import { runGitFlow } from '@zmaxb/pdp/gitflow';
import { summary } from '@zmaxb/pdp';

export function execute(project, args, announce) {
    const result = runGitFlow(args, project, announce);
    const table = result.id === 'status' ? result.text ?? result.error : summary(result);
    return { result, table };
}
```

## Production bindings

The project supplies the following synchronous methods on `production`. All authorization must refer to the real owner request and the project's protected repository.

| Method | Responsibility |
| --- | --- |
| `releaseHead(candidate, request, unchanged)` | Apply project version policy for Release. Check authority and pinned refs before any version commit. Return the resulting remote DEV head and merge tree, including when unchanged. |
| `preparePR(candidate, request)` | Find or create the exact DEV to main PR with English notes and record the received owner authorization for its candidate and scope. |
| `approvedPR(candidate, request)` | Validate repository, parents, tree, scope, authorization and protection rules. Return the PR number and approvalSha256. GitFlow compares the receipt before merge. |
| `merge(pr, candidate)` | Merge the approved PR with the expected head through the hosting provider. Return merged and sha. |
| `mergedPR(candidate, request)` | Reconcile an interrupted response against the original PR. Return its confirmed merge receipt. |

GitFlow verifies the actual main tip, both parents and the tested tree before handing the merged revision to packaging. Keep original test provenance. Validate official artifacts against the delivered revision. The project provides its own version files, hosting API, approval storage and credentials. Personal mobile packages remain separate from public release assets.
