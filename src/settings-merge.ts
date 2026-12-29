import { isDeepStrictEqual } from "node:util";
import type { AddedEntry, Settings } from "./schema.ts";

export interface ScalarConflict {
  path: string[];
  current: unknown;
  proposed: unknown;
}

export interface Fragment {
  owner: string;
  fragment: Settings;
}

interface HookDef {
  command: string;
  [k: string]: unknown;
}
interface HookGroup {
  matcher?: string;
  hooks: HookDef[];
  [k: string]: unknown;
}

export const pathKey = (path: string[]): string => JSON.stringify(path);

export function entryKey(e: AddedEntry): string {
  switch (e.kind) {
    case "item":
      return `item:${pathKey(e.path)}:${e.value}`;
    case "hook":
      return `hook:${e.event}:${e.command}`;
    case "key":
      return `key:${pathKey(e.path)}`;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

function getAt(root: Settings, path: string[]): unknown {
  let cur: unknown = root;
  for (const k of path) {
    if (!isObject(cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}

function setAt(root: Settings, path: string[], value: unknown): void {
  let cur: Record<string, unknown> = root;
  for (const k of path.slice(0, -1)) {
    if (!isObject(cur[k])) cur[k] = {};
    cur = cur[k] as Record<string, unknown>;
  }
  cur[path[path.length - 1]!] = value;
}

function deleteAt(root: Settings, path: string[]): void {
  const parents: Record<string, unknown>[] = [root];
  for (const k of path.slice(0, -1)) {
    const next = parents[parents.length - 1]![k];
    if (!isObject(next)) return;
    parents.push(next);
  }
  delete parents[parents.length - 1]![path[path.length - 1]!];
  // Prune empty objects from the deepest parent up (never the root).
  for (let i = parents.length - 1; i > 0; i--) {
    if (Object.keys(parents[i]!).length > 0) break;
    delete parents[i - 1]![path[i - 1]!];
  }
}

function hookGroups(s: Settings, event: string): HookGroup[] {
  const hooks = s.hooks;
  if (!isObject(hooks)) return [];
  const groups = hooks[event];
  return Array.isArray(groups) ? (groups as HookGroup[]) : [];
}

function mergeInto(
  target: Settings,
  fragment: Record<string, unknown>,
  path: string[],
  overrides: ReadonlySet<string>,
  added: AddedEntry[],
  conflicts: ScalarConflict[],
): void {
  for (const [key, value] of Object.entries(fragment)) {
    const p = [...path, key];
    if (p.length === 2 && p[0] === "hooks" && Array.isArray(value)) {
      mergeHooks(target, key, value as HookGroup[], added);
      continue;
    }
    const current = getAt(target, p);
    if (isStringArray(value)) {
      const list = isStringArray(current) ? [...current] : [];
      for (const item of value) {
        if (!list.includes(item)) {
          list.push(item);
          added.push({ kind: "item", path: p, value: item });
        }
      }
      if (list.length > 0 || current === undefined) setAt(target, p, list);
      continue;
    }
    if (isObject(value)) {
      if (current !== undefined && !isObject(current)) {
        conflicts.push({ path: p, current, proposed: value });
        continue;
      }
      mergeInto(target, value, p, overrides, added, conflicts);
      continue;
    }
    if (current === undefined) {
      setAt(target, p, structuredClone(value));
      added.push({ kind: "key", path: p, value });
    } else if (!isDeepStrictEqual(current, value)) {
      if (overrides.has(pathKey(p))) {
        setAt(target, p, structuredClone(value));
        added.push({ kind: "key", path: p, value, previous: current });
      } else {
        conflicts.push({ path: p, current, proposed: value });
      }
    }
  }
}

function mergeHooks(target: Settings, event: string, groups: HookGroup[], added: AddedEntry[]) {
  const existing = new Set(hookGroups(target, event).flatMap((g) => g.hooks.map((h) => h.command)));
  for (const group of groups) {
    const fresh = group.hooks.filter((h) => !existing.has(h.command));
    if (fresh.length === 0) continue;
    if (!isObject(target.hooks)) target.hooks = {};
    const hooks = target.hooks as Record<string, unknown>;
    if (!Array.isArray(hooks[event])) hooks[event] = [];
    (hooks[event] as HookGroup[]).push(structuredClone({ ...group, hooks: fresh }));
    for (const h of fresh) {
      existing.add(h.command);
      // The whole group with this one hook: a changed matcher or timeout is a change.
      const spec = { ...group, hooks: [h] };
      added.push({ kind: "hook", event, command: h.command, spec });
    }
  }
}

export function mergeFragment(base: Settings, fragment: Settings, overrides: ReadonlySet<string>) {
  const settings = structuredClone(base);
  const added: AddedEntry[] = [];
  const conflicts: ScalarConflict[] = [];
  mergeInto(settings, fragment, [], overrides, added, conflicts);
  return { settings, added, conflicts };
}

export function removeEntry(settings: Settings, e: AddedEntry): void {
  if (e.kind === "item") {
    const list = getAt(settings, e.path);
    if (!isStringArray(list)) return;
    const next = list.filter((x) => x !== e.value);
    if (next.length === 0) deleteAt(settings, e.path);
    else setAt(settings, e.path, next);
    return;
  }
  if (e.kind === "hook") {
    const groups = hookGroups(settings, e.event)
      .map((g) => ({ ...g, hooks: g.hooks.filter((h) => h.command !== e.command) }))
      .filter((g) => g.hooks.length > 0);
    if (groups.length === 0) deleteAt(settings, ["hooks", e.event]);
    else setAt(settings, ["hooks", e.event], groups);
    return;
  }
  // A value edited by hand since the pack set it is the user's now: leave it.
  if (!isDeepStrictEqual(getAt(settings, e.path), e.value)) return;
  if (e.previous !== undefined) setAt(settings, e.path, structuredClone(e.previous));
  else deleteAt(settings, e.path);
}

function entryValue(e: AddedEntry): unknown {
  if (e.kind === "key") return e.value;
  if (e.kind === "hook") return e.spec;
  return true;
}

export function reconcileSettings(input: {
  settings: Settings;
  owned: Record<string, AddedEntry[]>;
  fragments: Fragment[];
  overrides: ReadonlySet<string>;
}) {
  // What each owner declares: merging its fragment onto {} lists every entry.
  const declared = input.fragments.map((f) => ({
    owner: f.owner,
    entries: mergeFragment({}, f.fragment, new Set()).added,
  }));
  const declaredValue = new Map<string, unknown>();
  for (const d of declared) {
    for (const e of d.entries) {
      if (!declaredValue.has(entryKey(e))) declaredValue.set(entryKey(e), entryValue(e));
    }
  }

  const settings = structuredClone(input.settings);
  const previously = new Map<string, AddedEntry>();
  for (const entries of Object.values(input.owned)) {
    for (const e of entries) {
      const k = entryKey(e);
      const stillDeclared = declaredValue.has(k);
      const valueChanged =
        e.kind !== "item" &&
        stillDeclared &&
        !isDeepStrictEqual(declaredValue.get(k), entryValue(e));
      if (!stillDeclared || valueChanged) {
        // Restores the user's earlier value when the pack had overridden one; the
        // merge below then reports it as a conflict against the new pack value.
        removeEntry(settings, e);
      } else {
        previously.set(k, e);
      }
    }
  }

  let current = settings;
  const owned: Record<string, AddedEntry[]> = {};
  const conflicts: ScalarConflict[] = [];
  const claimed = new Set<string>();
  for (const [i, f] of input.fragments.entries()) {
    const r = mergeFragment(current, f.fragment, input.overrides);
    current = r.settings;
    conflicts.push(...r.conflicts);
    const addedNow = new Map(r.added.map((e) => [entryKey(e), e]));
    const mine: AddedEntry[] = [];
    for (const d of declared[i]!.entries) {
      const k = entryKey(d);
      if (claimed.has(k)) continue;
      const entry = addedNow.get(k) ?? previously.get(k);
      if (!entry) continue;
      mine.push(entry);
      claimed.add(k);
    }
    owned[f.owner] = mine;
  }
  return { settings: current, owned, conflicts };
}
