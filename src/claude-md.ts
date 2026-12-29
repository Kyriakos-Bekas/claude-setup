export class BlockError extends Error {}

const begin = (id: string) => `<!-- claude-setup:begin ${id} -->`;
const end = (id: string) => `<!-- claude-setup:end ${id} -->`;
const BEGIN_RE = /<!-- claude-setup:begin ([a-z0-9:-]+) -->/g;

function render(id: string, body: string): string {
  return `${begin(id)}\n${body.trimEnd()}\n${end(id)}`;
}

function span(doc: string, id: string): { start: number; stop: number } | null {
  const start = doc.indexOf(begin(id));
  if (start === -1) return null;
  const endAt = doc.indexOf(end(id), start);
  if (endAt === -1)
    throw new BlockError(`CLAUDE.md block "${id}" has a begin marker but no end marker`);
  return { start, stop: endAt + end(id).length };
}

export function listBlocks(doc: string): string[] {
  const ids = [...doc.matchAll(BEGIN_RE)].map((m) => m[1]!);
  for (const id of ids) span(doc, id);
  return ids;
}

export function upsertBlock(doc: string, id: string, body: string): string {
  listBlocks(doc);
  const s = span(doc, id);
  if (s) return doc.slice(0, s.start) + render(id, body) + doc.slice(s.stop);
  const head = doc.trimEnd();
  return (head ? `${head}\n\n` : "") + render(id, body) + "\n";
}

export function removeBlock(doc: string, id: string): string {
  listBlocks(doc);
  const s = span(doc, id);
  if (!s) return doc;
  const before = doc.slice(0, s.start).replace(/\n*$/, "");
  const after = doc.slice(s.stop).replace(/^\n*/, "");
  if (!before) return after;
  if (!after) return `${before}\n`;
  return `${before}\n\n${after}`;
}

export function reconcileClaudeMd(
  doc: string,
  desired: { id: string; body: string }[],
  managed: string[],
): string {
  let out = doc;
  const want = new Set(desired.map((d) => d.id));
  for (const id of managed) if (!want.has(id)) out = removeBlock(out, id);
  for (const d of desired) out = upsertBlock(out, d.id, d.body);
  return out;
}

/** Lines of `body` that `doc` already has outside every claude-setup block. */
export function looseDuplicates(doc: string, body: string): string[] {
  let outside = doc;
  for (const id of listBlocks(doc)) outside = removeBlock(outside, id);
  const have = new Set(outside.split(/\r?\n/).map((l) => l.trim()));
  return body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && have.has(l));
}
