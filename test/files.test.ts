import { describe, expect, it } from "vitest";
import { lstat, mkdir, readFile, readlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { applyFileOp, fileStatus, planFileOps } from "../src/files.ts";
import { loadPacks } from "../src/packs.ts";
import { sha256File } from "../src/fsutil.ts";
import { emptyState, type State } from "../src/schema.ts";
import { makeTempDir, writePack } from "./helpers.ts";

async function setup() {
  const repo = await makeTempDir("repo");
  const claudeDir = join(await makeTempDir("home"), ".claude");
  await writePack(
    repo,
    {
      id: "guard",
      version: "1",
      group: "safety",
      title: "G",
      description: "D",
      files: [{ from: "files/guard.py", to: "hooks/guard.py", mode: "755" }],
    },
    { "files/guard.py": "print('v2')\n" },
  );
  const packs = await loadPacks(repo);
  return { repo, claudeDir, packs, dest: join(claudeDir, "hooks", "guard.py") };
}

describe("planFileOps", () => {
  it("writes a missing file, then plans nothing once it matches", async () => {
    const { claudeDir, packs, dest } = await setup();
    const ops = await planFileOps({
      claudeDir,
      desired: packs,
      removed: [],
      state: emptyState(),
      link: false,
    });
    expect(ops.map((o) => o.kind)).toEqual(["write"]);
    await applyFileOp(ops[0]!);
    expect(await readFile(dest, "utf8")).toBe("print('v2')\n");
    // Windows has no POSIX permission bits, so the mode is only checked on POSIX systems.
    if (process.platform !== "win32") {
      expect((await lstat(dest)).mode & 0o777).toBe(0o755);
    }
    expect(
      await planFileOps({
        claudeDir,
        desired: packs,
        removed: [],
        state: emptyState(),
        link: false,
      }),
    ).toEqual([]);
  });

  it("treats an existing different file with no record as a conflict, never an overwrite", async () => {
    const { claudeDir, packs, dest } = await setup();
    await mkdir(join(claudeDir, "hooks"), { recursive: true });
    await writeFile(dest, "print('mine')\n");
    const ops = await planFileOps({
      claudeDir,
      desired: packs,
      removed: [],
      state: emptyState(),
      link: false,
    });
    expect(ops).toHaveLength(1);
    expect(ops[0]!.kind).toBe("conflict");
    expect(ops[0]!.kind === "conflict" && ops[0]!.diff).toContain("-print('mine')");
  });

  it("overwrites a file that is unchanged since the recorded install", async () => {
    const { claudeDir, packs, dest } = await setup();
    await mkdir(join(claudeDir, "hooks"), { recursive: true });
    await writeFile(dest, "print('v1')\n");
    const state: State = {
      ...emptyState(),
      packs: {
        guard: {
          version: "0",
          mode: "copy",
          files: [{ path: "hooks/guard.py", sha256: (await sha256File(dest))! }],
          skills: [],
          plugins: [],
        },
      },
    };
    const ops = await planFileOps({ claudeDir, desired: packs, removed: [], state, link: false });
    expect(ops.map((o) => o.kind)).toEqual(["write"]);
  });

  it.skipIf(process.platform === "win32")(
    "links in link mode and deletes the link when the pack is removed",
    async () => {
      const { claudeDir, packs, dest } = await setup();
      const [op] = await planFileOps({
        claudeDir,
        desired: packs,
        removed: [],
        state: emptyState(),
        link: true,
      });
      await applyFileOp(op!);
      expect(await readlink(dest)).toBe(join(packs[0]!.dir, "files", "guard.py"));
      expect(
        await planFileOps({
          claudeDir,
          desired: packs,
          removed: [],
          state: emptyState(),
          link: true,
        }),
      ).toEqual([]);
      const state: State = {
        ...emptyState(),
        packs: {
          guard: {
            version: "1",
            mode: "link",
            files: [{ path: "hooks/guard.py", sha256: (await sha256File(dest))! }],
            skills: [],
            plugins: [],
          },
        },
      };
      const removal = await planFileOps({
        claudeDir,
        desired: [],
        removed: ["guard"],
        state,
        link: false,
      });
      expect(removal.map((o) => o.kind)).toEqual(["delete"]);
    },
  );

  it("keeps a locally edited file of a removed pack", async () => {
    const { claudeDir, dest } = await setup();
    await mkdir(join(claudeDir, "hooks"), { recursive: true });
    await writeFile(dest, "edited\n");
    const state: State = {
      ...emptyState(),
      packs: {
        guard: {
          version: "1",
          mode: "copy",
          files: [{ path: "hooks/guard.py", sha256: "0" }],
          skills: [],
          plugins: [],
        },
      },
    };
    const ops = await planFileOps({
      claudeDir,
      desired: [],
      removed: ["guard"],
      state,
      link: false,
    });
    expect(ops.map((o) => o.kind)).toEqual(["keep-modified"]);
  });
});

describe("fileStatus", () => {
  it("reports missing, clean, modified", async () => {
    const { claudeDir, packs, dest } = await setup();
    expect(await fileStatus(dest, undefined, null)).toBe("missing");
    const [op] = await planFileOps({
      claudeDir,
      desired: packs,
      removed: [],
      state: emptyState(),
      link: false,
    });
    await applyFileOp(op!);
    const sha = (await sha256File(dest))!;
    expect(await fileStatus(dest, sha, null)).toBe("clean");
    await writeFile(dest, "x");
    expect(await fileStatus(dest, sha, null)).toBe("modified");
  });
});
