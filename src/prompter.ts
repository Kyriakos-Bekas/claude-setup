import type { ScalarConflict } from "./settings-merge.ts";

export interface PackChoice {
  id: string;
  title: string;
  description: string;
  group: string;
  origin: "repo" | "local";
  disabledReason?: string;
}

export interface Prompter {
  selectPacks(choices: PackChoice[], preselected: string[]): Promise<string[]>;
  selectSkills(packTitle: string, names: string[], preselected: string[]): Promise<string[]>;
  resolveConflict(c: ScalarConflict): Promise<boolean>;
  fileConflict(rel: string, diff: string): Promise<"mine" | "theirs" | "skip">;
  confirm(message: string): Promise<boolean>;
}

/** Non-interactive answers for --yes: defaults in, local edits and user values kept. */
export class AutoPrompter implements Prompter {
  async selectPacks(choices: PackChoice[], preselected: string[]) {
    const enabled = new Set(choices.filter((c) => !c.disabledReason).map((c) => c.id));
    return preselected.filter((id) => enabled.has(id));
  }
  async selectSkills(_t: string, _n: string[], preselected: string[]) {
    return preselected;
  }
  async resolveConflict() {
    return false;
  }
  async fileConflict() {
    return "mine" as const;
  }
  async confirm() {
    return true;
  }
}
