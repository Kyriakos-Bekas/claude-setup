import { createPatch } from "diff";
import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { listBlocks, looseDuplicates } from "./claude-md.ts";
import { readPresent, runExternal, selectedSkills } from "./external.ts";
import { applyFileOp, planFileOps, type FileOp } from "./files.ts";
import {
  formatJson,
  readSettings,
  readTextOrEmpty,
  sha256File,
  writeFileAtomic,
} from "./fsutil.ts";
import { buildPlan, isNoop, type Plan } from "./plan.ts";
import type { Prompter } from "./prompter.ts";
import type { Runner } from "./runner.ts";
import type { InstalledPack, Pack, Profile, Selection, State } from "./schema.ts";
import { pathKey } from "./settings-merge.ts";
import { readState, writeState } from "./state.ts";

export interface Ctx {
  home: string;
  claudeDir: string;
  repoDir: string;
  runner: Runner;
  prompter: Prompter;
  print: (line: string) => void;
  now: () => Date;
}

export interface SyncOptions {
  selection: Selection;
  profile: Profile | undefined;
  mode: "install" | "update";
  link: boolean;
  dryRun: boolean;
  check: boolean;
  offered: string[];
}

async function readInputs(ctx: Ctx) {
  const settings = await readSettings(join(ctx.claudeDir, "settings.json"));
  const claudeMd = await readTextOrEmpty(join(ctx.claudeDir, "CLAUDE.md"));
  listBlocks(claudeMd); // throws BlockError on a broken marker
  return { settings, claudeMd };
}

async function resolveFiles(
  ops: FileOp[],
  decide: (op: Extract<FileOp, { kind: "conflict" }>) => Promise<boolean>,
) {
  const out: FileOp[] = [];
  for (const op of ops) {
    if (op.kind !== "conflict") out.push(op);
    else if (await decide(op)) out.push({ ...op, kind: "write" });
    else out.push({ kind: "keep-local", packId: op.packId, dest: op.dest, rel: op.rel });
  }
  return out;
}

function printPlan(ctx: Ctx, plan: Plan, fileOps: FileOp[], state: State, onlyUpdates: boolean) {
  for (const p of plan.desired) {
    const old = state.packs[p.id];
    if (!old) ctx.print(`+ ${p.id}`);
    else if (old.version !== p.version) ctx.print(`~ ${p.id} ${old.version} -> ${p.version}`);
  }
  for (const id of plan.removed) ctx.print(`- ${id}`);
  if (onlyUpdates) ctx.print("No local changes. Upstream updates:");
  for (const op of fileOps) {
    if (op.kind === "write") ctx.print(`  ${op.link ? "link" : "copy"} ~/.claude/${op.rel}`);
    if (op.kind === "delete") ctx.print(`  delete ~/.claude/${op.rel}`);
    if (op.kind === "keep-modified")
      ctx.print(`  keep ~/.claude/${op.rel} (edited locally, not deleted)`);
    if (op.kind === "keep-local")
      ctx.print(`  keep ~/.claude/${op.rel} (edited locally, pack version not installed)`);
  }
  if (!isDeepStrictEqual(plan.settings, plan.settingsBefore)) {
    ctx.print(
      createPatch("settings.json", formatJson(plan.settingsBefore), formatJson(plan.settings)),
    );
  }
  if (plan.claudeMd !== plan.claudeMdBefore)
    ctx.print(createPatch("CLAUDE.md", plan.claudeMdBefore, plan.claudeMd));
  for (const p of plan.desired) {
    if (p.claudeMdBody === null) continue;
    const dup = looseDuplicates(plan.claudeMdBefore, p.claudeMdBody);
    if (dup.length)
      ctx.print(
        `  note: CLAUDE.md already has ${dup.length} line(s) of ${p.id} outside its block; remove the loose copies to avoid duplicates`,
      );
  }
  for (const op of plan.external) ctx.print(`  run: ${op.argv.join(" ")}`);
}

