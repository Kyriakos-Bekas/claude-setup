import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PackManifestSchema, ProfileSchema, type Pack, type Profile } from "./schema.ts";

export const GROUP_ORDER = ["safety", "settings", "rules", "plugins", "skills"] as const;

async function listDirs(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

async function loadFrom(root: string, origin: Pack["origin"]): Promise<Pack[]> {
  const packs: Pack[] = [];
  for (const name of await listDirs(root)) {
    const dir = join(root, name);
    const raw = JSON.parse(await readFile(join(dir, "pack.json"), "utf8"));
    const parsed = PackManifestSchema.safeParse(raw);
    if (!parsed.success) {
      const fields = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
      throw new Error(`Invalid pack ${raw?.id ?? name}: ${fields}: ${parsed.error.message}`);
    }
    const manifest = parsed.data;
    const claudeMdBody = manifest.claudeMd
      ? await readFile(join(dir, manifest.claudeMd), "utf8")
      : null;
    packs.push({ ...manifest, dir, origin, claudeMdBody });
  }
  return packs;
}

export async function loadPacks(repoDir: string): Promise<Pack[]> {
  const all = [
    ...(await loadFrom(join(repoDir, "packs"), "repo")),
    ...(await loadFrom(join(repoDir, "local", "packs"), "local")),
  ];
  const seen = new Set<string>();
  for (const p of all) {
    if (seen.has(p.id)) throw new Error(`Duplicate pack id: ${p.id}`);
    seen.add(p.id);
  }
  return all.sort(
    (a, b) =>
      GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || a.id.localeCompare(b.id),
  );
}

async function listJson(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((f) => f.endsWith(".json")).map((f) => join(dir, f));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

export async function loadProfiles(repoDir: string): Promise<Profile[]> {
  const files = [
    ...(await listJson(join(repoDir, "profiles"))),
    ...(await listJson(join(repoDir, "local", "profiles"))),
  ];
  const profiles: Profile[] = [];
  for (const f of files) {
    profiles.push(ProfileSchema.parse(JSON.parse(await readFile(f, "utf8"))));
  }
  return profiles;
}
