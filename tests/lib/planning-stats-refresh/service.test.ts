import { beforeEach, describe, expect, it, vi } from "vitest";

const queueJobMock = vi.fn();
const markRunningMock = vi.fn();
const markSucceededMock = vi.fn();
const markFailedMock = vi.fn();
const getJobMock = vi.fn();
const refreshStatsMock = vi.fn();

vi.mock("@/lib/planning-stats-refresh/repository", () => ({
  PlanningStatsRefreshRepository: {
    queueJob: queueJobMock,
    markRunning: markRunningMock,
    markSucceeded: markSucceededMock,
    markFailed: markFailedMock,
    getJob: getJobMock,
  },
}));
vi.mock("@/lib/demand-planning/service", () => ({
  DemandPlanningService: { refreshStats: refreshStatsMock },
}));
const salesHoldEvaluateMock = vi.fn();
vi.mock("@/lib/sales-hold/service", () => ({
  SalesHoldService: { evaluate: salesHoldEvaluateMock },
}));
const salesRatePushMock = vi.fn();
vi.mock("@/lib/workbench-sales-rate-push/service", () => ({
  WorkbenchSalesRatePushService: { push: salesRatePushMock },
}));
const compareStockMock = vi.fn();
vi.mock("@/lib/workbench-stock/service", () => ({
  WorkbenchStockService: { compareWithFeed: compareStockMock },
}));

const stockComparisonOutcome = { status: "compared", sharedSkus: 2, stockDiffering: 1, stockUnits: 3 };

const salesHoldOutcome = { date: "2026-12-02", fixedSizeSkus: 4, judged: 4, held: 1, started: 1, released: 0 };

const salesRateOutcome = {
  status: "succeeded",
  target: "staging.cowork.coverland.com",
  considered: 2,
  sent: 2,
  changed: 1,
  unknownSkuCount: 0,
  draftSkuCount: 0,
  notSentSkus: [],
  failed: 0,
  errors: [],
  durationMs: 10,
};

const { PlanningStatsRefreshService } = await import("@/lib/planning-stats-refresh/service");

const job = { id: "11111111-1111-4111-8111-111111111111", status: "queued" };
const requestContext = {
  requestedBy: "user-1",
  requestedByEmail: "planner@shipcore.com",
  source: "/forecast/planning/dashboard-ag-grid",
  correlationId: "22222222-2222-4222-8222-222222222222",
};

beforeEach(() => {
  vi.clearAllMocks();
  salesRatePushMock.mockResolvedValue(salesRateOutcome);
  salesHoldEvaluateMock.mockResolvedValue(salesHoldOutcome);
  compareStockMock.mockResolvedValue(stockComparisonOutcome);
});

