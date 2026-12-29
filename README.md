# claude-setup

An installer for a Claude Code setup: safety hooks, permission and sandbox settings, `CLAUDE.md` rules,
plugins and skills. Everything comes in packs, and every pack is opt-in: an interactive picker shows
what each pack does, and you install only what you check. Third-party skills and plugins are installed
from their upstream sources, never copied into this repository.

## Requirements

- Node 20 or later.
- Claude Code, with `claude` on your `PATH` (plugin packs use `claude plugin`).
- Python 3 for the hook packs (`safety-guard`, `sandbox-miss`).
- `jq` for `quiet-tests`.

## Quick start

Open the picker:

    npx -y github:Kyriakos-Bekas/claude-setup

See what a profile would change, without writing anything:

    npx -y github:Kyriakos-Bekas/claude-setup install --profile kyriakos --dry-run

## Commands

| Command               | What it does                                                        |
| --------------------- | ------------------------------------------------------------------- |
| `install`             | Pick packs and install them. The default command.                   |
| `update`              | Update installed packs: files, settings, plugins and skills.        |
| `update --check`      | Show what an update would change; exit 1 on local changes.          |
| `status`              | Show installed packs and files edited since install.                |
| `uninstall <pack...>` | Remove packs: their files, settings entries and `CLAUDE.md` blocks. |

Options:

| Option             | Meaning                                                   |
| ------------------ | --------------------------------------------------------- |
| `--profile <name>` | Start from a profile (install).                           |
| `--packs a,b`      | Add packs without the picker; installed packs stay.       |
| `--link`           | Symlink repo files instead of copying (local clone only). |
| `--yes`, `-y`      | No prompts: accept defaults, keep local edits.            |
| `--dry-run`        | Show the plan, write nothing.                             |
| `--check`          | (update) Show what would change, exit 1 on local changes. |
| `--help`           | Show help.                                                |

Exit codes: 0 success, 1 failure (or `--check` found local changes; pending upstream updates alone exit 0), 2 bad arguments (or no terminal for prompts without `--yes`), 3 refused before any write.

## Packs

"Pre-checked" means the box is ticked when the picker opens. Nothing installs unless you confirm.

