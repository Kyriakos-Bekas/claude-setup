import { access } from "node:fs/promises";
import { join } from "node:path";
import { fileStatus } from "./files.ts";
import { loadPacks, loadProfiles } from "./packs.ts";
import type { PackChoice } from "./prompter.ts";
import { decisiveLine } from "./runner.ts";
import type { Pack, Profile, Selection } from "./schema.ts";
import { readState } from "./state.ts";
import { runSync, type Ctx } from "./sync.ts";

export interface CommandFlags {
  profile?: string;
  packs?: string[];
  link: boolean;
  yes: boolean;
  dryRun: boolean;
  check: boolean;
}

export async function canLink(repoDir: string): Promise<string | null> {
  if (repoDir.replace(/\\/g, "/").includes("/_npx/")) return "--link cannot run from the npx cache";
  try {
    await access(join(repoDir, ".git"));
    return null;
  } catch {
    return "--link needs a git clone of claude-setup";
  }
}

async function choices(ctx: Ctx, packs: Pack[]): Promise<PackChoice[]> {
  const out: PackChoice[] = [];
  for (const p of packs) {
    let disabledReason: string | undefined;
    for (const bin of p.requires)
      if (!(await ctx.runner.which(bin))) disabledReason = `needs ${bin}`;
    out.push({
      id: p.id,
      title: p.title,
      description: p.description,
      group: p.group,
      origin: p.origin,
      ...(disabledReason ? { disabledReason } : {}),
    });
  }
  return out;
}

async function pickSkills(
  ctx: Ctx,
  packs: Pack[],
  ids: string[],
  pre: (p: Pack) => string[] | undefined,
) {
  const skills: Record<string, string[]> = {};
  for (const p of packs) {
    if (!ids.includes(p.id) || !p.skills.some((s) => s.selectable)) continue;
    const names = p.skills.flatMap((s) => s.names);
    skills[p.id] = await ctx.prompter.selectSkills(p.title, names, pre(p) ?? names);
  }
  return skills;
}

export async function install(ctx: Ctx, flags: CommandFlags): Promise<number> {
  if (flags.link) {
    const reason = await canLink(ctx.repoDir);
    if (reason) {
      ctx.print(reason);
      return 3;
    }
  }
  const packs = await loadPacks(ctx.repoDir);
  const profiles = await loadProfiles(ctx.repoDir);
  const state = await readState(ctx.claudeDir);
  let profile: Profile | undefined;
  if (flags.profile) {
    profile = profiles.find((p) => p.name === flags.profile);
    if (!profile) {
      ctx.print(`Unknown profile: ${flags.profile}`);
      return 2;
    }
  } else if (state.profile) {
    // A rerun keeps the recorded profile, so its settings are not dropped.
    profile = profiles.find((p) => p.name === state.profile);
  }
  const all = await choices(ctx, packs);
  let ids: string[];
  if (flags.packs) {
    const unknown = flags.packs.filter((id) => !packs.some((p) => p.id === id));
    if (unknown.length) {
      ctx.print(`Unknown pack: ${unknown.join(", ")}`);
      return 2;
    }
    // --packs adds to what is installed; removing goes through uninstall or the picker.
    ids = [...new Set([...Object.keys(state.packs), ...flags.packs])];
  } else {
    const installed = Object.keys(state.packs);
    const pre = installed.length
      ? installed
      : profile
        ? profile.packs
        : packs.filter((p) => p.default).map((p) => p.id);
    ids = await ctx.prompter.selectPacks(all, pre);
  }
  const skills = await pickSkills(
    ctx,
    packs,
    ids,
    (p) => state.packs[p.id]?.skills ?? profile?.skills[p.id],
  );
  const selection: Selection = { packs: ids, skills };
  return runSync(ctx, packs, {
    selection,
    profile,
    mode: "install",
    link: flags.link,
    dryRun: flags.dryRun,
    check: false,
    offered: packs.map((p) => p.id),
  });
}

