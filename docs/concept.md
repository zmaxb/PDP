# PDP Concept v1.0

[Overview](../README.md) · [GitFlow](gitflow.md) · [Core specification](core-specification.md)

Project Delivery Pattern (PDP) gives a team a common way to request work and verify the outcome. A project can start with one operation and keep its existing workflow everywhere else.

## Scope of a request

**The owner decides what runs.** A request to preview committed changes leaves local edits, DEV and published releases alone. Committing edits first requires a command that includes that step.

The owner can override defaults. The selected operation and explicit options authorize the work they describe without repeated prompts. Access controls, branch protections and signing requirements still apply. Approval covers only the specified revision and scope.

An agent translates a natural-language request into a supported command, announces it and explains the result. It asks for clarification when ambiguity would change the target or effect. A formal command supplies arguments directly. An alias supplies one exact argument list. Unknown aliases run nothing.

## Resolving a request

For “Build the Windows application from DEV”, the action is Build, the environment is DEV and the application is Windows. A **profile** connects that application to its environment and resources. Windows and Web can use different build machines for the same revision. Each supported action needs its own implementation or an existing compatible tool.

### Selection rules

1. Use the requested profile or application. Fall back to the environment default only when neither was specified. Stop if the requested target is unavailable.
2. Include all application components unless the owner selects a subset. If Server and Web must deploy together, explain the constraint before updating either one.
3. Select the source independently of the target. Record the exact revisions before using them.
4. Resolve prerequisites for assigned steps before making the affected changes. A missing mobile signing key cannot block a Web-only build.

## Composing an operation

A **block** performs one reusable action. An **operation contract** lists the blocks to run, their inputs, order and conditions. Core carries the candidate and results from one block to the next. The project connects each block to a tool and checks the evidence it returns.

- **Build** creates or reuses an artifact for a specific revision, platform and set of build inputs.
- **Test** runs the assigned suites and records counts, failures and reasons for skips.
- **Update** delivers a revision and checks service health. Product tests run only when the contract assigns them.
- **Public** delivers existing packages and confirms their identity at each destination. A missing package never triggers a build.

For example, a checked update builds and tests one **candidate**, the exact source prepared for the request. Deployment consumes that build even if the source branch has moved in the meantime. [GitFlow](gitflow.md#commands) also uses these blocks in Prerelease and Release.

## When can you reuse a result?

A merge can preserve the tested tree while changing the commit SHA. If all relevant test inputs match, the original results can still apply. An installer that embeds the commit SHA must match the required revision. Matching version numbers alone cannot establish that.

Keep the original evidence. Check the suite and inputs for tests, build settings and digest for packages, and the actual remote revision, tag or asset for publication. For a deployment, confirm both the active revision and service health.

When combining branches, record the base, input revisions and resulting tree. Work in an isolated checkout and preserve staged conflict resolutions. Leave decisions that could discard work or change intended behavior to the owner.

## Interruption and continuation

A failed step stops dependent work. Explicitly independent destinations can continue. A missing IPA affects only iOS, while an unknown shared source stops delivery to every device.

Suppose a push succeeds but the connection drops during activation. Report the published revision and the failed operation. The installed revision remains unknown.

On an explicit [Resume](core-specification.md#resume), inspect the target first. If the expected image is active, verify its health without repeating the push or activation. If the target cannot confirm its state, preserve progress and report the missing evidence.

Retries, repairs, rollbacks and cleanup must stay within the requested contract. This includes any safety rollback built into the activation tool.

## Results

Report what changed, what remains unknown and the impact of each warning, failure or blocker. Include the step, actual diagnostic and cause when known. Retain individual destination results even if the operation fails overall.

| Status | Meaning |
| --- | --- |
| `PASS` | Evidence confirms success. |
| `WARN` | The step succeeded with a specific noncritical warning. |
| `FAIL` | Execution failed or the evidence was invalid. |
| `BLOCKED` | A technical prerequisite was missing. |
| `SKIPPED` | A declared condition skipped an assigned step. |
| `NOT_RUN` | An earlier stop prevented an assigned step from starting. |

End with an [Execution Summary](../README.md#execution-summary) showing assigned stages, measured durations and total wall time. Use a dash for unavailable measurements. For reused results, report the time spent confirming them now. Mention excluded tests in the narrative and omit them from the table. An assigned suite needs evidence that tests actually ran.

## Project settings

Version shared definitions with the project. Give each setting one source. Keep paths and hosts in local settings or the external environment, and secrets in existing credential stores. Ordinary operations leave configuration unchanged. See [where a change belongs](core-specification.md#6-where-a-change-belongs) when extending a project.