| Pack                 | Group    | Pre-checked | What it does                                                                                | Upstream                                                                                        |
| -------------------- | -------- | ----------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `safety-guard`       | safety   | yes         | Hook that blocks destructive commands and asks before risky ones.                           |                                                                                                 |
| `sandbox-miss`       | safety   | yes         | Hook that names the host or path the sandbox blocked and suggests the settings entry.       |                                                                                                 |
| `quiet-tests`        | safety   | no          | Hook that keeps only the last 80 lines of test and build output.                            |                                                                                                 |
| `base-permissions`   | settings | yes         | Allow read-only commands; deny sudo, force push, hard reset, disk tools and `.env` reads.   |                                                                                                 |
| `broad-permissions`  | settings | no          | Allow file edits, network tools, git, gh and package managers. Pair it with `safety-guard`. |                                                                                                 |
| `sandbox`            | settings | yes         | Run Bash in the OS sandbox with registries and GitHub reachable.                            |                                                                                                 |
| `claude-md-core`     | rules    | yes         | Git: commit as you go, push once.                                                           |                                                                                                 |
| `claude-md-english`  | rules    | no          | Always reply in English.                                                                    |                                                                                                 |
| `workflow-rules`     | rules    | no          | Agent workflow rules: plain commands, declare the loop, review before finishing.            |                                                                                                 |
| `plugin-superpowers` | plugins  | yes         | Process skills: brainstorming, plans, TDD, debugging, code review.                          | [obra/superpowers](https://github.com/obra/superpowers)                                         |
| `plugin-caveman`     | plugins  | no          | Terse reply mode and small helper agents.                                                   | [JuliusBrussee/caveman](https://github.com/JuliusBrussee/caveman)                               |
| `plugin-cloudflare`  | plugins  | no          | Cloudflare Workers, Pages and platform skills.                                              | [cloudflare/skills](https://github.com/cloudflare/skills)                                       |
| `skills-marketing`   | skills   | no          | Marketing skills; pick individual skills.                                                   | [coreyhaines31/marketingskills](https://github.com/coreyhaines31/marketingskills)               |
| `skills-motion`      | skills   | no          | Animation, gestures and UI polish skills; pick individual skills.                           | [emilkowalski/skills](https://github.com/emilkowalski/skills)                                   |
| `skills-uiux`        | skills   | no          | UI/UX design skills; pick individual skills.                                                | [nextlevelbuilder/ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) |
| `skills-humanizer`   | skills   | no          | Rewrite AI-sounding text.                                                                   | [blader/humanizer](https://github.com/blader/humanizer)                                         |
| `skills-find-skills` | skills   | no          | Discover and install more skills.                                                           | [vercel-labs/skills](https://github.com/vercel-labs/skills)                                     |
| `skills-impeccable`  | skills   | no          | Frontend design and polish skill, installed by its own installer.                           | [pbakaus/impeccable](https://github.com/pbakaus/impeccable)                                     |

Each upstream project has its own license; see its repository.

## What the installer changes

- **Files** under `~/.claude` (for example `~/.claude/hooks/guard.py`). A file you edited, or one
  that was there before install, is never overwritten without asking; with `--yes` your edit is
  kept. Uninstall deletes only files that still match what the installer wrote.
- **Plugins and skills** that were installed before claude-setup are left alone: they are not
  reinstalled, and uninstall does not remove them.
- **`~/.claude/settings.json`** is merged, never replaced. You see a diff and confirm first.
  - Arrays of strings (`permissions.allow`, `permissions.deny`, `permissions.ask`,
    `sandbox.network.allowedDomains`, `sandbox.filesystem.allowWrite`, `sandbox.excludedCommands`):
    union, existing order first, new entries appended.
  - `hooks.<event>`: matcher groups are appended. A hook whose `command` string already exists under
    that event is not added again. The state file records each added hook so uninstall removes exactly
    those.
  - Objects (`sandbox`, `enabledPlugins`, `extraKnownMarketplaces`): merged key by key.
  - Scalars (`model`, `effortLevel`, `theme`, `defaultMode`): set only when absent. A differing
    existing value is kept unless you confirm the override in the diff step.
  - Existing user `deny` entries are never removed.
  - The merge runs in memory. The result is written once, atomically (temp file, then rename).
  - An existing `settings.json` that does not parse stops the command before any write.
- **`~/.claude/CLAUDE.md`**: each rules pack owns one block between
  `<!-- claude-setup:begin <pack-id> -->` and `<!-- claude-setup:end <pack-id> -->`. Text outside the
  markers is yours and is never touched. If your own text already has a block's lines, the plan
  notes it, so you can remove the loose copies.
- **Backups**: `settings.json` and `CLAUDE.md` are copied to
  `~/.claude/backups/claude-setup-<timestamp>/` before each write.
- **State**: `~/.claude/.claude-setup.json` records each installed pack, its version, mode and files,
  so `update`, `status` and `uninstall` know what belongs to the installer.
- **Plugins and skills** install through `claude plugin` and the skills CLI (`npx skills`).

## Link mode for maintainers

    git clone https://github.com/Kyriakos-Bekas/claude-setup
    cd claude-setup
    pnpm install
    node bin/claude-setup.js install --link

In link mode, files in `~/.claude` are symlinks into the clone, so edits in the clone are live. `update`
runs `git pull --ff-only` first. On Windows, symlinks need Developer Mode.

## Local overlay

Packs and profiles that only make sense on your machine (work skills, absolute paths) go in a
gitignored `local/` folder. See [local.example/README.md](local.example/README.md).

## Adding a pack

    packs/<id>/
      pack.json
      claude-md.md      # optional CLAUDE.md block
      files/            # optional files copied into ~/.claude

A minimal `pack.json`:

```json
{
  "id": "my-rule",
  "version": "1.0.0",
  "group": "rules",
  "title": "My rule",
  "description": "One line on what it does.",
  "default": false,
  "claudeMd": "claude-md.md"
}
```

Other fields: `requires` (commands that must be on `PATH`), `files` (`from`, `to`, `mode`), `settings` (a
`settings.json` fragment), `plugins`, `skills` and `commands`. See the packs in `packs/` for examples.

## License

MIT for this repository's files. Third-party skills and plugins keep their own licenses.
