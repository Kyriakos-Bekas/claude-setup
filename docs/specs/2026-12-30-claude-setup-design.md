# claude-setup: design

Date: 2026-12-30
Status: draft, awaiting owner review

## Goal

One git repository is the source of truth for a Claude Code setup: hooks, settings,
global `CLAUDE.md` rules, plugins and skills. On a new machine, the owner runs one
command and gets the same setup. Other people run the same command and pick, item by
item, what they want.

Success criteria:

1. On a fresh machine with Node and Claude Code, `npx github:<owner>/claude-setup install --profile kyriakos`
   reproduces the owner's current global setup (minus private overlay items, which come from `local/`).
2. Another person can install any subset of packs through an interactive picker, and
   nothing is installed that they did not select.
3. Running `install` or `update` twice in a row changes nothing the second time.
4. Existing user settings and `CLAUDE.md` content survive install, update and uninstall.
5. The public repository holds no personal paths, emails, tokens or work-specific content.

## Decisions

| Topic                           | Decision                                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------------ |
| Third-party skills              | Referenced upstream (repo + skill names). Never vendored. Installed at install time.       |
| Installer                       | Node CLI in TypeScript, run with `npx`, picker built on `@clack/prompts`.                  |
| Sync model                      | Copy mode by default. `--link` mode symlinks the repo's own files; only for a local clone. |
| Existing `settings.json`        | Deep merge of pack fragments, diff shown, confirmation, backup first.                      |
| Private and work-specific items | Gitignored `local/` overlay (or a private repo cloned there).                              |
| Core vs opt-in                  | Everything is opt-in. Packs may be pre-checked by default.                                 |
| Repository                      | `claude-setup`, public on GitHub, local clone at `~/dev/cc/claude-setup`.                  |

## Inventory of the current setup

What exists on the owner's machine today and where it goes.

| Item                                                                                                         | Today                                                                 | Pack                                                             |
| ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `~/.claude/hooks/guard.py`, `guard_test.py`                                                                  | own                                                                   | `safety-guard`                                                   |
| `~/.claude/hooks/sandbox-miss.py`                                                                            | own                                                                   | `sandbox-miss` (false-positive fix, see below)                   |
| `~/.claude/hooks/quiet-tests.sh`                                                                             | own                                                                   | `quiet-tests` (project exception moves to `local/`)              |
| `permissions.allow/deny/ask` in `settings.json`                                                              | own                                                                   | `base-permissions`                                               |
| `sandbox` block in `settings.json`                                                                           | own                                                                   | `sandbox` (generic domains only; project domains go to `local/`) |
| `model`, `effortLevel`, `modelSettings`, `theme`                                                             | own                                                                   | profile `kyriakos` only, not a pack default                      |
| `~/.claude/CLAUDE.md` (push policy, guard rule, reply language)                                              | own                                                                   | `claude-md-core`                                                 |
| Reusable workflow rules from a project `CLAUDE.md` (one command per Bash call, review loop, session handoff) | own                                                                   | `workflow-rules`                                                 |
| superpowers plugin (`obra/superpowers-marketplace`)                                                          | plugin                                                                | `plugin-superpowers`                                             |
| caveman plugin (`JuliusBrussee/caveman`)                                                                     | plugin                                                                | `plugin-caveman`                                                 |
| cloudflare plugin (disabled today)                                                                           | plugin                                                                | `plugin-cloudflare`, not pre-checked                             |
| 30 marketing skills (`coreyhaines31/marketingskills`)                                                        | upstream                                                              | `skills-marketing`                                               |
| 17 motion and design skills (`emilkowalski/skills`)                                                          | upstream                                                              | `skills-motion`                                                  |
| `humanizer` (`blader/humanizer`)                                                                             | upstream                                                              | `skills-humanizer`                                               |
| `find-skills` (`vercel-labs/skills`)                                                                         | upstream                                                              | `skills-find-skills`                                             |
| `impeccable` skill, 5 `impeccable-*` agents, its hooks                                                       | upstream                                                              | `skills-impeccable`                                              |
| `ui-ux-pro-max`, `design`, `design-system`, `brand`, `banner-design`, `slides`, `ui-styling`                 | upstream (claudekit family; exact source repo confirmed during build) | `skills-uiux`                                                    |
| `~/.claude/agents/cavecrew-builder.md`                                                                       | copy of caveman plugin agent                                          | dropped (the caveman plugin provides it)                         |
| `dev` skill (work Jira/Figma workflow)                                                                       | own, work-specific                                                    | `local/` overlay                                                 |
| Sandbox domains for personal projects (project APIs and CDNs, Playwright CDNs)                               | own, project-specific                                                 | `local/` overlay                                                 |
| `~/.claude/skills/synced/*` (claude.ai synced skills)                                                        | managed by Claude                                                     | out of scope                                                     |
| Per-project memory under `~/.claude/projects/`                                                               | per project                                                           | out of scope                                                     |

