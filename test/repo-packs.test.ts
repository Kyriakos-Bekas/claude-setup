import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { loadPacks, loadProfiles } from "../src/packs.ts";

const repo = fileURLToPath(new URL("..", import.meta.url));

describe("repo packs", () => {
  it("all load and every file they reference exists", async () => {
    const packs = (await loadPacks(repo)).filter((p) => p.origin === "repo");
    expect(packs.length).toBeGreaterThan(0);
    for (const p of packs) for (const f of p.files) await access(join(p.dir, f.from));
  });

  it("every profile names only existing packs", async () => {
    const ids = new Set((await loadPacks(repo)).map((p) => p.id));
    for (const profile of await loadProfiles(repo)) {
      for (const id of profile.packs) expect(ids.has(id), `${profile.name}: ${id}`).toBe(true);
    }
  });

  it("no published pack setting or command contains an absolute home path", async () => {
    // local/ packs are gitignored and machine-specific: absolute paths belong there.
    for (const p of (await loadPacks(repo)).filter((p) => p.origin === "repo")) {
      const text = JSON.stringify({ s: p.settings, c: p.commands });
      expect(text, p.id).not.toMatch(/\/home\/|\/Users\//);
    }
  });
});
