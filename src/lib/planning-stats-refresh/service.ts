import { DemandPlanningService } from "@/lib/demand-planning/service";
import {
  PlanningStatsRefreshRepository,
  type PlanningStatsRefreshPayload,
  type PlanningStatsRefreshRequestContext,
} from "@/lib/planning-stats-refresh/repository";
import { SalesHoldService, type SalesHoldEvaluationResult } from "@/lib/sales-hold/service";
import {
  WorkbenchSalesRatePushService,
  type WorkbenchSalesRatePushResult,
} from "@/lib/workbench-sales-rate-push/service";
import { WorkbenchStockService, type StockComparisonResult } from "@/lib/workbench-stock/service";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const scheduledJobs = new Set<string>();

async function execute(jobId: string): Promise<void> {
  const job = await PlanningStatsRefreshRepository.markRunning(jobId);
  if (!job) return;

  // Containers are not sent to Workbench from here any more (2026-12-16):
  // each container save sends its own container, in ContainerPlanningService.
  // Jobs recorded before that carry the push's outcome as `result.workbench`.
  try {
    const result = await DemandPlanningService.refreshStats(job.payload);
    if (!result) throw new Error("No database connection available");
    // Daily judgement of the sales hold on Fixed Size SKUs, from the stats
    // just written and before the rates go out, so Workbench gets the held
    // values. A failure leaves yesterday's holds in place and does not fail
    // the job.
    const salesHold = await SalesHoldService.evaluate({ salesWindowWeights: job.payload.salesWindowWeights })
      .catch((error: unknown): SalesHoldEvaluationResult | { error: string } => ({ error: errorMessage(error) }));
    // The sales rates are read from the stats this refresh just wrote, so that
    // push runs after it, and not at all when the refresh failed: the rates in
    // Workbench then stay as the last good Sync left them. It cannot fail the job.
    const workbenchSalesRates = await WorkbenchSalesRatePushService.push({
      requestId: job.correlation_id,
      salesWindowWeights: job.payload.salesWindowWeights,
    }).catch((error: unknown): WorkbenchSalesRatePushResult => ({
      status: "skipped",
      reason: `Workbench sales rate push crashed: ${errorMessage(error)}`,
    }));
    // The feed's stock set against Workbench's, recorded only: the refresh
    // above still wrote the feed's stock (workbench-stock/service.ts). It
    // cannot fail the job.
    const stockComparison = await WorkbenchStockService.compareWithFeed()
      .catch((error: unknown): StockComparisonResult => ({ status: "failed", error: errorMessage(error) }));
    await PlanningStatsRefreshRepository.markSucceeded(jobId, {
      ...result,
      salesHold,
      workbenchSalesRates,
      stockComparison,
    });
  } catch (error: unknown) {
    await PlanningStatsRefreshRepository.markFailed(jobId, errorMessage(error));
  }
}

function schedule(jobId: string): void {
  if (scheduledJobs.has(jobId)) return;
  scheduledJobs.add(jobId);
  setImmediate(() => {
    void execute(jobId).finally(() => scheduledJobs.delete(jobId));
  });
}

export const PlanningStatsRefreshService = {
  listJobs(options: { limit: number; offset: number; status?: "queued" | "running" | "succeeded" | "failed" }) {
    return PlanningStatsRefreshRepository.listJobs(options);
  },

  async queue(payload: PlanningStatsRefreshPayload, context: PlanningStatsRefreshRequestContext) {
    const queued = await PlanningStatsRefreshRepository.queueJob(payload, context);
    if (queued.job.status === "queued") schedule(queued.job.id);
    return queued;
  },

  getJob(id: string) {
    return PlanningStatsRefreshRepository.getJob(id);
  },
};
