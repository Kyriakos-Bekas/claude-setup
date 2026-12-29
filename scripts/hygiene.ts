import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const RULES: { re: RegExp; reason: string; allow?: RegExp }[] = [
  { re: /\/home\/[a-z]|\/Users\/[A-Za-z]/, reason: "absolute home path" },
  // The domain starts with a letter, so package specs such as "pnpm@10.30.0" are not emails.
  {
    re: /[\w.+-]+@[A-Za-z][\w-]*(\.[\w-]+)*\.[A-Za-z]{2,}/g,
    reason: "email address",
    allow: /^(noreply@anthropic\.com|.*@example\.com)$/,
  },
  {
    re: /ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-ant-[A-Za-z0-9-]{20,}|xox[abp]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}/,
    reason: "token",
  },
];
const SKIP = [
  /^pnpm-lock\.yaml$/,
  /^scripts\/hygiene\.ts$/,
  /^test\/hygiene\.test\.ts$/,
  /^docs\/specs\//,
];

export function findLeaks(files: { path: string; text: string }[]): string[] {
  const leaks: string[] = [];
  for (const f of files) {
    if (SKIP.some((s) => s.test(f.path))) continue;
    f.text.split("\n").forEach((line, i) => {
      for (const rule of RULES) {
        const matches = rule.re.global
          ? [...line.matchAll(rule.re)].map((m) => m[0])
          : rule.re.test(line)
            ? [line]
            : [];
        if (matches.some((m) => !rule.allow || !rule.allow.test(m))) {
          leaks.push(`${f.path}:${i + 1}: ${rule.reason}`);
          break;
        }
      }
    });
  }
  return leaks;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const paths = execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n").filter(Boolean);
  const leaks = findLeaks(paths.map((path) => ({ path, text: readFileSync(path, "utf8") })));
  for (const l of leaks) console.log(l);
  process.exitCode = leaks.length ? 1 : 0;
}