## Architecture

### Repository layout

```
claude-setup/
  packs/
    <pack-id>/
      pack.json
      files/            # optional: files the pack installs
      claude-md.md      # optional: CLAUDE.md snippet
  profiles/
    kyriakos.json       # pack selection and scalar settings for the owner
  local/                # gitignored overlay, same structure as packs/ and profiles/
  src/                  # CLI source (TypeScript)
  test/
  docs/specs/
  package.json          # bin: claude-setup
  README.md
  LICENSE               # MIT, covers the repo's own files only
```

### Pack

A pack is the unit of opt-in. `pack.json`:

```json
{
  "id": "safety-guard",
  "version": "1.0.0",
  "group": "safety",
  "title": "Safety guard hook",
  "description": "Blocks destructive commands and asks before risky ones.",
  "default": true,
  "requires": ["python3"],
  "files": [{ "from": "files/guard.py", "to": "hooks/guard.py", "mode": "755" }],
  "settings": {
    "hooks": {
      "PreToolUse": [
        {
          "matcher": "Bash|Edit|Write|MultiEdit|NotebookEdit|Read",
          "hooks": [
            { "type": "command", "command": "python3 -I ~/.claude/hooks/guard.py", "timeout": 10 }
          ]
        }
      ]
    }
  },
  "claudeMd": "claude-md.md",
  "plugins": [],
  "skills": []
}
```

Fields:

- `files`: paths relative to the pack folder (`from`) and to `~/.claude` (`to`).
- `settings`: a fragment merged into `~/.claude/settings.json`. Paths use `~`, never an absolute home path.
- `claudeMd`: a snippet placed in `~/.claude/CLAUDE.md` between `<!-- claude-setup:begin <pack-id> -->` and `<!-- claude-setup:end <pack-id> -->`.
- `plugins`: `{ "marketplace": "owner/repo", "name": "<marketplace-name>", "plugin": "<plugin>@<marketplace-name>" }`.
- `skills`: `{ "source": "owner/repo", "names": ["animate", "gestures"], "selectable": true }`. With `selectable`, the picker shows a sub-picker for individual skills.
- `requires`: executables checked on `PATH`. A pack with a missing requirement shows as disabled with the reason.
- `default`: pre-checked in the picker for a first install.

Packs with only `plugins` or `skills` hold no third-party files.

### Profile

`profiles/<name>.json` lists pack ids, skill sub-selections and scalar settings
(`model`, `effortLevel`, `modelSettings`, `theme`). With `--profile`, the picker starts
from that selection, and the profile's scalars are applied with the same override rules
as pack scalars.

### Local overlay

`local/` is gitignored. If it exists, the CLI loads `local/packs/*` and
`local/profiles/*` as if they were in the repo, marked "local" in the picker. The owner
keeps the `dev` skill, project sandbox domains and the project `quiet-tests` exception
there. `local/` can be a separate private git repository cloned in place.

### State file

`~/.claude/.claude-setup.json` records, per installed pack: version, mode (`copy` or
`link`), installed file paths with SHA-256 hashes, the settings entries the pack added,
selected skills, and the repo path for `link` mode. Install, update, status and
uninstall read it.

## CLI

All commands: `npx github:<owner>/claude-setup <command>`, or `pnpm claude-setup <command>`
from a clone.

### `install` (default command)

Options: `--profile <name>`, `--link`, `--yes`, `--packs a,b,c`, `--dry-run`.

1. Detect `~/.claude`, the `claude` CLI, `node`, `python3`, `jq` and the OS. Read the state file.
2. Load packs from `packs/` and `local/packs/`.
3. Picker: grouped multiselect (Safety, Settings, Rules, Plugins, Skills). Pre-checked:
   already installed packs, else the profile's packs, else `default: true` packs.
   Selectable skill packs open a sub-picker.
4. Build the plan: file copies or links, settings diff, `CLAUDE.md` block diff, plugin and skill commands.
5. Show the plan summary and both diffs. Ask for confirmation (skipped with `--yes`). `--dry-run` stops here.
6. Back up `settings.json` and `CLAUDE.md` to `~/.claude/backups/claude-setup-<timestamp>/`.
7. Apply in order: files, settings, `CLAUDE.md` blocks, plugins, upstream skills.
8. Write the state file. Print per pack: done, skipped or failed. Remind the user to restart Claude Code.

