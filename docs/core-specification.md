# PDP Core Specification v1.0

[Overview](../README.md) · [Concept](concept.md) · [GitFlow](gitflow.md) · **Core specification**

[Core](../src/pdp.mjs) resolves a command, runs the assigned steps and measures their results. The project supplies the tools and verifies their effects.

## 1. Boundary

Core selects profiles and components from project definitions, expands contracts into ordered steps and carries each candidate and its outputs through the operation. On Resume it restores the plan and asks the project to confirm prior results.

The project chooses revisions, defines suites and independent targets, stores progress and inspects destinations. It owns access controls and release policy. An agent translates natural language and explains the [result](concept.md#results).

## 2. Minimum project contract

Start with the [working example](../test/project.mjs). The CLI loads a trusted JavaScript module with a default export. The interface is synchronous. Keep configuration and saved evidence JSON-compatible and free of credentials.

```sh
node src/pdp.mjs test/project.mjs check lab
```

The sample maps `check lab` to `check/lab` and selects profile `a`. The contract lists five steps. Only four run by default because the `extra` block declares `optional: "extra"`.

### Project fields

| Field | What to provide |
| --- | --- |
| `general`, `environments`, `applications`, `profiles` | Environment defaults, supported environments, application components and profile bindings. |
| `read(id)` or `operations` | Return a contract by ID or supply a directory of Markdown files named by ID, each containing a fenced JSON contract. |
| `actions` | A synchronous function for each assigned action. |
| `confirmed` | A function that checks fresh and reused evidence against the expected inputs. |
| `aliases`, `commands`, `options` | Optional exact alias records, command mappings and additional Node `parseArgs` options. |
| `resolve` | Required for declared resource needs. Check them before the action. |
| `checkpoint`, `reconcile` | Storage and recovery hooks for resumable operations. |

### Exchange for one block

1. `resolve(block, step)` checks prerequisites. Throw `Blocked` naming a missing setting.
2. `actions[name](block, id, step)` returns evidence, effects and any `status`, `warning`, `error` or `impact`. A confirmed `candidate` replaces the current candidate.
3. `confirmed(name, output, candidate, request, step, block)` receives the prior candidate. Return exactly `true` for valid evidence. Explain mismatches with a specific error. A successful process exit alone cannot confirm an external effect.

Treat block inputs as read-only. The block carries `request`, target `execution`, current `candidate`, prior `outputs` and any `previous` checkpoint entry. Each assigned invocation has a path. In the example, `ship` reads `outputs.get('0.1').artifact` from the second child, `compile`.

## 3. Execution rules

Follow the [selection rules](concept.md#selection-rules). Resolve aliases exactly and reject unknown commands, cycles and missing actions before work starts. A contract declares one `action` or an ordered list of `steps`.

| Contract fields | Behavior |
| --- | --- |
| `environment`, `profile`, `application`, `driver` | Bind or constrain a target. A nested profile shares the enclosing source. |
| `inputs`, `defaultInputs`, `required` | Accept declared options, apply defaults and require necessary values. |
| `optional`, `skipWhen` | Exclude unassigned steps and their resources during planning. |
| `needs`, `after`, `before` | Declare resources and ordering constraints. Group needs pass to descendants. |
| `partial: true` | Allow a supported subset of application components. |
| `allowSkip: true` | Accept a runtime `SKIPPED` result with a reason. |
| `independent: true` | Give each child the same initial candidate and shared inputs. Continue siblings after a destination failure. |

Place shared prerequisites before an independent group. A failure there stops the group. In a sequential composition, `FAIL` or `BLOCKED` stops dependent steps. Never add repairs, retries or promotions implicitly.

### Passing a build to deployment

The [Preview contract](../gitflow/contracts.json) assigns `build/prev` before `deploy/prev`. The deployment declares which inputs come from the build.

```json
{
  "fromStep": { "sha": "build", "artifact": "build" },
  "required": ["sha", "artifact"]
}
```

During planning, a preceding build satisfies these requirements. The deployment action reads the actual values from the build output. A standalone deployment needs both values from the caller. The project checks that the artifact belongs to the selected revision.

## 4. Results and continuation

Use `pdp(args, project, announce)` to run a command and `summary(result)` for the table. The CLI writes JSON to stdout and announcements and the summary to stderr. Only `PASS` and `WARN` exit successfully.

Return assigned stages in order, including [status and diagnostics](concept.md#results). For independent results, precedence is `FAIL` → `BLOCKED` → `WARN` → `PASS`. A skipped or unstarted step provides no proof of success.

### Resume

Resume requires an explicit `--resume` request. Use `--profile ID` to select a pending operation. The [sample](../test/project.mjs) keeps state in memory for one process. A launcher that resumes across invocations needs durable storage.

1. `checkpoint.save(state)` persists the request, plan, candidate, progress and effects before writes and after outcomes. Retain the workspace, authorization, evidence, artifact references and digests.
2. `checkpoint.load(profile)` returns the pending operation. Core compares the plan and bindings. `checkpoint.applicable(state, request)` must return `true` only if external inputs and authority still apply.
3. Core reconfirms saved outputs in order. For an uncertain write, `reconcile(block, step)` returns the observed output for confirmation, `false` for verified absence of effects or no value to block a repeat.

A failure known to have made no changes can return `uncertain: false`. Preserve progress on mismatches.

## 5. Reuse across GitFlow projects

[GitFlow](gitflow.md#bind-a-project) supplies optional commands, Git actions and contracts. Projects can share them while supplying different tools. Keep unsupported combinations unavailable.

## 6. Where a change belongs

| Change | Edit |
| --- | --- |
| Shortcut for an existing command | Alias catalog |
| Target supported by an existing tool | Profile, resources and operation binding |
| Suite supported by an existing test tool | Suite definition and assignment |
| New sequence of existing actions | Operation contract |
| Installer, Git workflow or delivery check | Technical action and evidence checker |
| Selection, stopping or reporting behavior shared by every project | Core |

Run the regression suite from the repository root with Node.js and Git available.

```sh
node --test test/*.test.mjs
```
