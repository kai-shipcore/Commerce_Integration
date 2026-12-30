import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export type AppVersion = {
  environment: "development" | "production";
  commit: string | null;
  modified: boolean;
};

export async function getAppVersion(): Promise<AppVersion> {
  if (process.env.NODE_ENV !== "development") {
    return { environment: "production", commit: process.env.APP_BUILD_COMMIT || null, modified: false };
  }

  // next dev can run across many commits. Read HEAD and the app's working
  // tree together when the profile opens, excluding docs and editor settings.
  try {
    const { stdout } = await run("git", [
      "--no-optional-locks", "status", "--porcelain=v2", "--branch", "--no-ahead-behind", "--",
      "src", "public", "prisma", "package.json", "package-lock.json", "next.config.ts",
      "tsconfig.json", "postcss.config.mjs",
    ], { encoding: "utf8", windowsHide: true, timeout: 2000 });
    return {
      environment: "development",
      commit: /^# branch\.oid ([0-9a-f]{7})/m.exec(stdout)?.[1] ?? null,
      modified: /^[12u?] /m.test(stdout),
    };
  } catch {
    // Git metadata is optional. A missing checkout must not block profile edits.
    return { environment: "development", commit: null, modified: false };
  }
}
