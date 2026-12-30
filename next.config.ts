/**
 * Code Guide:
 * Framework-level Next.js configuration.
 * Build and runtime options that affect the whole app are defined here.
 */

import { execFileSync } from "node:child_process";
import type { NextConfig } from "next";
import { PHASE_PRODUCTION_BUILD } from "next/constants";

const basePath = normalizeBasePath(process.env.NEXT_PUBLIC_BASE_PATH ?? "");

// Freeze the revision in the bundle. The server checkout can move on to
// the next deploy while the previous build is still serving requests.
function buildCommit(): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8", timeout: 3000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
    }).trim().slice(0, 7);
  } catch {
    return "";
  }
}

const nextConfig = (phase: string): NextConfig => ({
  basePath,
  env: phase === PHASE_PRODUCTION_BUILD ? { APP_BUILD_COMMIT: buildCommit() } : {},
});

export default nextConfig;

function normalizeBasePath(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed || trimmed === "/") return undefined;
  const withLeadingSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLeadingSlash.replace(/\/+$/, "");
}