export async function runSync(ctx: Ctx, packs: Pack[], opts: SyncOptions): Promise<number> {
  let inputs: { settings: Record<string, unknown>; claudeMd: string };
  let state: State;
  try {
    inputs = await readInputs(ctx);
    state = await readState(ctx.claudeDir);
  } catch (err) {
    ctx.print((err as Error).message);
    return 3;
  }

  const present = await readPresent(ctx.claudeDir);
  const base = { packs, state, profile: opts.profile, mode: opts.mode, present };
  let plan = buildPlan({ ...base, selection: opts.selection, ...inputs, overrides: new Set() });
  const overrides = new Set<string>();
  for (const c of plan.conflicts)
    if (await ctx.prompter.resolveConflict(c)) overrides.add(pathKey(c.path));
  if (overrides.size)
    plan = buildPlan({ ...base, selection: opts.selection, ...inputs, overrides });

  const theirs = new Set<string>();
  const planFiles = (p: Plan) =>
    planFileOps({
      claudeDir: ctx.claudeDir,
      desired: p.desired,
      removed: p.removed,
      state,
      link: opts.link,
    });
  let fileOps = await resolveFiles(await planFiles(plan), async (op) => {
    const answer = await ctx.prompter.fileConflict(op.rel, op.diff);
    if (answer === "theirs") theirs.add(op.rel);
    return answer === "theirs";
  });

  const stateSame =
    plan.removed.length === 0 &&
    plan.desired.every((p) => state.packs[p.id]?.version === p.version);
  if (stateSame && isNoop(plan, fileOps)) {
    ctx.print("Nothing to change.");
    return 0;
  }
  const onlyUpdates = stateSame && isNoop({ ...plan, external: [] }, fileOps);
  printPlan(ctx, plan, fileOps, state, onlyUpdates);
  if (opts.check) return onlyUpdates ? 0 : 1;
  if (opts.dryRun) return 0;
  if (!(await ctx.prompter.confirm("Apply these changes?"))) return 0;

  // 1. External commands first: they may write settings.json themselves.
  const failed = new Map<string, string>();
  const stuck = new Set<string>();
  const errors: string[] = [];
  for (const op of plan.external) {
    if (failed.has(op.packId)) continue;
    const r = await runExternal(ctx.runner, op);
    if (r.ok) continue;
    errors.push(`${op.packId}: ${r.message}`);
    if (!state.packs[op.packId] && !plan.removed.includes(op.packId))
      failed.set(op.packId, r.message);
    // A pack whose uninstall step failed stays installed, so a rerun can retry it.
    if (plan.removed.includes(op.packId)) stuck.add(op.packId);
  }

  // 2. Rebuild on fresh files, without packs that failed to install.
  try {
    inputs = await readInputs(ctx);
  } catch (err) {
    ctx.print((err as Error).message);
    return 3;
  }
  const keptBack = [...stuck].filter((id) => packs.some((p) => p.id === id));
  const selection: Selection = {
    packs: [...opts.selection.packs.filter((id) => !failed.has(id)), ...keptBack],
    skills: {
      ...opts.selection.skills,
      ...Object.fromEntries(keptBack.map((id) => [id, state.packs[id]?.skills ?? []])),
    },
  };
  plan = buildPlan({ ...base, selection, ...inputs, overrides });
  fileOps = await resolveFiles(await planFiles(plan), async (op) => theirs.has(op.rel));

  // 3. Backup, files, settings, CLAUDE.md.
  const settingsChanged = !isDeepStrictEqual(plan.settings, plan.settingsBefore);
  const mdChanged = plan.claudeMd !== plan.claudeMdBefore;
  if (settingsChanged || mdChanged) {
    const stamp = ctx.now().toISOString().replace(/[:.]/g, "-");
    const dir = join(ctx.claudeDir, "backups", `claude-setup-${stamp}`);
    await mkdir(dir, { recursive: true });
    for (const name of ["settings.json", "CLAUDE.md"]) {
      if ((await sha256File(join(ctx.claudeDir, name))) !== null)
        await copyFile(join(ctx.claudeDir, name), join(dir, name));
    }
  }
  for (const op of fileOps) await applyFileOp(op);
  if (settingsChanged)
    await writeFileAtomic(join(ctx.claudeDir, "settings.json"), formatJson(plan.settings));
  if (mdChanged) await writeFileAtomic(join(ctx.claudeDir, "CLAUDE.md"), plan.claudeMd);

  // 4. State.
  const next: State = {
    version: 1,
    offered: [...new Set([...state.offered, ...opts.offered])],
    packs: {},
    owned: plan.owned,
    ...(opts.profile
      ? { profile: opts.profile.name }
      : state.profile
        ? { profile: state.profile }
        : {}),
  };
  for (const pack of plan.desired) {
    const old = state.packs[pack.id];
    const files: InstalledPack["files"] = [];
    for (const f of pack.files) {
      const written = fileOps.some(
        (o) => o.kind === "write" && o.packId === pack.id && o.rel === f.to,
      );
      const current = await sha256File(join(ctx.claudeDir, f.to));
      const same = current !== null && current === (await sha256File(join(pack.dir, f.from)));
      // A file the user kept is not the pack's: record the old sha, or none, so a later
      // run treats it as a conflict and uninstall keeps it.
      const kept = old?.files.find((x) => x.path === f.to)?.sha256 ?? "";
      files.push({ path: f.to, sha256: written || same ? (current ?? "") : kept });
    }
    next.packs[pack.id] = {
      version: pack.version,
      mode: opts.link ? "link" : "copy",
      ...(opts.link ? { repoPath: ctx.repoDir } : {}),
      files,
      // Only what claude-setup added: a plugin or skill that was there before stays the user's.
      skills: selectedSkills(pack, selection).filter(
        (n) => old?.skills.includes(n) || !present.skills.has(n),
      ),
      plugins: pack.plugins
        .map((p) => p.plugin)
        .filter((p) => old?.plugins.includes(p) || !present.plugins.has(p)),
    };
  }
  await writeState(ctx.claudeDir, next);

  // 5. Report.
  for (const p of plan.desired)
    ctx.print(
      `${p.id}: ${stuck.has(p.id) ? "kept, uninstall step failed" : state.packs[p.id] ? "updated" : "installed"}`,
    );
  for (const id of plan.removed) ctx.print(`${id}: removed`);
  for (const [id, msg] of failed) ctx.print(`${id}: failed: ${msg}`);
  for (const e of errors)
    if (![...failed.keys()].some((id) => e.startsWith(`${id}:`))) ctx.print(`warning: ${e}`);
  ctx.print("Restart Claude Code to load the changes.");
  return errors.length ? 1 : 0;
}
