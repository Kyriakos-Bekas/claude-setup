import { isDeepStrictEqual } from "node:util";
import { listBlocks, reconcileClaudeMd } from "./claude-md.ts";
import { externalOps, type ExternalOp, type Present } from "./external.ts";
import type { FileOp } from "./files.ts";
import type { AddedEntry, Pack, Profile, Selection, Settings, State } from "./schema.ts";
import { reconcileSettings, type Fragment, type ScalarConflict } from "./settings-merge.ts";

export interface Plan {
  settingsBefore: Settings;
  settings: Settings;
  owned: Record<string, AddedEntry[]>;
  conflicts: ScalarConflict[];
  claudeMdBefore: string;
  claudeMd: string;
  external: ExternalOp[];
  desired: Pack[];
  removed: string[];
}

export function buildPlan(input: {
  packs: Pack[];
  selection: Selection;
  state: State;
  settings: Settings;
  claudeMd: string;
  overrides: ReadonlySet<string>;
  profile: Profile | undefined;
  mode: "install" | "update";
  present?: Present;
}): Plan {
  const byId = new Map(input.packs.map((p) => [p.id, p]));
  for (const id of input.selection.packs) if (!byId.has(id)) throw new Error(`Unknown pack: ${id}`);
  const want = new Set(input.selection.packs);
  const desired = input.packs.filter((p) => want.has(p.id));
  const removed = Object.keys(input.state.packs).filter((id) => !want.has(id));

  const fragments: Fragment[] = desired
    .filter((p) => p.settings)
    .map((p) => ({ owner: p.id, fragment: p.settings! }));
  if (input.profile?.settings)
    fragments.push({ owner: `profile:${input.profile.name}`, fragment: input.profile.settings });
  const rec = reconcileSettings({
    settings: input.settings,
    owned: input.state.owned,
    fragments,
    overrides: input.overrides,
  });

  const blocks = desired
    .filter((p) => p.claudeMdBody !== null)
    .map((p) => ({ id: p.id, body: p.claudeMdBody! }));
  const managed = listBlocks(input.claudeMd).filter(
    (id) => byId.has(id) || id in input.state.packs,
  );
  const claudeMd = reconcileClaudeMd(input.claudeMd, blocks, managed);

  const external = externalOps({
    desired,
    removedPacks: removed.map((id) => ({ id, pack: byId.get(id) })),
    selection: input.selection,
    state: input.state,
    mode: input.mode,
    ...(input.present ? { present: input.present } : {}),
  });

  return {
    settingsBefore: input.settings,
    settings: rec.settings,
    owned: rec.owned,
    conflicts: rec.conflicts,
    claudeMdBefore: input.claudeMd,
    claudeMd,
    external,
    desired,
    removed,
  };
}

export function isNoop(plan: Plan, fileOps: FileOp[]): boolean {
  return (
    fileOps.filter((o) => o.kind !== "keep-modified" && o.kind !== "keep-local").length === 0 &&
    isDeepStrictEqual(plan.settings, plan.settingsBefore) &&
    plan.claudeMd === plan.claudeMdBefore &&
    plan.external.length === 0
  );
}
