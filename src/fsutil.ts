import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Settings } from "./schema.ts";

export async function writeFileAtomic(path: string, content: string): Promise<void> {
  // Write through a symlink (dotfiles setups link settings.json) and keep the mode.
  let target = path;
  let mode: number | undefined;
  try {
    target = await realpath(path);
    mode = (await stat(target)).mode & 0o777;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  await mkdir(dirname(target), { recursive: true });
  const tmp = join(dirname(target), `.${randomBytes(6).toString("hex")}.tmp`);
  await writeFile(tmp, content);
  if (mode !== undefined) await chmod(tmp, mode);
  await rename(tmp, target);
}

export async function readTextOrEmpty(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw err;
  }
}

export async function sha256File(path: string): Promise<string | null> {
  try {
    return createHash("sha256")
      .update(await readFile(path))
      .digest("hex");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

export async function readSettings(path: string): Promise<Settings> {
  const text = await readTextOrEmpty(path);
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error();
    return parsed as Settings;
  } catch {
    throw new Error(`settings.json is not valid JSON: ${path}`);
  }
}

export const formatJson = (value: unknown): string => JSON.stringify(value, null, 2) + "\n";
