import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SalesHoldState } from "@/lib/planning/sales-hold";

const getDashboardDataMock = vi.fn();
const countFixedSizeProductsMock = vi.fn();
const deleteNotFixedSizeMock = vi.fn();
const findAllMock = vi.fn();
const saveMock = vi.fn();
const invalidateMock = vi.fn();

vi.mock("@/lib/demand-planning/service", () => ({
  DemandPlanningService: { getDashboardData: getDashboardDataMock },
}));
vi.mock("@/lib/sales-hold/repository", () => ({
  SalesHoldRepository: {
    countFixedSizeProducts: countFixedSizeProductsMock,
    deleteNotFixedSize: deleteNotFixedSizeMock,
    findAll: findAllMock,
    save: saveMock,
  },
}));
vi.mock("@/lib/planning/dashboard-cache", () => ({ invalidatePlanningDashboardCache: invalidateMock }));
vi.mock("@/lib/planning/date-utils", () => ({ planningLocalDateString: () => "2026-12-02" }));

const { SalesHoldService } = await import("@/lib/sales-hold/service");

const free = (referenceValue: number, evaluatedOn: string): SalesHoldState => ({
  referenceValue, stage: null, heldSince: null, restockedOn: null, evaluatedOn,
});

beforeEach(() => {
  vi.clearAllMocks();
  deleteNotFixedSizeMock.mockResolvedValue(0);
  countFixedSizeProductsMock.mockResolvedValue(3);
  findAllMock.mockResolvedValue(new Map());
  saveMock.mockResolvedValue(undefined);
});

describe("SalesHoldService.evaluate", () => {
  it("does not read the dashboard when no SKU is Fixed Size", async () => {
    countFixedSizeProductsMock.mockResolvedValue(0);
    const result = await SalesHoldService.evaluate();
    expect(result).toMatchObject({ fixedSizeSkus: 0, judged: 0, held: 0 });
    expect(getDashboardDataMock).not.toHaveBeenCalled();
    expect(saveMock).not.toHaveBeenCalled();
  });

  it("judges Fixed Size rows on the calculated value and stock without transit", async () => {
    findAllMock.mockResolvedValue(new Map<string, SalesHoldState>([
      ["SOLD-OUT", free(5, "2026-12-01")],
      ["IN-STOCK", free(5, "2026-12-01")],
      ["RECOVERED", { referenceValue: 5, stage: 0, heldSince: "2026-11-20", restockedOn: null, evaluatedOn: "2026-12-01" }],
    ]));
    getDashboardDataMock.mockResolvedValue({
      data: {
        rows: [
          // Only transit stock left: sold out. The row's auto value already
          // carries a hold and must not be what is judged.
          { sku: "SOLD-OUT", fixed_size: true, total_avg_curr_calculated: 4, total_avg_curr_auto: 5, total_stock: 20, transit_stock: 20 },
          { sku: "IN-STOCK", fixed_size: true, total_avg_curr_calculated: 4, total_avg_curr_auto: 4, total_stock: 9, transit_stock: 0 },
          { sku: "RECOVERED", fixed_size: true, total_avg_curr_calculated: 5.5, total_avg_curr_auto: 5.5, total_stock: 0, transit_stock: 0 },
          { sku: "NOT-FIXED", total_avg_curr_auto: 1, total_stock: 0, transit_stock: 0 },
        ],
      },
    });

    const result = await SalesHoldService.evaluate({ salesWindowWeights: { d7: 1 } });

    expect(getDashboardDataMock).toHaveBeenCalledWith(expect.objectContaining({
      mode: "custom", asOf: null, salesWeightsParam: JSON.stringify({ d7: 1 }),
    }));
    expect(result).toEqual({ date: "2026-12-02", fixedSizeSkus: 3, judged: 3, held: 1, started: 1, released: 1 });
    expect(saveMock).toHaveBeenCalledWith([
      { masterSku: "SOLD-OUT", state: { referenceValue: 5, stage: 0, heldSince: "2026-12-02", restockedOn: null, evaluatedOn: "2026-12-02" } },
      { masterSku: "IN-STOCK", state: free(4, "2026-12-02") },
      { masterSku: "RECOVERED", state: free(5.5, "2026-12-02") },
    ]);
    expect(invalidateMock).toHaveBeenCalledTimes(1);
  });

  it("writes nothing on a second Sync the same day", async () => {
    findAllMock.mockResolvedValue(new Map([
      ["HELD", { referenceValue: 5, stage: 0, heldSince: "2026-12-02", restockedOn: null, evaluatedOn: "2026-12-02" }],
    ]));
    getDashboardDataMock.mockResolvedValue({
      data: { rows: [{ sku: "HELD", fixed_size: true, total_avg_curr_calculated: 1, total_avg_curr_auto: 5, total_stock: 0, transit_stock: 0 }] },
    });

    const result = await SalesHoldService.evaluate();

    expect(result).toMatchObject({ fixedSizeSkus: 1, judged: 0, held: 1, started: 0, released: 0 });
    expect(saveMock).toHaveBeenCalledWith([]);
    expect(invalidateMock).not.toHaveBeenCalled();
  });
});
