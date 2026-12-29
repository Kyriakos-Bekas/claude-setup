import { describe, expect, it } from "vitest";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { canLink, install, status, uninstall, update } from "../src/commands.ts";
import { AutoPrompter } from "../src/prompter.ts";
import { readState } from "../src/state.ts";
import type { Ctx } from "../src/sync.ts";
import { FakeRunner } from "./fakes.ts";
import { makeTempDir, writeJson, writePack } from "./helpers.ts";

const flags = { link: false, yes: true, dryRun: false, check: false };

async function fixture() {
  const repo = await makeTempDir("repo");
  const home = await makeTempDir("home");
  const common = { version: "1", title: "T", description: "D" };
  await writePack(repo, {
    ...common,
    id: "core",
    group: "safety",
    default: true,
    settings: { permissions: { deny: ["Bash(dd *)"] } },
  });
  await writePack(
    repo,
    { ...common, id: "extra", group: "rules", claudeMd: "c.md" },
    { "c.md": "- extra\n" },
  );
  await writePack(repo, {
    ...common,
    id: "needs-py",
    group: "safety",
    default: true,
    requires: ["python3"],
  });
  await writePack(repo, {
    ...common,
    id: "motion",
    group: "skills",
    skills: [{ source: "emilkowalski/skills", names: ["animate", "gestures"], selectable: true }],
  });
  await writeJson(join(repo, "profiles", "me.json"), {
    name: "me",
    packs: ["core", "motion"],
    skills: { motion: ["animate"] },
    settings: { theme: "dark" },
  });
  const out: string[] = [];
  const runner = new FakeRunner();
  runner.missing.add("python3");
  const ctx: Ctx = {
    home,
    claudeDir: join(home, ".claude"),
    repoDir: repo,
    runner,
    prompter: new AutoPrompter(),
    print: (l) => out.push(l),
    now: () => new Date("2026-12-30T10:00:00.000Z"),
  };
  return { ctx, out, runner, repo };
}

describe("install", () => {
  it("installs default packs, skipping packs with missing requirements", async () => {
    const { ctx } = await fixture();
    expect(await install(ctx, flags)).toBe(0);
    expect(Object.keys((await readState(ctx.claudeDir)).packs)).toEqual(["core"]);
  });

  it("uses a profile's packs, skill subset and settings", async () => {
    const { ctx, runner } = await fixture();
    expect(await install(ctx, { ...flags, profile: "me" })).toBe(0);
    const state = await readState(ctx.claudeDir);
    expect(Object.keys(state.packs).sort()).toEqual(["core", "motion"]);
    expect(state.packs.motion!.skills).toEqual(["animate"]);
    expect(state.profile).toBe("me");
    expect(JSON.parse(await readFile(join(ctx.claudeDir, "settings.json"), "utf8")).theme).toBe(
      "dark",
    );
    expect(runner.calls.map((c) => c.join(" "))).toContain(
      "npx -y skills@^1 add emilkowalski/skills -g -a claude-code -s animate -y --no-telemetry",
    );
  });

  it("neither adds nor removes a skill that was there before", async () => {
    const { ctx, runner } = await fixture();
    await mkdir(join(ctx.claudeDir, "skills", "animate"), { recursive: true });
    await install(ctx, { ...flags, profile: "me" });
    expect((await readState(ctx.claudeDir)).packs.motion!.skills).toEqual([]);
    await uninstall(ctx, ["motion"], flags);
    expect(runner.calls.map((c) => c.join(" ")).filter((l) => l.includes("skills@"))).toEqual([]);
  });

  it("rejects an unknown profile and an unknown pack", async () => {
    const { ctx, out } = await fixture();
    expect(await install(ctx, { ...flags, profile: "nope" })).toBe(2);
    expect(await install(ctx, { ...flags, packs: ["nope"] })).toBe(2);
    expect(out.join("\n")).toContain("Unknown profile: nope");
    expect(out.join("\n")).toContain("Unknown pack: nope");
  });

  it("--packs on an existing install adds packs and keeps the others", async () => {
    const { ctx } = await fixture();
    await install(ctx, { ...flags, packs: ["core"] });
    expect(await install(ctx, { ...flags, packs: ["extra"] })).toBe(0);
    expect(Object.keys((await readState(ctx.claudeDir)).packs).sort()).toEqual(["core", "extra"]);
  });

  it("a rerun without --profile keeps the recorded profile's settings", async () => {
    const { ctx } = await fixture();
    await install(ctx, { ...flags, profile: "me" });
    expect(await install(ctx, flags)).toBe(0);
    const settings = JSON.parse(await readFile(join(ctx.claudeDir, "settings.json"), "utf8"));
    expect(settings.theme).toBe("dark");
    expect((await readState(ctx.claudeDir)).profile).toBe("me");
  });

  it("refuses --link outside a git clone and writes nothing", async () => {
    const { ctx, out } = await fixture();
    expect(await install(ctx, { ...flags, link: true })).toBe(3);
    expect(out.join("\n")).toContain("--link needs a git clone");
    await expect(readFile(join(ctx.claudeDir, "settings.json"))).rejects.toThrow();
  });
});

