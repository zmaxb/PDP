# PDP — Project Delivery Pattern

PDP lets you run a project's build, test and delivery tools from a command line or through a coding agent. The project defines each operation once. Both entry points use the same steps and report the same results.

## GitFlow commands

In a project using [PDP GitFlow](docs/gitflow.md), send an alias on its own. Start with `-status` to see which features have reached DEV and MAIN. Local edits count as pending work, even when the branch tip is already integrated.

### Preview and DEV

To try several features together before merging them, send `-pups` or pass `update prev-checked --all-features` to the project launcher.

GitFlow combines **all local feature branches** over remote DEV in a temporary checkout. It uses committed changes and leaves the original branches alone.

```text
Prepare → Build → Basic tests → Deploy to Preview → Verify
```

If Basic fails, Preview stays on its previous revision. If the deployment succeeds, the project checks which revision is running and whether the service is healthy.

| Target | Use committed changes | Commit local edits first |
| --- | --- | --- |
| Preview the current feature | `-pup` | `-pupc` |
| Preview all local features | `-pups` | `-pupsc` |
| Integrate the current feature into DEV | `-dup` | `-dupc` |
| Integrate all local features into DEV | `-dups` | `-dupsc` |

**Upgrading from v1.0.0?** Use `-dups` and `-dupsc` in place of the old `-dup` and `-dupc` to continue integrating all local features. For standalone updates, use `update dev --all-features` to keep the previous behavior.

All eight aliases run Basic tests. Standalone `update prev` and `update dev` select the current feature branch and omit product tests by default. Add `--all-features` to select all local features.

### Branches

- `-commit` commits edits in the current feature worktree.
- `-commits` commits edits in every changed local feature worktree.
- [`-prune`](docs/gitflow.md#prune) removes integrated feature branches and clean linked worktrees on explicit request. Git-visible changes, locks and uncertain state keep both branch copies. **Ignored files are removed with the worktree.**

### Releases and devices

- `-prerelease` builds and tests the DEV candidate across platforms, then updates DEV Web.
- `-release` builds and tests the candidate, merges the approved PR, updates Production and publishes Server and Desktop packages.
- `-public` delivers existing stable packages to personal devices. Each device gets its own result.

See the [GitFlow reference](docs/gitflow.md#commands) for exact arguments, source selection and recovery.

## Try it locally

Run these commands from this checkout with Node.js. The [sample project](test/project.mjs) simulates delivery in memory. It needs no package install, credentials or services.

```sh
node src/pdp.mjs test/project.mjs -go
```

### Execution Summary

The first run completes four stages. The CLI writes the result as JSON to stdout and prints stage timings and the total to stderr. To see what happens when a prerequisite is missing, run the same operation with an extra check.

```sh
node src/pdp.mjs test/project.mjs check lab --extra
```

The sample deliberately omits the `special` resource. Expect `extra` to report `BLOCKED`, `ship` to report `NOT_RUN` and the process to exit with code 1.

## Adopt PDP

Follow the [adoption guide](docs/adoption.md) or give this prompt to a coding agent with access to both repositories.

```text
Integrate Project Delivery Pattern (PDP) into this project.
Read https://github.com/zmaxb/PDP/blob/main/docs/adoption.md first.

Trace the existing build, test and delivery commands. Reuse the project's tools
and the shared PDP Core and GitFlow. Keep changes in this project.
Preserve existing safeguards. Flag incompatible behavior before changing it.

Verify with isolated examples. Do not deploy, publish or change live infrastructure.
Show me the working commands, what you verified and what remains unsupported.
```

[Concept v1.0](docs/concept.md) · [Core specification v1.0](docs/core-specification.md) · [GitFlow](docs/gitflow.md) · [Agent instructions](AGENTS.md) · [MIT License](LICENSE)
