import { describe, expect, it } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readSettings, sha256File, writeFileAtomic } from "../src/fsutil.ts";
import { readState, writeState } from "../src/state.ts";
import { emptyState } from "../src/schema.ts";
import { makeTempDir } from "./helpers.ts";

describe("fsutil", () => {
  it("writes atomically, creating folders", async () => {
    const dir = await makeTempDir("fs");
    await writeFileAtomic(join(dir, "a", "b.txt"), "hi");
    expect(await readFile(join(dir, "a", "b.txt"), "utf8")).toBe("hi");
  });

  it("hashes a file and returns null for a missing one", async () => {
    const dir = await makeTempDir("fs");
    await writeFile(join(dir, "x"), "abc");
    expect(await sha256File(join(dir, "x"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(await sha256File(join(dir, "missing"))).toBeNull();
  });

  it("reads missing settings as {} and rejects invalid JSON", async () => {
    const dir = await makeTempDir("fs");
    expect(await readSettings(join(dir, "settings.json"))).toEqual({});
    await writeFile(join(dir, "settings.json"), "{ nope");
    await expect(readSettings(join(dir, "settings.json"))).rejects.toThrow(/not valid JSON/);
  });
});

describe("state", () => {
  it("round-trips and defaults to an empty state", async () => {
    const dir = await makeTempDir("claude");
    expect(await readState(dir)).toEqual(emptyState());
    const state = {
      ...emptyState(),
      profile: "p",
      packs: { a: { version: "1", mode: "copy" as const, files: [], skills: [], plugins: [] } },
    };
    await writeState(dir, state);
    expect(await readState(dir)).toEqual(state);
  });
});