describe("PlanningStatsRefreshService.queue", () => {
  it("schedules a newly created job on the background runner", async () => {
    queueJobMock.mockResolvedValue({ job, created: true });
    markRunningMock.mockResolvedValue(null);

    await PlanningStatsRefreshService.queue({}, requestContext);

    expect(queueJobMock).toHaveBeenCalledWith({}, requestContext);

    await vi.waitFor(() => expect(markRunningMock).toHaveBeenCalledWith(job.id));
  });

  it("does not schedule duplicate work when a running job is reused", async () => {
    queueJobMock.mockResolvedValue({ job: { ...job, status: "running" }, created: false });

    await PlanningStatsRefreshService.queue({}, requestContext);

    await new Promise((resolve) => setImmediate(resolve));
    expect(markRunningMock).not.toHaveBeenCalled();
  });

  it("runs the refresh and records the result, with the sales rate push, after returning the queued job", async () => {
    const salesWindowWeights = { d90: 0.2 };
    queueJobMock.mockResolvedValue({ job, created: true });
    markRunningMock.mockResolvedValue({
      ...job,
      status: "running",
      payload: { salesWindowWeights },
      correlation_id: requestContext.correlationId,
    });
    const result = { inventoryUpserted: 1, linkSalesUpserted: 2, customSalesUpserted: 3, productsBackfilled: 4 };
    refreshStatsMock.mockResolvedValue(result);

    await PlanningStatsRefreshService.queue({}, requestContext);

    await vi.waitFor(() =>
      expect(markSucceededMock).toHaveBeenCalledWith(job.id, {
        ...result,
        salesHold: salesHoldOutcome,
        workbenchSalesRates: salesRateOutcome,
        stockComparison: stockComparisonOutcome,
      }),
    );
    // Judged before the rates go out, so Workbench gets the held values.
    expect(salesHoldEvaluateMock).toHaveBeenCalledWith({ salesWindowWeights });
    expect(salesHoldEvaluateMock.mock.invocationCallOrder[0]).toBeLessThan(salesRatePushMock.mock.invocationCallOrder[0]);
    expect(salesRatePushMock).toHaveBeenCalledWith({
      requestId: requestContext.correlationId,
      salesWindowWeights,
    });
  });

  it("marks the durable job failed when the background refresh fails", async () => {
    queueJobMock.mockResolvedValue({ job, created: true });
    markRunningMock.mockResolvedValue({ ...job, status: "running", payload: {} });
    refreshStatsMock.mockRejectedValue(new Error("lookup unavailable"));

    await PlanningStatsRefreshService.queue({}, requestContext);

    await vi.waitFor(() =>
      expect(markFailedMock).toHaveBeenCalledWith(job.id, "lookup unavailable"),
    );
    // The rates would come from stats the failed refresh did not write.
    expect(salesRatePushMock).not.toHaveBeenCalled();
    expect(salesHoldEvaluateMock).not.toHaveBeenCalled();
    expect(compareStockMock).not.toHaveBeenCalled();
  });

  it("does not let a crashed stock comparison fail the refresh", async () => {
    queueJobMock.mockResolvedValue({ job, created: true });
    markRunningMock.mockResolvedValue({ ...job, status: "running", payload: {} });
    const result = { inventoryUpserted: 1, linkSalesUpserted: 2, customSalesUpserted: 3, productsBackfilled: 4 };
    refreshStatsMock.mockResolvedValue(result);
    compareStockMock.mockRejectedValue(new Error("boom"));

    await PlanningStatsRefreshService.queue({}, requestContext);

    await vi.waitFor(() =>
      expect(markSucceededMock).toHaveBeenCalledWith(job.id, {
        ...result,
        salesHold: salesHoldOutcome,
        workbenchSalesRates: salesRateOutcome,
        stockComparison: { status: "failed", error: "boom" },
      }),
    );
    expect(markFailedMock).not.toHaveBeenCalled();
  });

  it("does not let a crashed sales hold judgement fail the refresh or stop the rate push", async () => {
    queueJobMock.mockResolvedValue({ job, created: true });
    markRunningMock.mockResolvedValue({ ...job, status: "running", payload: {} });
    const result = { inventoryUpserted: 1, linkSalesUpserted: 2, customSalesUpserted: 3, productsBackfilled: 4 };
    refreshStatsMock.mockResolvedValue(result);
    salesHoldEvaluateMock.mockRejectedValue(new Error("boom"));

    await PlanningStatsRefreshService.queue({}, requestContext);

    await vi.waitFor(() =>
      expect(markSucceededMock).toHaveBeenCalledWith(job.id, {
        ...result,
        salesHold: { error: "boom" },
        workbenchSalesRates: salesRateOutcome,
        stockComparison: stockComparisonOutcome,
      }),
    );
    expect(markFailedMock).not.toHaveBeenCalled();
  });

  it("does not let a crashed sales rate push fail the refresh", async () => {
    queueJobMock.mockResolvedValue({ job, created: true });
    markRunningMock.mockResolvedValue({ ...job, status: "running", payload: {} });
    const result = { inventoryUpserted: 1, linkSalesUpserted: 2, customSalesUpserted: 3, productsBackfilled: 4 };
    refreshStatsMock.mockResolvedValue(result);
    salesRatePushMock.mockRejectedValue(new Error("boom"));

    await PlanningStatsRefreshService.queue({}, requestContext);

    await vi.waitFor(() =>
      expect(markSucceededMock).toHaveBeenCalledWith(job.id, {
        ...result,
        salesHold: salesHoldOutcome,
        workbenchSalesRates: { status: "skipped", reason: "Workbench sales rate push crashed: boom" },
        stockComparison: stockComparisonOutcome,
      }),
    );
    expect(markFailedMock).not.toHaveBeenCalled();
  });
});
