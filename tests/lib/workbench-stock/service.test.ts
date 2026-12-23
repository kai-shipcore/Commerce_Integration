import { beforeEach, describe, expect, it, vi } from "vitest";

const feedMock = vi.fn();
const workbenchMock = vi.fn();
const notCountedMock = vi.fn();

vi.mock("@/lib/demand-planning/repository", () => ({
  DemandPlanningRepository: { getInventoryByWarehouse: feedMock },
}));
vi.mock("@/lib/workbench-stock/repository", () => ({
  WorkbenchStockRepository: { getStockByWarehouse: workbenchMock, getWarehousesNotCounted: notCountedMock },
}));

const { WorkbenchStockService } = await import("@/lib/workbench-stock/service");

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  notCountedMock.mockResolvedValue([]);
});

describe("WorkbenchStockService.compareWithFeed", () => {
  it("compares the two reads and lists the warehouses no column counts", async () => {
    feedMock.mockResolvedValue([{ master_sku: "CC-A", total_stock: 5 }, { master_sku: "OLD", total_stock: 2 }]);
    workbenchMock.mockResolvedValue([{ master_sku: "CC-A", total_stock: 6 }]);
    notCountedMock.mockResolvedValue([{ warehouse: "New Place", on_hand: 9 }]);

    const result = await WorkbenchStockService.compareWithFeed();

    expect(result).toMatchObject({
      status: "compared",
      sharedSkus: 1,
      stockDiffering: 1,
      stockUnits: 1,
      feedOnlyWithStock: 1,
      feedOnlyUnits: 2,
      warehousesNotCounted: [{ warehouse: "New Place", on_hand: 9 }],
    });
  });

  it("is skipped without a lookup connection", async () => {
    feedMock.mockResolvedValue(null);
    workbenchMock.mockResolvedValue(null);
    expect(await WorkbenchStockService.compareWithFeed()).toEqual({ status: "skipped", reason: "No lookup database connection" });
  });

  it("is skipped when Workbench returns nothing, which is a view that could not be read", async () => {
    feedMock.mockResolvedValue([{ master_sku: "CC-A", total_stock: 5 }]);
    workbenchMock.mockResolvedValue([]);
    expect(await WorkbenchStockService.compareWithFeed()).toEqual({ status: "skipped", reason: "Workbench returned no stock" });
    expect(notCountedMock).not.toHaveBeenCalled();
  });

  it("reports a read that failed and does not throw", async () => {
    feedMock.mockResolvedValue([]);
    workbenchMock.mockRejectedValue(new Error("canceling statement due to statement timeout"));
    expect(await WorkbenchStockService.compareWithFeed()).toEqual({
      status: "failed",
      error: "canceling statement due to statement timeout",
    });
  });
});
