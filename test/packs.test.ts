import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { loadPacks, loadProfiles } from "../src/packs.ts";
import { makeTempDir, writeJson, writePack } from "./helpers.ts";

const base = { version: "1.0.0", title: "T", description: "D" };

describe("loadPacks", () => {
  it("loads repo and local packs, sorted by group then id, with defaults filled", async () => {
    const repo = await makeTempDir("repo");
    await writePack(repo, { ...base, id: "zeta", group: "safety" });
    await writePack(repo, { ...base, id: "alpha", group: "skills" });
    await writePack(
      repo,
      { ...base, id: "mine", group: "rules", claudeMd: "claude-md.md" },
      { "claude-md.md": "- Rule one\n" },
      "local/packs",
    );
    const packs = await loadPacks(repo);
    expect(packs.map((p) => p.id)).toEqual(["zeta", "mine", "alpha"]);
    const mine = packs.find((p) => p.id === "mine")!;
    expect(mine.origin).toBe("local");
    expect(mine.claudeMdBody).toBe("- Rule one\n");
    expect(mine.default).toBe(false);
    expect(mine.files).toEqual([]);
    expect(packs.find((p) => p.id === "zeta")!.claudeMdBody).toBeNull();
  });

  it("rejects a pack whose files entry escapes the pack folder", async () => {
    const repo = await makeTempDir("repo");
    await writePack(repo, {
      ...base,
      id: "bad",
      group: "safety",
      files: [{ from: "../x", to: "hooks/x" }],
    });
    await expect(loadPacks(repo)).rejects.toThrow(/bad.*files/);
  });

  it("rejects duplicate ids across repo and local", async () => {
    const repo = await makeTempDir("repo");
    await writePack(repo, { ...base, id: "dup", group: "safety" });
    await writePack(repo, { ...base, id: "dup", group: "safety" }, {}, "local/packs");
    await expect(loadPacks(repo)).rejects.toThrow(/Duplicate pack id: dup/);
  });

  it("returns no packs when packs/ does not exist", async () => {
    expect(await loadPacks(await makeTempDir("repo"))).toEqual([]);
  });
});

describe("loadProfiles", () => {
  it("loads profiles from profiles/ and local/profiles/", async () => {
    const repo = await makeTempDir("repo");
    await writeJson(join(repo, "profiles", "a.json"), { name: "a", packs: ["x"] });
    await writeJson(join(repo, "local", "profiles", "b.json"), {
      name: "b",
      packs: [],
      settings: { theme: "dark" },
    });
    const profiles = await loadProfiles(repo);
    expect(profiles.map((p) => p.name).sort()).toEqual(["a", "b"]);
    expect(profiles.find((p) => p.name === "a")!.skills).toEqual({});
  });
});
