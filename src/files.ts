import { createPatch } from "diff";
import { chmod, copyFile, lstat, mkdir, readlink, rm, symlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { readTextOrEmpty, sha256File } from "./fsutil.ts";
import type { Pack, State } from "./schema.ts";

interface WriteFields {
  packId: string;
  src: string;
  dest: string;
  rel: string;
  mode?: string;
  link: boolean;
}
export type FileOp =
  | ({ kind: "write" } & WriteFields)
  | ({ kind: "conflict"; diff: string } & WriteFields)
  | { kind: "delete"; packId: string; dest: string; rel: string }
  | { kind: "keep-modified"; packId: string; dest: string; rel: string }
  | { kind: "keep-local"; packId: string; dest: string; rel: string };

export type FileStatus = "missing" | "clean" | "modified" | "linked" | "broken-link";

async function linkTarget(path: string): Promise<string | null> {
  try {
    const st = await lstat(path);
    if (!st.isSymbolicLink()) return null;
    return resolve(dirname(path), await readlink(path));
  } catch {
    return null;
  }
}

export async function planFileOps(input: {
  claudeDir: string;
  desired: Pack[];
  removed: string[];
  state: State;
  link: boolean;
}): Promise<FileOp[]> {
  const ops: FileOp[] = [];
  for (const pack of input.desired) {
    const recorded = new Map(
      input.state.packs[pack.id]?.files.map((f) => [f.path, f.sha256]) ?? [],
    );
    for (const f of pack.files) {
      const src = join(pack.dir, f.from);
      const dest = join(input.claudeDir, f.to);
      const fields: WriteFields = {
        packId: pack.id,
        src,
        dest,
        rel: f.to,
        mode: f.mode,
        link: input.link,
      };
      if (input.link && (await linkTarget(dest)) === resolve(src)) continue;
      const destSha = await sha256File(dest);
      const srcSha = await sha256File(src);
      if (destSha === null) ops.push({ kind: "write", ...fields });
      else if (destSha === srcSha) {
        if (input.link) ops.push({ kind: "write", ...fields });
      } else if (destSha === recorded.get(f.to)) ops.push({ kind: "write", ...fields });
      else {
        const diff = createPatch(
          f.to,
          await readTextOrEmpty(dest),
          await readTextOrEmpty(src),
          "local",
          "pack",
        );
        ops.push({ kind: "conflict", ...fields, diff });
      }
    }
  }
  for (const id of input.removed) {
    for (const f of input.state.packs[id]?.files ?? []) {
      const dest = join(input.claudeDir, f.path);
      const isLink = (await linkTarget(dest)) !== null;
      const sha = await sha256File(dest);
      if (!isLink && sha === null) continue;
      if (isLink || sha === f.sha256) ops.push({ kind: "delete", packId: id, dest, rel: f.path });
      else ops.push({ kind: "keep-modified", packId: id, dest, rel: f.path });
    }
  }
  return ops;
}

export async function applyFileOp(op: FileOp): Promise<void> {
  if (op.kind === "delete") {
    await rm(op.dest, { force: true });
    return;
  }
  if (op.kind !== "write") return;
  await mkdir(dirname(op.dest), { recursive: true });
  await rm(op.dest, { force: true });
  if (op.link) {
    await symlink(resolve(op.src), op.dest);
    if (op.mode) await chmod(op.src, parseInt(op.mode, 8));
  } else {
    await copyFile(op.src, op.dest);
    if (op.mode) await chmod(op.dest, parseInt(op.mode, 8));
  }
}

export async function fileStatus(
  dest: string,
  recordedSha: string | undefined,
  src: string | null,
): Promise<FileStatus> {
  const target = await linkTarget(dest);
  const sha = await sha256File(dest);
  if (target !== null) {
    if (sha === null) return "broken-link";
    return src && target !== resolve(src) ? "modified" : "linked";
  }
  if (sha === null) return "missing";
  return sha === recordedSha ? "clean" : "modified";
}
