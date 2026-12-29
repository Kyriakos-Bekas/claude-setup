import { describe, expect, it } from "vitest";
import { findLeaks } from "../scripts/hygiene.ts";

describe("findLeaks", () => {
  it("flags home paths, emails and tokens with file and line", () => {
    const leaks = findLeaks([
      { path: "a.json", text: 'ok\n"/home/bob/x"\n' },
      { path: "b.md", text: "mail bob@corp.io\nnoreply@anthropic.com\nx@example.com\n" },
      { path: "c.txt", text: "token ghp_abcdefghijklmnopqrstuvwxyz\n" },
    ]);
    expect(leaks).toEqual([
      "a.json:2: absolute home path",
      "b.md:1: email address",
      "c.txt:1: token",
    ]);
  });

  it("passes clean text", () => {
    expect(findLeaks([{ path: "x", text: "~/.claude/hooks/guard.py\n" }])).toEqual([]);
  });

  it("does not read a package version spec as an email address", () => {
    expect(
      findLeaks([{ path: "package.json", text: '"packageManager": "pnpm@10.30.0",\n' }]),
    ).toEqual([]);
  });
});
