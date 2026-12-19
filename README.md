# aip

Give a task to a team of coding agents and review the result in your Git repository.
Each group works in its own worktree. You can follow progress, answer questions
and inspect changes from the terminal or the web panel.

## Requirements

Install Node.js 24+, npm, Git 2.20+ and an authenticated agent CLI.
The starter pipeline uses Claude Code. [Choose another runtime](docs/configuration/runtimes.md)
if you use Pi, OpenCode or another CLI.

## Install

```sh
npx @hoknie/aip@latest setup
```

This installs `aip` and connects supported hosts. You still need to enable the runtime.
See [installation and updates](docs/getting-started/install.md) for other options.

## Quick start

**1. Set up a repository.** From its root, run `aip init`. This creates a
planner, a coder and a reviewer in `aip/`.

**2. Enable the agent.** Run `aip web --open` and go to **Settings → Runtimes →
Claude Code → Enabled**. For terminal setup, set `runtimes.claude.enabled`
to `true` in `~/.config/aip/settings.yaml`.

**3. Start small.** Choose a task whose result you can check in a diff.

```sh
aip config check
aip run start feature --task "Document how to run the tests in README.md"
aip run watch
```

If the run says `needs_human`, [answer the question](docs/usage/runs.md#answering-a-specialist)
in the panel or the terminal.

**4. Inspect the result.** Default local delivery leaves uncommitted changes.
Use `git status --short` to spot new files and `git diff` to review edits.
If delivery is pending, [inspect the run before applying it](docs/usage/runs.md#getting-the-result).

<details>
<summary>What did aip init create?</summary>

`aip/settings.yaml` limits concurrent work and lists allowed commands.

```yaml
max: 2
defaults:
  runtime: claude
  allow_commands: ["npm test*"]
```

`aip/pipelines/feature.yaml` defines the order of work and limits review rounds.

```yaml
steps:
  - { id: plan, specialist: planner }
  - { id: code, specialist: coder }
  - id: review
    specialist: reviewer
    on_reject:
      goto: code
      max_rounds: 5
      review:
        protocol: cases
        stagnant_rounds: 2
        recovery_step: plan
        required_checks: []
```

Set [required checks](docs/configuration/review-cycles.md) and
[permissions](docs/configuration/permissions.md) for your project before asking agents to run tests.

</details>

## Documentation

[All guides](docs/README.md) · [Run a task](docs/usage/runs.md) ·
[Queue work](docs/usage/queue.md) · [Configure a pipeline](docs/configuration/pipelines.md) ·
[Share a server](docs/configuration/server.md)

For flags, run `aip <command> --help`. See also [Development](docs/development.md)
and the [changelog](CHANGELOG.md).
