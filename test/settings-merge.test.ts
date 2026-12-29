import { describe, expect, it } from "vitest";
import {
  entryKey,
  mergeFragment,
  pathKey,
  reconcileSettings,
  removeEntry,
} from "../src/settings-merge.ts";
import type { AddedEntry, Settings } from "../src/schema.ts";

const none = new Set<string>();
const guardHook = {
  hooks: {
    PreToolUse: [
      {
        matcher: "Bash",
        hooks: [{ type: "command", command: "python3 ~/.claude/hooks/guard.py" }],
      },
    ],
  },
};

describe("mergeFragment", () => {
  it("unions string arrays, keeping existing order first", () => {
    const base = { permissions: { allow: ["Bash(ls *)", "Bash(cat *)"] } };
    const r = mergeFragment(base, { permissions: { allow: ["Bash(cat *)", "Bash(wc *)"] } }, none);
    expect(r.settings).toEqual({
      permissions: { allow: ["Bash(ls *)", "Bash(cat *)", "Bash(wc *)"] },
    });
    expect(r.added).toEqual([
      { kind: "item", path: ["permissions", "allow"], value: "Bash(wc *)" },
    ]);
    expect(base.permissions.allow).toHaveLength(2); // base not mutated
  });

  it("appends hooks and skips a command that already exists under the event", () => {
    const first = mergeFragment({}, guardHook, none);
    expect(first.added).toEqual([
      {
        kind: "hook",
        event: "PreToolUse",
        command: "python3 ~/.claude/hooks/guard.py",
        spec: guardHook.hooks.PreToolUse[0],
      },
    ]);
    const second = mergeFragment(first.settings, guardHook, none);
    expect(second.added).toEqual([]);
    expect(second.settings).toEqual(first.settings);
  });

  it("sets an absent scalar, ignores an equal one, reports a different one", () => {
    const r = mergeFragment(
      { model: "opus", sandbox: { enabled: true } },
      { model: "sonnet", theme: "dark", sandbox: { enabled: true } },
      none,
    );
    expect(r.settings).toEqual({ model: "opus", theme: "dark", sandbox: { enabled: true } });
    expect(r.added).toEqual([{ kind: "key", path: ["theme"], value: "dark" }]);
    expect(r.conflicts).toEqual([{ path: ["model"], current: "opus", proposed: "sonnet" }]);
  });

  it("overrides a different scalar when its path is in overrides, recording the previous value", () => {
    const r = mergeFragment({ model: "opus" }, { model: "sonnet" }, new Set([pathKey(["model"])]));
    expect(r.settings).toEqual({ model: "sonnet" });
    expect(r.added).toEqual([{ kind: "key", path: ["model"], value: "sonnet", previous: "opus" }]);
    expect(r.conflicts).toEqual([]);
  });
});

describe("removeEntry", () => {
  it("removes an item and prunes empty containers", () => {
    const s: Settings = { permissions: { allow: ["a"] }, model: "x" };
    removeEntry(s, { kind: "item", path: ["permissions", "allow"], value: "a" });
    expect(s).toEqual({ model: "x" });
  });

  it("removes a hook by command and drops the empty group, event and hooks key", () => {
    const s = structuredClone(guardHook) as Settings;
    removeEntry(s, {
      kind: "hook",
      event: "PreToolUse",
      command: "python3 ~/.claude/hooks/guard.py",
    });
    expect(s).toEqual({});
  });

  it("restores the previous value of an overridden key", () => {
    const s: Settings = { model: "sonnet" };
    removeEntry(s, { kind: "key", path: ["model"], value: "sonnet", previous: "opus" });
    expect(s).toEqual({ model: "opus" });
  });
});