export async function update(runCtx: Ctx, flags: CommandFlags): Promise<number> {
  let ctx = runCtx;
  const state = await readState(ctx.claudeDir);
  const installed = Object.keys(state.packs);
  if (!installed.length) {
    ctx.print("Nothing installed. Run install first.");
    return 0;
  }
  const linked = Object.values(state.packs).find((p) => p.mode === "link" && p.repoPath);
  if (linked?.repoPath) {
    // Links point into the clone they were made from: update from that clone, wherever
    // this command runs from, so the links never move into an npx cache.
    const reason = await canLink(linked.repoPath);
    if (reason) {
      ctx.print(`${reason}: ${linked.repoPath}`);
      return 3;
    }
    ctx = { ...ctx, repoDir: linked.repoPath };
  }
  if (linked?.repoPath && !flags.check) {
    const dirty = await ctx.runner.run("git", ["-C", linked.repoPath, "status", "--porcelain"]);
    if (dirty.code !== 0 || dirty.stdout.trim()) {
      ctx.print(`Repo has uncommitted changes: ${linked.repoPath}`);
      return 3;
    }
    const pull = await ctx.runner.run("git", ["-C", linked.repoPath, "pull", "--ff-only"]);
    if (pull.code !== 0) {
      ctx.print(decisiveLine(pull));
      return 3;
    }
  }
  const packs = await loadPacks(ctx.repoDir);
  const gone = installed.filter((id) => !packs.some((p) => p.id === id));
  if (gone.length) {
    for (const id of gone)
      ctx.print(`Pack ${id} no longer exists in the repo. Run: claude-setup uninstall ${id}`);
    return 3;
  }
  let ids = installed;
  const fresh = packs.filter((p) => !state.offered.includes(p.id) && !installed.includes(p.id));
  if (fresh.length && !flags.yes && !flags.check) {
    ctx.print(`New packs: ${fresh.map((p) => p.id).join(", ")}`);
    ids = [...ids, ...(await ctx.prompter.selectPacks(await choices(ctx, fresh), []))];
  }
  const skills: Record<string, string[]> = {};
  for (const id of installed) skills[id] = state.packs[id]!.skills;
  Object.assign(
    skills,
    await pickSkills(
      ctx,
      packs,
      ids.filter((id) => !installed.includes(id)),
      () => undefined,
    ),
  );
  const profile = (await loadProfiles(ctx.repoDir)).find((p) => p.name === state.profile);
  return runSync(ctx, packs, {
    selection: {
      packs: ids,
      skills: Object.fromEntries(Object.entries(skills).filter(([, v]) => v.length)),
    },
    profile,
    mode: "update",
    link: Boolean(linked),
    dryRun: flags.dryRun,
    check: flags.check,
    offered: flags.check ? [] : packs.map((p) => p.id),
  });
}

export async function uninstall(ctx: Ctx, ids: string[], flags: CommandFlags): Promise<number> {
  const state = await readState(ctx.claudeDir);
  const missing = ids.filter((id) => !state.packs[id]);
  if (!ids.length || missing.length) {
    ctx.print(`Not installed: ${missing.join(", ") || "(no pack given)"}`);
    return 2;
  }
  const packs = await loadPacks(ctx.repoDir);
  const keep = Object.keys(state.packs).filter((id) => !ids.includes(id));
  const skills: Record<string, string[]> = {};
  for (const id of keep) if (state.packs[id]!.skills.length) skills[id] = state.packs[id]!.skills;
  const profile = (await loadProfiles(ctx.repoDir)).find((p) => p.name === state.profile);
  return runSync(ctx, packs, {
    selection: { packs: keep, skills },
    profile,
    mode: "install",
    link: Object.values(state.packs).some((p) => p.mode === "link"),
    dryRun: flags.dryRun,
    check: false,
    offered: [],
  });
}

export async function status(ctx: Ctx): Promise<number> {
  const state = await readState(ctx.claudeDir);
  if (!Object.keys(state.packs).length) {
    ctx.print("Nothing installed.");
    return 0;
  }
  const packs = new Map((await loadPacks(ctx.repoDir)).map((p) => [p.id, p]));
  if (state.profile) ctx.print(`Profile: ${state.profile}`);
  for (const [id, rec] of Object.entries(state.packs)) {
    const pack = packs.get(id);
    ctx.print(`${id} ${rec.version} (${rec.mode})`);
    if (!pack) ctx.print("  not in the repo any more");
    else if (pack.version !== rec.version) ctx.print(`  repo has ${pack.version}`);
    for (const f of rec.files) {
      const src = pack?.files.find((x) => x.to === f.path);
      const st = await fileStatus(
        join(ctx.claudeDir, f.path),
        f.sha256,
        src && pack ? join(pack.dir, src.from) : null,
      );
      if (st !== "clean" && st !== "linked") ctx.print(`  ${f.path}: ${st}`);
    }
    if (rec.skills.length) ctx.print(`  skills: ${rec.skills.join(", ")}`);
    if (rec.plugins.length) ctx.print(`  plugins: ${rec.plugins.join(", ")}`);
  }
  return 0;
}
