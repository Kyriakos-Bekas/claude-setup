import { join } from "node:path";
import { formatJson, readTextOrEmpty, writeFileAtomic } from "./fsutil.ts";
import { emptyState, StateSchema, type State } from "./schema.ts";

export const statePath = (claudeDir: string): string => join(claudeDir, ".claude-setup.json");

export async function readState(claudeDir: string): Promise<State> {
  const text = await readTextOrEmpty(statePath(claudeDir));
  if (!text.trim()) return emptyState();
  return StateSchema.parse(JSON.parse(text));
}

export async function writeState(claudeDir: string, state: State): Promise<void> {
  await writeFileAtomic(statePath(claudeDir), formatJson(state));
}