`--link` symlinks the repo's own pack files instead of copying them. The CLI refuses
`--link` when it runs from a path that is not a git clone (for example the `npx` cache).

### `update`

Options: `--yes`, `--check`.

1. Read the state file.
2. Get the latest repo:
   - copy mode: `npx github:` already runs the latest default branch.
   - link mode: `git pull --ff-only` in the recorded clone. A dirty tree or a diverged branch stops the update with a message.
3. Files, for each installed file:
   - unchanged locally and changed in the repo: overwrite.
   - changed locally (hash differs from the state file): show the diff, ask keep mine, take theirs or skip. With `--yes`, keep mine.
   - link mode: nothing to copy.
4. Settings and `CLAUDE.md` blocks: recompute from the current packs, show diffs, confirm, back up, apply. Entries that a pack no longer declares are removed only if the state file shows the pack added them.
5. Plugins: `claude plugin update <plugin>` for each installed plugin pack.
6. Upstream skills: update the selected skills through the skills CLI (exact subcommand confirmed during build; fallback: run `add` again for those skills).
7. Packs that are new in the repo and were never offered: list them and offer the picker, unchecked. Packs removed from the repo: warn and offer uninstall.
8. Print per pack: updated, kept local, skipped or failed.

`--check` prints what would change, writes nothing, and exits 1 when updates exist.

### `status`

Prints installed packs with version and mode, files that drifted from the recorded
hash, broken symlinks, and selected upstream skills or plugins that are missing.

### `uninstall <pack...>`

Removes the pack's files, the settings entries recorded for it in the state file, and
its `CLAUDE.md` block. Runs `claude plugin uninstall` for plugin packs and removes
upstream skills through the skills CLI. Same diff, confirm and backup steps as install.

## Settings merge rules

- Arrays of strings (`permissions.allow`, `permissions.deny`, `permissions.ask`,
  `sandbox.network.allowedDomains`, `sandbox.filesystem.allowWrite`, `sandbox.excludedCommands`):
  union, existing order first, new entries appended.
- `hooks.<event>`: matcher groups are appended. A hook whose `command` string already
  exists under that event is not added again. The state file records each added hook so
  uninstall removes exactly those.
- Objects (`sandbox`, `enabledPlugins`, `extraKnownMarketplaces`): merged key by key.
- Scalars (`model`, `effortLevel`, `theme`, `defaultMode`): set only when absent. A
  differing existing value is kept unless the user confirms the override in the diff step.
- Existing user `deny` entries are never removed.
- The merge runs in memory. The result is written once, atomically (temp file, then rename).
- An existing `settings.json` that does not parse stops the command before any write.

## `CLAUDE.md` blocks

- Each pack owns one block between begin and end markers.
- Install inserts a missing block at the end of the file. Update replaces the block body.
  Uninstall removes the block and its markers.
- Text outside markers is never changed.
- A block with a begin marker and no end marker stops the command with a message.

## Error handling

- A failed upstream fetch, plugin install or skill install marks that pack failed. Other
  packs continue. The command exits non-zero at the end.
- Failed packs are not recorded as installed in the state file.
- All external commands (`claude`, `npx skills`, `git`) go through one runner interface,
  with a timeout and captured output. On failure, the CLI prints the shortest decisive output line.

## Fixes made while porting

- `sandbox-miss.py` reports false positives: its patterns match text in ordinary command
  output (for example printing its own source produced a host "or"). Only inspect output of
  commands that failed, and require a sandbox-specific marker before reporting a host.
- `quiet-tests.sh` skips one project through a hard-coded path check. The skip list moves to a
  config value that the `local/` overlay sets.
- Hook commands in `settings.json` use `~/.claude/...` instead of absolute home paths.

## Testing

- Vitest. TDD for the pure core: settings merge, `CLAUDE.md` block edit, plan builder,
  drift detection, pack and profile validation (zod schemas).
- Integration tests run `install`, `update`, `status` and `uninstall` with `--yes`
  against a temporary `HOME`. The runner interface is faked. No network in tests.
- Idempotence test: install twice, the second run produces an empty plan.
- `guard_test.py` runs in CI.
- CI (GitHub Actions): typecheck, lint, tests on Linux and macOS; copy-mode tests on Windows.
- A hygiene check fails CI when tracked files contain `/home/`, `/Users/`, email
  addresses or token-like strings.

## Out of scope

- claude.ai synced skills and per-project memory.
- Project-level `.claude/` settings (a later version may add project packs).
- Publishing to the npm registry (`npx github:` is enough for now).
- Managing MCP server configuration.

## Licensing

The repo's own files are MIT. Third-party skills and plugins are only referenced; the
README credits each upstream repository and links its license.
