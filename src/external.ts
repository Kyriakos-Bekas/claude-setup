import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { decisiveLine, type Runner } from "./runner.ts";
import type { Pack, Selection, State } from "./schema.ts";

export interface ExternalOp {
  packId: string;
  label: string;
  argv: string[];
  okIfOutput?: RegExp;
}

export const SKILLS_CLI = "skills@^1";

export function selectedSkills(pack: Pack, selection: Selection): string[] {
  const all = pack.skills.flatMap((s) => s.names);
  const chosen = selection.skills[pack.id];
  return chosen ? all.filter((n) => chosen.includes(n)) : all;
}

const skillsCmd = (...args: string[]) => ["npx", "-y", SKILLS_CLI, ...args];

/** Plugins and skills already on the machine, which claude-setup must not claim. */
export interface Present {
  plugins: ReadonlySet<string>;
  skills: ReadonlySet<string>;
}

export const NOTHING_PRESENT: Present = { plugins: new Set(), skills: new Set() };

export async function readPresent(claudeDir: string): Promise<Present> {
  let plugins: string[] = [];
  try {
    const data = JSON.parse(
      await readFile(join(claudeDir, "plugins", "installed_plugins.json"), "utf8"),
    );
    if (data && typeof data.plugins === "object" && data.plugins)
      plugins = Object.keys(data.plugins);
  } catch {
    // Missing or unreadable: treat as no plugins.
  }
  let skills: string[] = [];
  try {
    skills = await readdir(join(claudeDir, "skills"));
  } catch {
    // No skills folder.
  }
  return { plugins: new Set(plugins), skills: new Set(skills) };
}

export function externalOps(input: {
  desired: Pack[];
  removedPacks: { id: string; pack: Pack | undefined }[];
  selection: Selection;
  state: State;
  mode: "install" | "update";
  present?: Present;
}): ExternalOp[] {
  const present = input.present ?? NOTHING_PRESENT;
  const ops: ExternalOp[] = [];
  const push = (packId: string, label: string, argv: string[], okIfOutput?: RegExp) =>
    ops.push({ packId, label, argv, ...(okIfOutput ? { okIfOutput } : {}) });

  for (const pack of input.desired) {
    const installed = input.state.packs[pack.id];
    for (const p of pack.plugins) {
      const ours = installed?.plugins.includes(p.plugin) ?? false;
      if (!ours && present.plugins.has(p.plugin)) continue;
      if (!installed) {
        push(
          pack.id,
          `add marketplace ${p.marketplace}`,
          ["claude", "plugin", "marketplace", "add", p.marketplace],
          /already/i,
        );
        push(
          pack.id,
          `install plugin ${p.plugin}`,
          ["claude", "plugin", "install", p.plugin, "--scope", "user"],
          /already/i,
        );
      } else if (input.mode === "update") {
        push(pack.id, `update marketplace ${p.name}`, [
          "claude",
          "plugin",
          "marketplace",
          "update",
          p.name,
        ]);
        push(pack.id, `update plugin ${p.plugin}`, ["claude", "plugin", "update", p.plugin]);
      }
    }
    const want = selectedSkills(pack, input.selection);
    const have = installed?.skills ?? [];
    for (const ref of pack.skills) {
      const add = ref.names.filter(
        (n) => want.includes(n) && !have.includes(n) && !present.skills.has(n),
      );
      if (add.length)
        push(
          pack.id,
          `add skills ${add.join(", ")}`,
          skillsCmd(
            "add",
            ref.source,
            "-g",
            "-a",
            "claude-code",
            "-s",
            ...add,
            "-y",
            "--no-telemetry",
          ),
        );
    }
    if (input.mode === "update") {
      const keep = have.filter((n) => want.includes(n));
      if (keep.length)
        push(pack.id, `update skills ${keep.join(", ")}`, skillsCmd("update", ...keep, "-g", "-y"));
    }
    const drop = have.filter((n) => !want.includes(n));
    if (drop.length)
      push(pack.id, `remove skills ${drop.join(", ")}`, skillsCmd("remove", ...drop, "-g", "-y"));
    if (pack.commands) {
      if (!installed)
        push(pack.id, `run ${pack.commands.install.join(" ")}`, pack.commands.install);
      else if (input.mode === "update" && pack.commands.update)
        push(pack.id, `run ${pack.commands.update.join(" ")}`, pack.commands.update);
    }
  }

  for (const { id, pack } of input.removedPacks) {
    const rec = input.state.packs[id];
    for (const plugin of rec?.plugins ?? []) {
      push(id, `uninstall plugin ${plugin}`, [
        "claude",
        "plugin",
        "uninstall",
        plugin,
        "--scope",
        "user",
        "-y",
      ]);
    }
    if (rec?.skills.length)
      push(
        id,
        `remove skills ${rec.skills.join(", ")}`,
        skillsCmd("remove", ...rec.skills, "-g", "-y"),
      );
    if (pack?.commands?.uninstall)
      push(id, `run ${pack.commands.uninstall.join(" ")}`, pack.commands.uninstall);
  }
  return ops;
}

export async function runExternal(
  runner: Runner,
  op: ExternalOp,
): Promise<{ ok: boolean; message: string }> {
  const [cmd, ...args] = op.argv;
  const r = await runner.run(cmd!, args);
  if (r.code === 0) return { ok: true, message: op.label };
  if (op.okIfOutput && op.okIfOutput.test(r.stdout + r.stderr))
    return { ok: true, message: `${op.label} (already done)` };
  return { ok: false, message: decisiveLine(r) };
}
