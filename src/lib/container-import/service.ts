/**
 * Business logic + process orchestration for the Container Import feature:
 * spawns `scripts/import-containers-from-sheet.ts` (a standalone CLI tool —
 * intentionally left as-is, not folded into a repository, since it's a
 * separate process, not code this module calls into directly) and fans its
 * stdout/stderr out to SSE subscribers.
 *
 * No repository module exists for this domain: the only DB write from web
 * app code is the completion audit-log entry below; the actual
 * fc_containers/fc_container_items/fc_products upserts happen inside the
 * spawned script's own connection, outside this process's request lifecycle.
 *
 * The activeRun singleton (single-process deployments only) and its log
 * buffer/subscriber-fanout live here instead of in the route module, but the
 * behavior is unchanged from the original route-level implementation.
 */

import { spawn, ChildProcess } from "child_process";
import * as path from "path";
import { logAudit } from "@/lib/audit";
import { invalidatePlanningDashboardCache } from "@/lib/planning/dashboard-cache";
import { ContainerImportRepository } from "@/lib/container-import/repository";
import { WorkbenchContainerPushService } from "@/lib/workbench-container-push/service";
import { WorkbenchContainerPullRepository } from "@/lib/workbench-container-pull/repository";

export type LogEntry = { line: string; isError?: boolean };
export type RunPayload = LogEntry | { done: true; exitCode: number; cancelled?: boolean };

interface ActiveRun {
  startedAt: string;
  url: string;
  dryRun: boolean;
  log: RunPayload[];
  done: boolean;
  cancelled: boolean;
  exitCode: number | null;
  child: ChildProcess | null;
  subscribers: Set<(ev: RunPayload) => void>;
}

export interface RunStatusSnapshot {
  status: "idle" | "running" | "done" | "cancelled";
  startedAt?: string;
  url?: string;
  dryRun?: boolean;
  exitCode?: number | null;
  log?: RunPayload[];
}

export interface StartRunInput {
  url: string;
  tab?: string;
  dryRun: boolean;
  forceDownload: boolean;
}

export type StartRunResult =
  | { conflict: true; startedAt: string }
  | { conflict: false; stream: ReadableStream };

type Who = { userId: string | null; userName: string | null; userEmail: string | null };

const SSE_HEADERS = {
  "Content-Type": "text/event-stream",
  "Cache-Control": "no-cache",
  "Connection": "keep-alive",
  "X-Accel-Buffering": "no",
} as const;

let activeRun: ActiveRun | null = null;

function emit(run: ActiveRun, payload: RunPayload) {
  run.log.push(payload);
  for (const sub of run.subscribers) {
    try { sub(payload); } catch { /* subscriber already gone */ }
  }
  if ("done" in payload) {
    run.done = true;
    run.exitCode = payload.exitCode;
    run.subscribers.clear();
  }
}

