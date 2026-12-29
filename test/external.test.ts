import { describe, expect, it } from "vitest";
import { externalOps, runExternal } from "../src/external.ts";
import { decisiveLine } from "../src/runner.ts";
import { emptyState, type Pack, type State } from "../src/schema.ts";
import { FakeRunner } from "./fakes.ts";

const pack = (over: Partial<Pack>): Pack => ({
  id: "p",
  version: "1",
  group: "skills",
  title: "T",
  description: "D",
  default: false,
  requires: [],
  files: [],
  plugins: [],
  skills: [],
  dir: "/x",
  origin: "repo",
  claudeMdBody: null,
  ...over,
});

const plugin = pack({
  id: "plugin-sp",
  group: "plugins",
  plugins: [
    {
      marketplace: "obra/superpowers-marketplace",
      name: "superpowers-marketplace",
      plugin: "superpowers@superpowers-marketplace",
    },
  ],
});
const motion = pack({
  id: "skills-motion",
  skills: [
    {
      source: "emilkowalski/skills",
      names: ["animate", "gestures", "choreograph"],
      selectable: true,
    },
  ],
});

describe("externalOps", () => {
  it("installs a new plugin pack: marketplace add, then plugin install", () => {
    const ops = externalOps({
      desired: [plugin],
      removedPacks: [],
      selection: { packs: ["plugin-sp"], skills: {} },
      state: emptyState(),
      mode: "install",
    });
    expect(ops.map((o) => o.argv.join(" "))).toEqual([
      "claude plugin marketplace add obra/superpowers-marketplace",
      "claude plugin install superpowers@superpowers-marketplace --scope user",
    ]);
  });

  it("adds only newly selected skills and removes deselected ones", () => {
    const state: State = {
      ...emptyState(),
      packs: {
        "skills-motion": {
          version: "1",
          mode: "copy",
          files: [],
          skills: ["animate", "choreograph"],
          plugins: [],
        },
      },
    };
    const ops = externalOps({
      desired: [motion],
      removedPacks: [],
      selection: { packs: ["skills-motion"], skills: { "skills-motion": ["animate", "gestures"] } },
      state,
      mode: "install",
    });
    expect(ops.map((o) => o.argv.join(" "))).toEqual([
      "npx -y skills@^1 add emilkowalski/skills -g -a claude-code -s gestures -y --no-telemetry",
      "npx -y skills@^1 remove choreograph -g -y",
    ]);
  });

  it("updates installed plugins and skills in update mode", () => {
    const state: State = {
      ...emptyState(),
      packs: {
        "plugin-sp": {
          version: "1",
          mode: "copy",
          files: [],
          skills: [],
          plugins: ["superpowers@superpowers-marketplace"],
        },
        "skills-motion": {
          version: "1",
          mode: "copy",
          files: [],
          skills: ["animate"],
          plugins: [],
        },
      },
    };
    const ops = externalOps({
      desired: [plugin, motion],
      removedPacks: [],
      selection: {
        packs: ["plugin-sp", "skills-motion"],
        skills: { "skills-motion": ["animate"] },
      },
      state,
      mode: "update",
    });
    expect(ops.map((o) => o.argv.join(" "))).toEqual([
      "claude plugin marketplace update superpowers-marketplace",
      "claude plugin update superpowers@superpowers-marketplace",
      "npx -y skills@^1 update animate -g -y",
    ]);
  });

  it("uninstalls plugins and skills recorded for a removed pack", () => {
    const state: State = {
      ...emptyState(),
      packs: {
        "plugin-sp": {
          version: "1",
          mode: "copy",
          files: [],
          skills: [],
          plugins: ["superpowers@superpowers-marketplace"],
        },
        "skills-motion": {
          version: "1",
          mode: "copy",
          files: [],
          skills: ["animate"],
          plugins: [],
        },
      },
    };
    const ops = externalOps({
      desired: [],
      removedPacks: [
        { id: "plugin-sp", pack: plugin },
        { id: "skills-motion", pack: undefined },
      ],
      selection: { packs: [], skills: {} },
      state,
      mode: "install",
    });
    expect(ops.map((o) => o.argv.join(" "))).toEqual([
      "claude plugin uninstall superpowers@superpowers-marketplace --scope user -y",
      "npx -y skills@^1 remove animate -g -y",
    ]);
  });

  it("runs a pack's own install command for a new pack", () => {
    const imp = pack({
      id: "skills-impeccable",
      commands: { install: ["npx", "-y", "impeccable@^4", "install", "--global", "-y"] },
    });
    const ops = externalOps({
      desired: [imp],
      removedPacks: [],
      selection: { packs: ["skills-impeccable"], skills: {} },
      state: emptyState(),
      mode: "install",
    });
    expect(ops.map((o) => o.argv.join(" "))).toEqual(["npx -y impeccable@^4 install --global -y"]);
  });
});

describe("runExternal", () => {
  it("treats a matching 'already' failure as ok and reports the decisive line otherwise", async () => {
    const runner = new FakeRunner();
    runner.results.set("claude plugin marketplace add", {
      code: 1,
      stdout: "",
      stderr: "Marketplace already installed\n",
    });
    runner.results.set("claude plugin install", {
      code: 1,
      stdout: "",
      stderr: "\x1b[31mError: not found\x1b[0m\n\n",
    });
    const ok = await runExternal(runner, {
      packId: "p",
      label: "add",
      argv: ["claude", "plugin", "marketplace", "add", "x"],
      okIfOutput: /already/i,
    });
    expect(ok.ok).toBe(true);
    const bad = await runExternal(runner, {
      packId: "p",
      label: "install",
      argv: ["claude", "plugin", "install", "x"],
    });
    expect(bad).toEqual({ ok: false, message: "Error: not found" });
  });

  it("decisiveLine falls back to stdout", () => {
    expect(decisiveLine({ code: 1, stdout: "a\nlast\n", stderr: "" })).toBe("last");
  });
});
