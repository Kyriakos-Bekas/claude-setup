import { describe, expect, it } from "vitest";
import {
  BlockError,
  listBlocks,
  reconcileClaudeMd,
  removeBlock,
  upsertBlock,
} from "../src/claude-md.ts";

const block = (id: string, body: string) =>
  `<!-- claude-setup:begin ${id} -->\n${body}\n<!-- claude-setup:end ${id} -->`;

describe("CLAUDE.md blocks", () => {
  it("appends a block to an empty doc", () => {
    expect(upsertBlock("", "a", "- one\n")).toBe(block("a", "- one") + "\n");
  });

  it("appends after user text with one blank line, keeping the text", () => {
    expect(upsertBlock("# Mine\n- keep\n", "a", "- one")).toBe(
      `# Mine\n- keep\n\n${block("a", "- one")}\n`,
    );
  });

  it("replaces only the block body and leaves text around it alone", () => {
    const doc = `top\n\n${block("a", "- old")}\n\nbottom\n`;
    expect(upsertBlock(doc, "a", "- new")).toBe(`top\n\n${block("a", "- new")}\n\nbottom\n`);
  });

  it("removes a block and its surrounding blank line", () => {
    const doc = `top\n\n${block("a", "- x")}\n\nbottom\n`;
    expect(removeBlock(doc, "a")).toBe("top\n\nbottom\n");
    expect(removeBlock(block("a", "x") + "\n", "a")).toBe("");
  });

  it("throws BlockError for a begin marker without an end marker", () => {
    const doc = "<!-- claude-setup:begin a -->\n- x\n";
    expect(() => listBlocks(doc)).toThrow(BlockError);
    expect(() => upsertBlock(doc, "a", "y")).toThrow(BlockError);
  });

  it("reconcile upserts desired, removes managed-but-undesired, keeps unmanaged", () => {
    const doc = `${block("old", "- gone")}\n\n${block("foreign", "- keep")}\n`;
    const out = reconcileClaudeMd(doc, [{ id: "new", body: "- hi" }], ["old"]);
    expect(listBlocks(out)).toEqual(["foreign", "new"]);
    expect(reconcileClaudeMd(out, [{ id: "new", body: "- hi" }], ["new"])).toBe(out);
  });
});
