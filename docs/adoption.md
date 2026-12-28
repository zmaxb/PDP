# PDP Adoption Guide

[Overview](../README.md) · [AI prompt](../README.md#adopt-pdp) · [Core specification](core-specification.md) · [GitFlow](gitflow.md)

Start with one operation your project already performs. Keep the integration in your project and pin an accessible PDP revision. Use the existing launcher, Core and GitFlow.

## Trace one command

For a Web project, start with `update prev web`. Follow the launcher through deployment scripts, CI jobs and scheduled workers. Find out which revision they use, what they change and how you can tell which revision is serving traffic.

If pushing a branch already triggers deployment, let that worker finish and verify its result. Starting a second deployment could replace the revision you meant to check.

## Connect the tools

1. Map the application to its environment through a profile. For example, `default-dev` can select `dev-web`. Keep machine settings local and credentials in the existing secret store.
2. Follow the [minimum project contract](core-specification.md#2-minimum-project-contract). The [sample project](../test/project.mjs) shows how to bind actions and check results.
3. Reuse [GitFlow contracts and aliases](gitflow.md#bind-a-project) where they match the project. Define any different sequence in a project contract. Each alias selects one command.
4. Pin the source once and pass the candidate and outputs through the assigned steps. If you support [Resume](core-specification.md#resume), retain the evidence needed to continue.

Expose only commands you can verify. A build needs a digest and source revision. A test run needs the suite, revision and actual test counts. An update needs a healthy instance running the expected revision.

If a shared command would change branch policy, approval scope or delivery behavior, explain the difference and leave that part unchanged until the owner decides.

## Check the integration

Use a temporary repository and simulated targets. Keep live environments, remote branches and published artifacts untouched.

- Compare a command and its alias. They should select the same steps.
- Fail a required step. Dependent work should stay `NOT_RUN`.
- Request an unavailable target. Check that nothing runs against a substitute.
- If Resume is available, interrupt an operation. Check that continuation reuses verified work.

Document supported commands and their effects in the project's existing instructions. Report what passed, what you simulated and what still needs access or a decision. A simulated delivery proves only the command path.
