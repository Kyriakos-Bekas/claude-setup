import { describe, expect, it } from "vitest";
import { chmod, lstat, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "../src/fsutil.ts";
import { makeTempDir } from "./helpers.ts";

describe("writeFileAtomic", () => {
  it.skipIf(process.platform === "win32")(
    "writes through a symlink and keeps the file mode",
    async () => {
      const dir = await makeTempDir("fsutil");
      const real = join(dir, "dotfiles-settings.json");
      const link = join(dir, "settings.json");
      await writeFile(real, "{}\n");
      await chmod(real, 0o600);
      await symlink(real, link);
      await writeFileAtomic(link, '{"a":1}\n');
      expect((await lstat(link)).isSymbolicLink()).toBe(true);
      expect(await readFile(real, "utf8")).toBe('{"a":1}\n');
      expect((await stat(real)).mode & 0o777).toBe(0o600);
    },
  );
});
