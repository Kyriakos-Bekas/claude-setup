import { describe, expect, it } from "vitest";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runSync, type Ctx } from "../src/sync.ts";
import { AutoPrompter } from "../src/prompter.ts";
import { loadPacks } from "../src/packs.ts";
import { readState } from "../src/state.ts";
import { FakeRunner } from "./fakes.ts";
import { makeTempDir, writePack } from "./helpers.ts";

async function fixture() {
  const repo = await makeTempDir("repo");
  const home = await makeTempDir("home");
  await writePack(
    repo,
    {
      id: "guard",
      version: "1",
      group: "safety",
      title: "Guard",
      description: "D",
      files: [{ from: "files/guard.py", to: "hooks/guard.py", mode: "755" }],
      settings: {
        permissions: { deny: ["Bash(sudo *)"] },
        hooks: {
          PreToolUse: [
            {
              matcher: "Bash",
              hooks: [{ type: "command", command: "python3 -I ~/.claude/hooks/guard.py" }],
            },
          ],
        },
      },
      claudeMd: "claude-md.md",
    },
    { "files/guard.py": "print('guard')\n", "claude-md.md": "- Do not work around the guard.\n" },
  );
  await writePack(repo, {
    id: "plugin-sp",
    version: "1",
    group: "plugins",
    title: "SP",
    description: "D",
    plugins: [{ marketplace: "obra/sp", name: "sp", plugin: "sp@sp" }],
  });
  const out: string[] = [];
  const runner = new FakeRunner();
  const ctx: Ctx = {
    home,
    claudeDir: join(home, ".claude"),
    repoDir: repo,
    runner,
    prompter: new AutoPrompter(),
    print: (l) => out.push(l),
    now: () => new Date("2026-12-30T10:00:00.000Z"),
  };
  return { ctx, out, runner, packs: await loadPacks(repo) };
}

const opts = (packs: string[]) => ({
  selection: { packs, skills: {} },
  profile: undefined,
  mode: "install" as const,
  link: false,
  dryRun: false,
  check: false,
  offered: packs,
});

