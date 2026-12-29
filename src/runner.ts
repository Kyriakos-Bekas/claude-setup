import { spawn } from "node:child_process";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface Runner {
  run(cmd: string, args: string[], opts?: { timeoutMs?: number; cwd?: string }): Promise<RunResult>;
  which(bin: string): Promise<boolean>;
}

const isWindows = process.platform === "win32";

export const nodeRunner: Runner = {
  run(cmd, args, opts = {}) {
    return new Promise((resolvePromise) => {
      const child = spawn(cmd, args, {
        cwd: opts.cwd,
        shell: isWindows,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      const timer = setTimeout(
        () => {
          child.kill();
          resolvePromise({ code: 124, stdout, stderr: `${stderr}\nTimed out: ${cmd}` });
        },
        opts.timeoutMs ?? 10 * 60 * 1000,
      );
      child.on("error", (err) => {
        clearTimeout(timer);
        resolvePromise({ code: 127, stdout, stderr: String(err.message) });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolvePromise({ code: code ?? 1, stdout, stderr });
      });
    });
  },
  async which(bin) {
    const r = await nodeRunner.run(isWindows ? "where" : "which", [bin], { timeoutMs: 10000 });
    return r.code === 0;
  },
};

// ANSI escape sequences (colour and cursor codes).
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

export function decisiveLine(r: RunResult): string {
  for (const text of [r.stderr, r.stdout]) {
    const lines = text
      .replace(ANSI, "")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length) return lines[lines.length - 1]!.slice(0, 200);
  }
  return `exit code ${r.code}`;
}
