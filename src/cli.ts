import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { install, status, uninstall, update, type CommandFlags } from "./commands.ts";
import { AutoPrompter } from "./prompter.ts";
import { nodeRunner } from "./runner.ts";
import type { Ctx } from "./sync.ts";
import { ClackPrompter } from "./ui/clack.ts";

export interface CliIo {
  print: (line: string) => void;
}

export const USAGE = `Usage: claude-setup <command> [options]

Commands:
  install      Pick packs and install them (default)
  update       Update installed packs
  status       Show installed packs and drift
  uninstall    Remove packs: claude-setup uninstall <pack...>

Options:
  --profile <name>   Start from a profile (install)
  --packs a,b        Select packs without the picker
  --link             Symlink repo files instead of copying (local clone only)
  --yes              No prompts: accept defaults, keep local edits
  --dry-run          Show the plan, write nothing
  --check            (update) Show what would change, exit 1 if anything would
  --help             Show this help`;

const COMMANDS = ["install", "update", "status", "uninstall"];

export async function main(
  argv: string[],
  io: Partial<CliIo & Ctx & { interactive: boolean }> = {},
): Promise<number> {
  const print = io.print ?? ((line: string) => console.log(line));
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        profile: { type: "string" },
        packs: { type: "string" },
        link: { type: "boolean", default: false },
        yes: { type: "boolean", short: "y", default: false },
        "dry-run": { type: "boolean", default: false },
        check: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    print((err as Error).message);
    print(USAGE);
    return 2;
  }
  const [command = "install", ...rest] = parsed.positionals;
  if (parsed.values.help || command === "help") {
    print(USAGE);
    return 0;
  }
  if (!COMMANDS.includes(command)) {
    print(`Unknown command: ${command}`);
    print(USAGE);
    return 2;
  }
  const auto = parsed.values.yes || (command === "update" && parsed.values.check);
  const interactive = io.interactive ?? Boolean(process.stdin.isTTY);
  if (!auto && command !== "status" && !io.prompter && !interactive) {
    print("No terminal for prompts. Run again with --yes to accept the defaults.");
    return 2;
  }
  const home = io.home ?? homedir();
  const ctx: Ctx = {
    home,
    claudeDir: io.claudeDir ?? join(home, ".claude"),
    repoDir: io.repoDir ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, ""),
    runner: io.runner ?? nodeRunner,
    prompter: io.prompter ?? (auto ? new AutoPrompter() : new ClackPrompter()),
    print,
    now: io.now ?? (() => new Date()),
  };
  const flags: CommandFlags = {
    ...(parsed.values.profile ? { profile: parsed.values.profile } : {}),
    ...(parsed.values.packs
      ? {
          packs: parsed.values.packs
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        }
      : {}),
    link: parsed.values.link,
    yes: parsed.values.yes,
    dryRun: parsed.values["dry-run"],
    check: parsed.values.check,
  };
  try {
    if (command === "install") return await install(ctx, flags);
    if (command === "update") return await update(ctx, flags);
    if (command === "status") return await status(ctx);
    return await uninstall(ctx, rest, flags);
  } catch (err) {
    print(`Error: ${(err as Error).message}`);
    return 1;
  }
}
