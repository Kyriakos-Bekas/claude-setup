import { z } from "zod";

export type Settings = Record<string, unknown>;

const relPath = z
  .string()
  .min(1)
  .refine((p) => !p.startsWith("/") && !p.split(/[\\/]/).includes(".."), {
    message: "must be a relative path without ..",
  });

export const FileEntrySchema = z.object({
  from: relPath,
  to: relPath,
  mode: z
    .string()
    .regex(/^[0-7]{3}$/)
    .optional(),
});

export const PluginRefSchema = z.object({
  marketplace: z.string().min(1), // "owner/repo"
  name: z.string().min(1), // marketplace name, e.g. "superpowers-marketplace"
  plugin: z.string().min(1), // "plugin@marketplace-name"
});

export const SkillRefSchema = z.object({
  source: z.string().min(1), // "owner/repo"
  names: z.array(z.string().min(1)).min(1),
  selectable: z.boolean().default(false),
});

export const CommandSetSchema = z.object({
  install: z.array(z.string()).min(1),
  update: z.array(z.string()).min(1).optional(),
  uninstall: z.array(z.string()).min(1).optional(),
});

export const PackManifestSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  version: z.string().min(1),
  group: z.enum(["safety", "settings", "rules", "plugins", "skills"]),
  title: z.string().min(1),
  description: z.string().min(1),
  default: z.boolean().default(false),
  requires: z.array(z.string()).default([]),
  files: z.array(FileEntrySchema).default([]),
  settings: z.record(z.string(), z.unknown()).optional(),
  claudeMd: relPath.optional(),
  plugins: z.array(PluginRefSchema).default([]),
  skills: z.array(SkillRefSchema).default([]),
  commands: CommandSetSchema.optional(),
});
export type PackManifest = z.infer<typeof PackManifestSchema>;

export interface Pack extends PackManifest {
  dir: string;
  origin: "repo" | "local";
  claudeMdBody: string | null;
}

export const ProfileSchema = z.object({
  name: z.string().min(1),
  packs: z.array(z.string()),
  skills: z.record(z.string(), z.array(z.string())).default({}),
  settings: z.record(z.string(), z.unknown()).optional(),
});
export type Profile = z.infer<typeof ProfileSchema>;

export const AddedEntrySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("item"), path: z.array(z.string()), value: z.string() }),
  z.object({
    kind: z.literal("hook"),
    event: z.string(),
    command: z.string(),
    spec: z.unknown().optional(),
  }),
  z.object({
    kind: z.literal("key"),
    path: z.array(z.string()),
    value: z.unknown(),
    previous: z.unknown().optional(),
  }),
]);
export type AddedEntry = z.infer<typeof AddedEntrySchema>;

export const InstalledPackSchema = z.object({
  version: z.string(),
  mode: z.enum(["copy", "link"]),
  repoPath: z.string().optional(),
  files: z.array(z.object({ path: z.string(), sha256: z.string() })),
  skills: z.array(z.string()),
  plugins: z.array(z.string()),
});
export type InstalledPack = z.infer<typeof InstalledPackSchema>;

export const StateSchema = z.object({
  version: z.literal(1),
  profile: z.string().optional(),
  offered: z.array(z.string()).default([]),
  packs: z.record(z.string(), InstalledPackSchema).default({}),
  owned: z.record(z.string(), z.array(AddedEntrySchema)).default({}),
});
export type State = z.infer<typeof StateSchema>;

export function emptyState(): State {
  return { version: 1, offered: [], packs: {}, owned: {} };
}

export interface Selection {
  packs: string[];
  skills: Record<string, string[]>;
}