function makeSseStream(run: ActiveRun): ReadableStream {
  const encoder = new TextEncoder();
  let cleanup: (() => void) | null = null;

  return new ReadableStream({
    start(controller) {
      const send = (payload: RunPayload) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          if ("done" in payload) { cleanup?.(); controller.close(); }
        } catch { cleanup?.(); }
      };

      // Replay buffered log first
      for (const entry of run.log) {
        try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(entry)}\n\n`)); }
        catch { return; }
      }

      if (run.done) { controller.close(); return; }

      run.subscribers.add(send);
      cleanup = () => run.subscribers.delete(send);
    },
    cancel() { cleanup?.(); },
  });
}

/** Never throws: the import itself has succeeded, and what Workbench took is a line in its log. */
async function sendImportedContainers(run: ActiveRun): Promise<void> {
  emit(run, { line: "Sending containers to Workbench..." });
  try {
    const result = await WorkbenchContainerPushService.push();
    if (result.status === "skipped") {
      emit(run, { line: `Workbench: not sent (${result.reason})`, isError: true });
      return;
    }
    emit(run, {
      line: `Workbench: ${result.created} new, ${result.updated} updated, ${result.unchanged} unchanged, `
        + `${result.failed} failed, ${result.skipped} not sent`,
      ...(result.failed > 0 ? { isError: true } : {}),
    });
    for (const [reason, count] of Object.entries(result.skipReasons)) {
      emit(run, { line: `Workbench: ${count} not sent: ${reason}` });
    }
    for (const failed of result.failedContainers ?? []) {
      const missing = failed.missingSkuCount > 0 ? [`${failed.missingSkuCount} SKUs Workbench does not have`] : [];
      emit(run, { line: `Workbench: ${failed.containerNumber} failed: ${[...missing, ...failed.problems].join("; ")}`, isError: true });
    }
    for (const error of result.errors) emit(run, { line: `Workbench: ${error}`, isError: true });
  } catch (error) {
    emit(run, { line: `Workbench: ${error instanceof Error ? error.message : String(error)}`, isError: true });
  }
  // The script wrote DP before Workbench was asked. A container Workbench
  // took is read back as Workbench holds it anyway; one it refused, or that
  // could not be sent, would stay on the sheet's values here alone, and the
  // pull would never look at it: Workbench's `updatedAt` has not moved. So
  // every linked container is read again when a screen next opens.
  try {
    await WorkbenchContainerPullRepository.readAllAgain();
    emit(run, { line: "Workbench: a container Workbench did not take goes back to what Workbench holds when a container screen is next opened." });
  } catch (error) {
    emit(run, { line: `Workbench: could not mark the containers to be read again: ${error instanceof Error ? error.message : String(error)}`, isError: true });
  }
}

function startImportJob(run: ActiveRun, tab: string | undefined, forceDownload: boolean, who: Who) {
  // Spawn the current Node binary with the local tsx CLI directly — spawning
  // "npx" fails with ENOENT on Windows (it's npx.cmd there) and on any machine
  // where the server process's PATH lacks npm's bin dir.
  const tsxCli = path.join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs");
  const args = [tsxCli, "scripts/import-containers-from-sheet.ts", run.url];
  if (tab?.trim()) args.push("--tab", tab.trim());
  if (run.dryRun) args.push("--dry-run");
  if (forceDownload) args.push("--force-download");

  const child = spawn(process.execPath, args, {
    cwd: process.cwd(),
    env: process.env as NodeJS.ProcessEnv,
    shell: false,
  });
  run.child = child;

  function sendLine(text: string, isError = false) {
    for (const line of text.split("\n")) {
      if (line.trim() === "") continue;
      emit(run, { line: isError ? `[stderr] ${line}` : line, ...(isError ? { isError: true } : {}) });
    }
  }

  child.stdout.on("data", (chunk: Buffer) => sendLine(chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => sendLine(chunk.toString(), true));

  child.on("error", (err) => {
    emit(run, { line: `[error] ${err.message}`, isError: true });
    emit(run, { done: true, exitCode: 1 });
    void logAudit({
      entityType: "container_import",
      entityId: run.startedAt,
      entityLabel: run.url,
      userId: who.userId,
      userName: who.userName,
      userEmail: who.userEmail,
      action: "create",
      after: { tab, dryRun: run.dryRun, forceDownload, exitCode: 1, cancelled: false, error: err.message },
    });
  });

  child.on("close", (code) => {
    if (run.cancelled) return;
    const imported = code === 0 && !run.dryRun;
    if (imported) void invalidatePlanningDashboardCache();
    if (imported && WorkbenchContainerPushService.isConfigured()) {
      // The script writes the container tables itself, past
      // ContainerPlanningService, so nothing has sent these containers to
      // Workbench. Send every sendable one before the run is reported done.
      void sendImportedContainers(run).finally(() => {
        if (!run.done) emit(run, { done: true, exitCode: 0 });
      });
    } else {
      emit(run, { done: true, exitCode: code ?? 1 });
    }
    void logAudit({
      entityType: "container_import",
      entityId: run.startedAt,
      entityLabel: run.url,
      userId: who.userId,
      userName: who.userName,
      userEmail: who.userEmail,
      action: "create",
      after: { tab, dryRun: run.dryRun, forceDownload, exitCode: code ?? 1, cancelled: false },
    });
  });
}

export const ContainerImportService = {
  getStatus(): RunStatusSnapshot {
    if (!activeRun) return { status: "idle" };
    return {
      status: activeRun.done ? (activeRun.cancelled ? "cancelled" : "done") : "running",
      startedAt: activeRun.startedAt,
      url: activeRun.url,
      dryRun: activeRun.dryRun,
      exitCode: activeRun.exitCode,
      log: activeRun.log,
    };
  },

  subscribeStream(): ReadableStream {
    if (!activeRun) {
      const encoder = new TextEncoder();
      return new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ done: true, exitCode: 0 })}\n\n`));
          controller.close();
        },
      });
    }
    return makeSseStream(activeRun);
  },

  startRun(input: StartRunInput, who: Who): StartRunResult {
    if (activeRun && !activeRun.done) {
      return { conflict: true, startedAt: activeRun.startedAt };
    }

    const run: ActiveRun = {
      startedAt: new Date().toISOString(),
      url: input.url,
      dryRun: input.dryRun,
      log: [],
      done: false,
      cancelled: false,
      exitCode: null,
      child: null,
      subscribers: new Set(),
    };
    activeRun = run;

    startImportJob(run, input.tab, input.forceDownload, who);

    // Return SSE stream with sync start (no async — more reliable for Next.js streaming)
    const encoder = new TextEncoder();
    let cleanup: (() => void) | null = null;

    const stream = new ReadableStream({
      start(controller) {
        const send = (payload: RunPayload) => {
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
            if ("done" in payload) { cleanup?.(); controller.close(); }
          } catch { cleanup?.(); }
        };
        run.subscribers.add(send);
        cleanup = () => run.subscribers.delete(send);
      },
      cancel() { cleanup?.(); },
    });

    return { conflict: false, stream };
  },

  cancelRun(): { ok: true } | { notFound: true } {
    if (!activeRun || activeRun.done) {
      return { notFound: true };
    }

    activeRun.cancelled = true;
    activeRun.child?.kill("SIGTERM");
    emit(activeRun, { done: true, exitCode: 130, cancelled: true });

    return { ok: true };
  },

  async rollbackLatest(who: Who): Promise<
    | { conflict: true }
    | { conflict: false; refused: string }
    | {
        conflict: false;
        dateSuffix: string;
        tables: Array<{ sourceTable: string; tableName: string; rowCount: number }>;
      }
  > {
    if (activeRun && !activeRun.done) return { conflict: true };
    // The backup holds DP's tables alone. Restoring it would leave Workbench
    // on what the import sent, and the next read from Workbench would put
    // that straight back here, with the containers' Workbench links set back
    // to the day of the backup on top.
    if (WorkbenchContainerPushService.isConfigured()) {
      return {
        conflict: false,
        refused: "Rollback is off while containers are saved in Workbench: it would restore Demand Pilot's tables alone, and Workbench's values would come straight back. Correct the containers in Workbench, or import a corrected sheet.",
      };
    }
    const restored = await ContainerImportRepository.restoreLatestBackupSet();
    await invalidatePlanningDashboardCache();
    const restoredRows = Object.fromEntries(
      restored.tables.map((table) => [table.sourceTable, table.rowCount]),
    );
    await logAudit({
      entityType: "container_import",
      entityId: restored.dateSuffix,
      entityLabel: `Container import backup ${restored.dateSuffix}`,
      userId: who.userId,
      userName: who.userName,
      userEmail: who.userEmail,
      action: "update",
      before: { sources: restored.tables.map((table) => table.tableName) },
      after: { restoredRows },
    });
    return { conflict: false, ...restored };
  },
};

export { SSE_HEADERS };
