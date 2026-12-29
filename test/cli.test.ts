import { describe, expect, it } from "vitest";
import { main } from "../src/cli.ts";

describe("cli", () => {
  it("prints usage and exits 0 for --help", async () => {
    const out: string[] = [];
    const code = await main(["--help"], { print: (s) => out.push(s) });
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("Usage: claude-setup");
  });

  it("exits 2 for an unknown command", async () => {
    const out: string[] = [];
    const code = await main(["frobnicate"], { print: (s) => out.push(s) });
    expect(code).toBe(2);
    expect(out.join("\n")).toContain("Unknown command: frobnicate");
  });

  it("exits 2 without a terminal unless --yes is given", async () => {
    const out: string[] = [];
    const code = await main(["install"], { print: (s) => out.push(s), interactive: false });
    expect(code).toBe(2);
    expect(out.join("\n")).toContain("--yes");
  });
});