describe("reconcileSettings", () => {
  const fragA = { permissions: { allow: ["shared", "onlyA"] } };
  const fragB = { permissions: { allow: ["shared"] } };

  it("keeps a shared entry when one of two owners is removed, and transfers ownership", () => {
    const both = reconcileSettings({
      settings: {},
      owned: {},
      fragments: [
        { owner: "a", fragment: fragA },
        { owner: "b", fragment: fragB },
      ],
      overrides: none,
    });
    expect(both.owned.a!.map(entryKey)).toHaveLength(2);
    expect(both.owned.b).toEqual([]);

    const onlyB = reconcileSettings({
      settings: both.settings,
      owned: both.owned,
      fragments: [{ owner: "b", fragment: fragB }],
      overrides: none,
    });
    expect(onlyB.settings).toEqual({ permissions: { allow: ["shared"] } });
    expect(onlyB.owned.b).toEqual([
      { kind: "item", path: ["permissions", "allow"], value: "shared" },
    ]);

    const nobody = reconcileSettings({
      settings: onlyB.settings,
      owned: onlyB.owned,
      fragments: [],
      overrides: none,
    });
    expect(nobody.settings).toEqual({});
  });

  it("never owns or removes a value the user had before", () => {
    const r = reconcileSettings({
      settings: { permissions: { allow: ["shared"] } },
      owned: {},
      fragments: [{ owner: "a", fragment: fragB }],
      overrides: none,
    });
    expect(r.owned.a).toEqual([]);
    const gone = reconcileSettings({
      settings: r.settings,
      owned: r.owned,
      fragments: [],
      overrides: none,
    });
    expect(gone.settings).toEqual({ permissions: { allow: ["shared"] } });
  });

  it("applies a changed value of an owned scalar without a conflict", () => {
    const v1 = reconcileSettings({
      settings: {},
      owned: {},
      fragments: [{ owner: "a", fragment: { sandbox: { enabled: true } } }],
      overrides: none,
    });
    const v2 = reconcileSettings({
      settings: v1.settings,
      owned: v1.owned,
      fragments: [{ owner: "a", fragment: { sandbox: { enabled: false } } }],
      overrides: none,
    });
    expect(v2.conflicts).toEqual([]);
    expect(v2.settings).toEqual({ sandbox: { enabled: false } });
  });

  it("keeps a hand edit of an owned scalar when the pack changes or goes", () => {
    const v1 = reconcileSettings({
      settings: {},
      owned: {},
      fragments: [{ owner: "a", fragment: { model: "opus" } }],
      overrides: none,
    });
    const edited = { model: "haiku" };
    const v2 = reconcileSettings({
      settings: edited,
      owned: v1.owned,
      fragments: [{ owner: "a", fragment: { model: "sonnet" } }],
      overrides: none,
    });
    expect(v2.settings).toEqual({ model: "haiku" });
    expect(v2.conflicts).toEqual([{ path: ["model"], current: "haiku", proposed: "sonnet" }]);
    const gone = reconcileSettings({
      settings: edited,
      owned: v1.owned,
      fragments: [],
      overrides: none,
    });
    expect(gone.settings).toEqual({ model: "haiku" });
  });

  it("applies a changed matcher or timeout of an owned hook", () => {
    const hook = (matcher: string, timeout: number) => ({
      hooks: {
        PreToolUse: [{ matcher, hooks: [{ type: "command", command: "guard", timeout }] }],
      },
    });
    const v1 = reconcileSettings({
      settings: {},
      owned: {},
      fragments: [{ owner: "a", fragment: hook("Bash", 5) }],
      overrides: none,
    });
    const v2 = reconcileSettings({
      settings: v1.settings,
      owned: v1.owned,
      fragments: [{ owner: "a", fragment: hook("Bash|Edit", 10) }],
      overrides: none,
    });
    expect(v2.settings).toEqual(hook("Bash|Edit", 10));
  });

  it("still reports a conflict against a value the user set by hand", () => {
    const r = reconcileSettings({
      settings: { theme: "light" },
      owned: {},
      fragments: [{ owner: "a", fragment: { theme: "dark" } }],
      overrides: none,
    });
    expect(r.conflicts).toEqual([{ path: ["theme"], current: "light", proposed: "dark" }]);
    expect(r.settings).toEqual({ theme: "light" });
  });

  it("is idempotent: a second run changes nothing", () => {
    const frags = [{ owner: "a", fragment: { ...fragA, ...guardHook, theme: "dark" } }];
    const one = reconcileSettings({ settings: {}, owned: {}, fragments: frags, overrides: none });
    const two = reconcileSettings({
      settings: one.settings,
      owned: one.owned,
      fragments: frags,
      overrides: none,
    });
    expect(two.settings).toEqual(one.settings);
    expect(two.owned).toEqual(one.owned);
  });

  it("never removes a user deny entry", () => {
    const owned: Record<string, AddedEntry[]> = {};
    const r = reconcileSettings({
      settings: { permissions: { deny: ["Bash(sudo *)"] } },
      owned,
      fragments: [
        { owner: "a", fragment: { permissions: { deny: ["Bash(sudo *)", "Bash(dd *)"] } } },
      ],
      overrides: none,
    });
    const gone = reconcileSettings({
      settings: r.settings,
      owned: r.owned,
      fragments: [],
      overrides: none,
    });
    expect(gone.settings).toEqual({ permissions: { deny: ["Bash(sudo *)"] } });
  });
});
