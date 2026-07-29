import { join } from "node:path";

function resolveGitCommit(): string {
  try {
    const result = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], {
      cwd: join(import.meta.dir, "..", "..")
    });
    if (result.exitCode === 0) {
      const commit = result.stdout.toString().trim();
      if (commit) return commit;
    }
  } catch {

  }
  return process.env.GIT_COMMIT ?? "unknown";
}

export const buildCommit = resolveGitCommit();
