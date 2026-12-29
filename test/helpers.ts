import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export async function makeTempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), `${prefix}-`));
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + "\n");
}

export async function writePack(
  repoDir: string,
  manifest: Record<string, unknown>,
  extraFiles: Record<string, string> = {},
  base: "packs" | "local/packs" = "packs",
): Promise<void> {
  const dir = join(repoDir, base, String(manifest.id));
  await writeJson(join(dir, "pack.json"), manifest);
  for (const [rel, content] of Object.entries(extraFiles)) {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), content);
  }
}
