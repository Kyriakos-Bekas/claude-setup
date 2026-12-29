import * as p from "@clack/prompts";
import type { PackChoice, Prompter } from "../prompter.ts";
import type { ScalarConflict } from "../settings-merge.ts";

function orExit<T>(value: T | symbol): T {
  if (p.isCancel(value)) {
    p.cancel("Cancelled. Nothing was changed.");
    process.exit(130);
  }
  return value as T;
}

const GROUP_TITLES: Record<string, string> = {
  safety: "Safety",
  settings: "Settings",
  rules: "Rules (CLAUDE.md)",
  plugins: "Plugins",
  skills: "Skills",
};

export class ClackPrompter implements Prompter {
  async selectPacks(choices: PackChoice[], preselected: string[]) {
    const options: Record<string, { value: string; label: string; hint?: string }[]> = {};
    for (const c of choices) {
      if (c.disabledReason) continue;
      const group = GROUP_TITLES[c.group] ?? c.group;
      (options[group] ??= []).push({
        value: c.id,
        label: `${c.title}${c.origin === "local" ? " (local)" : ""}`,
        hint: c.description,
      });
    }
    for (const c of choices.filter((x) => x.disabledReason))
      p.log.warn(`${c.title}: unavailable, ${c.disabledReason}`);
    const enabled = new Set(choices.filter((c) => !c.disabledReason).map((c) => c.id));
    return orExit(
      await p.groupMultiselect({
        message: "Pick what to install (space toggles, enter confirms)",
        options,
        initialValues: preselected.filter((id) => enabled.has(id)),
        required: false,
      }),
    );
  }

  async selectSkills(packTitle: string, names: string[], preselected: string[]) {
    return orExit(
      await p.multiselect({
        message: `${packTitle}: which skills?`,
        options: names.map((n) => ({ value: n, label: n })),
        initialValues: preselected,
        required: false,
      }),
    );
  }

  async resolveConflict(c: ScalarConflict) {
    return orExit(
      await p.confirm({
        message: `${c.path.join(".")} is ${JSON.stringify(c.current)}. Change it to ${JSON.stringify(c.proposed)}?`,
        initialValue: false,
      }),
    );
  }

  async fileConflict(rel: string, diff: string) {
    p.note(diff, `~/.claude/${rel} differs from the pack`);
    return orExit(
      await p.select({
        message: `~/.claude/${rel}`,
        options: [
          { value: "mine" as const, label: "Keep mine" },
          { value: "theirs" as const, label: "Take the pack version" },
          { value: "skip" as const, label: "Skip for now" },
        ],
      }),
    );
  }

  async confirm(message: string) {
    return orExit(await p.confirm({ message, initialValue: true }));
  }
}
