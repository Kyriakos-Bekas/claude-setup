import type { RunResult, Runner } from "../src/runner.ts";

export class FakeRunner implements Runner {
  calls: string[][] = [];
  results = new Map<string, RunResult>();
  missing = new Set<string>();

  async run(cmd: string, args: string[]): Promise<RunResult> {
    const argv = [cmd, ...args];
    this.calls.push(argv);
    const line = argv.join(" ");
    for (const [prefix, result] of this.results) if (line.startsWith(prefix)) return result;
    return { code: 0, stdout: "", stderr: "" };
  }

  async which(bin: string): Promise<boolean> {
    return !this.missing.has(bin);
  }
}