describe("canLink", () => {
  it("rejects the npx cache even with .git", async () => {
    const dir = join(await makeTempDir("x"), "_npx", "abc");
    await mkdir(join(dir, ".git"), { recursive: true });
    expect(await canLink(dir)).toContain("npx cache");
  });
});

describe("uninstall and status", () => {
  it("uninstalls a pack and reports status", async () => {
    const { ctx, out } = await fixture();
    await install(ctx, { ...flags, packs: ["core", "extra"] });
    expect(await uninstall(ctx, ["nope"], flags)).toBe(2);
    expect(await uninstall(ctx, ["extra"], flags)).toBe(0);
    expect(Object.keys((await readState(ctx.claudeDir)).packs)).toEqual(["core"]);
    out.length = 0;
    expect(await status(ctx)).toBe(0);
    expect(out.join("\n")).toContain("core 1 (copy)");
  });
});

describe("update", () => {
  it("applies a changed pack fragment and offers nothing new with --yes", async () => {
    const { ctx, repo } = await fixture();
    await install(ctx, { ...flags, packs: ["core"] });
    await writePack(repo, {
      version: "2",
      title: "T",
      description: "D",
      id: "core",
      group: "safety",
      settings: { permissions: { deny: ["Bash(mkfs*)"] } },
    });
    expect(await update(ctx, flags)).toBe(0);
    const settings = JSON.parse(await readFile(join(ctx.claudeDir, "settings.json"), "utf8"));
    expect(settings.permissions.deny).toEqual(["Bash(mkfs*)"]);
    expect((await readState(ctx.claudeDir)).packs.core!.version).toBe("2");
  });

  it("in link mode loads packs from the linked clone, not from where it runs", async () => {
    const { ctx, repo } = await fixture();
    await mkdir(join(repo, ".git"));
    await install(ctx, { ...flags, packs: ["core"], link: true });
    const elsewhere = await makeTempDir("npx");
    expect(await update({ ...ctx, repoDir: elsewhere }, flags)).toBe(0);
    expect((await readState(ctx.claudeDir)).packs.core!.repoPath).toBe(repo);
  });

  it("--check exits 1 when something would change and writes nothing", async () => {
    const { ctx, repo } = await fixture();
    await install(ctx, { ...flags, packs: ["core"] });
    await writeFile(
      join(repo, "packs", "core", "pack.json"),
      JSON.stringify({
        version: "2",
        title: "T",
        description: "D",
        id: "core",
        group: "safety",
        settings: { model: "x" },
      }),
    );
    expect(await update(ctx, { ...flags, check: true })).toBe(1);
    expect((await readState(ctx.claudeDir)).packs.core!.version).toBe("1");
  });
});
