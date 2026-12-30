import { afterEach, describe, expect, it, vi } from "vitest";
import { getAppVersion } from "@/lib/settings/app-version";

const git = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile: git }));

afterEach(() => {
  vi.unstubAllEnvs();
  git.mockReset();
});

describe("profile app version", () => {
  it("uses the built commit in production without consulting the current checkout", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("APP_BUILD_COMMIT", "123abcd");
    expect(await getAppVersion()).toEqual({ environment: "production", commit: "123abcd", modified: false });
    expect(git).not.toHaveBeenCalled();
  });

  it("detects local changes and picks up a new commit without a dev server restart", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const status = (stdout: string) => git.mockImplementationOnce((_cmd, _args, _options, callback) => {
      callback(null, { stdout });
    });
    status("# branch.oid 123abcd123456789\n# branch.head main\n? src/new.ts\n");
    status("# branch.oid 456def0123456789\n# branch.head main\n");
    expect(await getAppVersion()).toEqual({ environment: "development", commit: "123abcd", modified: true });
    expect(await getAppVersion()).toEqual({ environment: "development", commit: "456def0", modified: false });
  });

  it("keeps the profile available without Git", async () => {
    vi.stubEnv("NODE_ENV", "development");
    git.mockImplementationOnce((_cmd, _args, _options, callback) => callback(new Error("Git unavailable")));
    expect(await getAppVersion()).toEqual({ environment: "development", commit: null, modified: false });
  });
});