describe("runSync", () => {
  it("installs files, settings, CLAUDE.md, plugins and records state", async () => {
    const { ctx, runner, packs } = await fixture();
    await mkdir(ctx.claudeDir, { recursive: true });
    await writeFile(join(ctx.claudeDir, "CLAUDE.md"), "# Mine\n");
    expect(await runSync(ctx, packs, opts(["guard", "plugin-sp"]))).toBe(0);

    expect(await readFile(join(ctx.claudeDir, "hooks", "guard.py"), "utf8")).toBe(
      "print('guard')\n",
    );
    const settings = JSON.parse(await readFile(join(ctx.claudeDir, "settings.json"), "utf8"));
    expect(settings.permissions.deny).toEqual(["Bash(sudo *)"]);
    const md = await readFile(join(ctx.claudeDir, "CLAUDE.md"), "utf8");
    expect(md.startsWith("# Mine\n\n<!-- claude-setup:begin guard -->")).toBe(true);
    expect(runner.calls.map((c) => c.join(" "))).toEqual([
      "claude plugin marketplace add obra/sp",
      "claude plugin install sp@sp --scope user",
    ]);
    const state = await readState(ctx.claudeDir);
    expect(Object.keys(state.packs).sort()).toEqual(["guard", "plugin-sp"]);
    expect(state.packs["plugin-sp"]!.plugins).toEqual(["sp@sp"]);
    expect(await readdir(join(ctx.claudeDir, "backups"))).toEqual([
      "claude-setup-2026-12-30T10-00-00-000Z",
    ]);
  });

  it("is idempotent: the second run changes nothing", async () => {
    const { ctx, out, runner, packs } = await fixture();
    await runSync(ctx, packs, opts(["guard", "plugin-sp"]));
    runner.calls = [];
    out.length = 0;
    expect(await runSync(ctx, packs, opts(["guard", "plugin-sp"]))).toBe(0);
    expect(out).toContain("Nothing to change.");
    expect(runner.calls).toEqual([]);
  });

  it("leaves a new pack out entirely when its external step fails", async () => {
    const { ctx, runner, packs } = await fixture();
    runner.results.set("claude plugin install", { code: 1, stdout: "", stderr: "boom\n" });
    expect(await runSync(ctx, packs, opts(["guard", "plugin-sp"]))).toBe(1);
    const state = await readState(ctx.claudeDir);
    expect(Object.keys(state.packs)).toEqual(["guard"]);
  });

  it("neither installs nor uninstalls a plugin that was there before", async () => {
    const { ctx, runner, packs } = await fixture();
    await mkdir(join(ctx.claudeDir, "plugins"), { recursive: true });
    await writeFile(
      join(ctx.claudeDir, "plugins", "installed_plugins.json"),
      JSON.stringify({ version: 2, plugins: { "sp@sp": [] } }),
    );
    await runSync(ctx, packs, opts(["plugin-sp"]));
    expect((await readState(ctx.claudeDir)).packs["plugin-sp"]!.plugins).toEqual([]);
    await runSync(ctx, packs, opts([]));
    expect(runner.calls.map((c) => c.join(" ")).filter((l) => l.includes("plugin"))).toEqual([]);
  });

  it("keeps a pack installed when its uninstall step fails", async () => {
    const { ctx, runner, packs } = await fixture();
    await runSync(ctx, packs, opts(["plugin-sp"]));
    runner.results.set("claude plugin uninstall", { code: 1, stdout: "", stderr: "boom\n" });
    expect(await runSync(ctx, packs, opts([]))).toBe(1);
    expect(Object.keys((await readState(ctx.claudeDir)).packs)).toEqual(["plugin-sp"]);
  });

  it("removes a deselected pack: files, settings entries, CLAUDE.md block", async () => {
    const { ctx, packs } = await fixture();
    await runSync(ctx, packs, opts(["guard"]));
    expect(await runSync(ctx, packs, opts([]))).toBe(0);
    const settings = JSON.parse(await readFile(join(ctx.claudeDir, "settings.json"), "utf8"));
    expect(settings).toEqual({});
    expect(await readFile(join(ctx.claudeDir, "CLAUDE.md"), "utf8")).toBe("");
    await expect(readFile(join(ctx.claudeDir, "hooks", "guard.py"))).rejects.toThrow();
  });

  it("stops before writing when settings.json is invalid", async () => {
    const { ctx, out, packs } = await fixture();
    await mkdir(ctx.claudeDir, { recursive: true });
    await writeFile(join(ctx.claudeDir, "settings.json"), "{ broken");
    expect(await runSync(ctx, packs, opts(["guard"]))).toBe(3);
    expect(out.join("\n")).toContain("not valid JSON");
    expect(await readFile(join(ctx.claudeDir, "settings.json"), "utf8")).toBe("{ broken");
    await expect(readFile(join(ctx.claudeDir, "hooks", "guard.py"))).rejects.toThrow();
  });

  it("stops before writing when CLAUDE.md has a broken block", async () => {
    const { ctx, packs } = await fixture();
    await mkdir(ctx.claudeDir, { recursive: true });
    await writeFile(join(ctx.claudeDir, "CLAUDE.md"), "<!-- claude-setup:begin guard -->\n- x\n");
    expect(await runSync(ctx, packs, opts(["guard"]))).toBe(3);
    await expect(readFile(join(ctx.claudeDir, "settings.json"))).rejects.toThrow();
  });

  it("keeps a locally edited file with AutoPrompter and still records the pack", async () => {
    const { ctx, packs } = await fixture();
    await mkdir(join(ctx.claudeDir, "hooks"), { recursive: true });
    await writeFile(join(ctx.claudeDir, "hooks", "guard.py"), "mine\n");
    expect(await runSync(ctx, packs, opts(["guard"]))).toBe(0);
    expect(await readFile(join(ctx.claudeDir, "hooks", "guard.py"), "utf8")).toBe("mine\n");
    expect((await readState(ctx.claudeDir)).packs.guard).toBeDefined();
  });

  it("never overwrites or deletes a file the user kept on first install", async () => {
    const { ctx, packs } = await fixture();
    await mkdir(join(ctx.claudeDir, "hooks"), { recursive: true });
    await writeFile(join(ctx.claudeDir, "hooks", "guard.py"), "mine\n");
    await runSync(ctx, packs, opts(["guard"]));
    await writeFile(join(packs[0]!.dir, "files", "guard.py"), "print('guard v2')\n");
    expect(await runSync(ctx, packs, { ...opts(["guard"]), mode: "update" })).toBe(0);
    expect(await readFile(join(ctx.claudeDir, "hooks", "guard.py"), "utf8")).toBe("mine\n");
    expect(await runSync(ctx, packs, opts([]))).toBe(0);
    expect(await readFile(join(ctx.claudeDir, "hooks", "guard.py"), "utf8")).toBe("mine\n");
  });

  it("lists a kept local file in the plan", async () => {
    const { ctx, out, packs } = await fixture();
    await mkdir(join(ctx.claudeDir, "hooks"), { recursive: true });
    await writeFile(join(ctx.claudeDir, "hooks", "guard.py"), "mine\n");
    await runSync(ctx, packs, { ...opts(["guard"]), dryRun: true });
    expect(out.join("\n")).toContain("keep ~/.claude/hooks/guard.py (edited locally");
  });

  it("warns when CLAUDE.md already has a block's lines outside the block", async () => {
    const { ctx, out, packs } = await fixture();
    await mkdir(ctx.claudeDir, { recursive: true });
    await writeFile(join(ctx.claudeDir, "CLAUDE.md"), "# Mine\n- Do not work around the guard.\n");
    await runSync(ctx, packs, { ...opts(["guard"]), dryRun: true });
    expect(out.join("\n")).toContain("CLAUDE.md already has 1 line(s) of guard");
  });

  it("lists no unchanged packs when only upstream updates are pending", async () => {
    const { ctx, out, packs } = await fixture();
    await runSync(ctx, packs, opts(["guard", "plugin-sp"]));
    out.length = 0;
    const check = { ...opts(["guard", "plugin-sp"]), mode: "update" as const, check: true };
    expect(await runSync(ctx, packs, check)).toBe(0);
    expect(out).not.toContain("~ guard");
    expect(out).not.toContain("~ plugin-sp");
    expect(out).toContain("No local changes. Upstream updates:");
    expect(out.join("\n")).toContain("run: claude plugin update sp@sp");
  });

  it("marks only the packs whose version changed", async () => {
    const { ctx, out, packs } = await fixture();
    await runSync(ctx, packs, opts(["guard", "plugin-sp"]));
    out.length = 0;
    const bumped = packs.map((p) => (p.id === "guard" ? { ...p, version: "2" } : p));
    const check = { ...opts(["guard", "plugin-sp"]), mode: "update" as const, check: true };
    expect(await runSync(ctx, bumped, check)).toBe(1);
    expect(out).toContain("~ guard 1 -> 2");
    expect(out.some((l) => l.startsWith("~ plugin-sp"))).toBe(false);
    expect(out).not.toContain("No local changes. Upstream updates:");
  });

  it("dry run writes nothing", async () => {
    const { ctx, packs } = await fixture();
    expect(await runSync(ctx, packs, { ...opts(["guard"]), dryRun: true })).toBe(0);
    await expect(readFile(join(ctx.claudeDir, "settings.json"))).rejects.toThrow();
  });
});
