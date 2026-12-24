import { beforeEach, describe, expect, it, vi } from "vitest";

const feedMock = vi.fn();
const workbenchMock = vi.fn();
const notCountedMock = vi.fn();
const asOfMock = vi.fn();

vi.mock("@/lib/demand-planning/repository", () => ({
  DemandPlanningRepository: { getInventoryByWarehouse: feedMock },
}));
vi.mock("@/lib/workbench-stock/repository", () => ({
  WorkbenchStockRepository: {
    getStockByWarehouse: workbenchMock,
    getWarehousesNotCounted: notCountedMock,
    getStockByWarehouseAsOf: asOfMock,
  },
}));

const { WorkbenchStockService, configuredStockSource } = await import("@/lib/workbench-stock/service");

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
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

describe("configuredStockSource", () => {
  it("is Workbench unless the env says the feed", () => {
    expect(configuredStockSource()).toBe("workbench");
    vi.stubEnv("STOCK_SOURCE", " Feed ");
    expect(configuredStockSource()).toBe("feed");
    vi.stubEnv("STOCK_SOURCE", "something");
    expect(configuredStockSource()).toBe("workbench");
  });
});

describe("WorkbenchStockService.readForSync", () => {
  it("reads Workbench's stock and not the feed", async () => {
    workbenchMock.mockResolvedValue([{ master_sku: "CC-A", total_stock: 6 }]);
    expect(await WorkbenchStockService.readForSync()).toEqual({
      source: "workbench",
      rows: [{ master_sku: "CC-A", total_stock: 6 }],
    });
    expect(feedMock).not.toHaveBeenCalled();
  });

  it("reads the feed when the env says so", async () => {
    vi.stubEnv("STOCK_SOURCE", "feed");
    feedMock.mockResolvedValue([{ master_sku: "CC-A", total_stock: 5 }]);
    expect(await WorkbenchStockService.readForSync()).toEqual({
      source: "feed",
      rows: [{ master_sku: "CC-A", total_stock: 5 }],
    });
    expect(workbenchMock).not.toHaveBeenCalled();
  });

  it("is null without a lookup connection, from either source", async () => {
    workbenchMock.mockResolvedValue(null);
    expect(await WorkbenchStockService.readForSync()).toBeNull();
    vi.stubEnv("STOCK_SOURCE", "feed");
    feedMock.mockResolvedValue(null);
    expect(await WorkbenchStockService.readForSync()).toBeNull();
  });

  it("keeps the stock, without falling back to the feed, when Workbench returns nothing or fails", async () => {
    workbenchMock.mockResolvedValue([]);
    expect(await WorkbenchStockService.readForSync()).toEqual({ source: "kept", rows: [], reason: "Workbench returned no stock" });
    workbenchMock.mockRejectedValue(new Error("canceling statement due to statement timeout"));
    expect(await WorkbenchStockService.readForSync()).toEqual({
      source: "kept",
      rows: [],
      reason: "canceling statement due to statement timeout",
    });
    expect(feedMock).not.toHaveBeenCalled();
  });
});

describe("WorkbenchStockService.readAsOf", () => {
  it("reads the day's snapshot", async () => {
    asOfMock.mockResolvedValue([{ master_sku: "CC-A", total_stock: 3 }]);
    expect(await WorkbenchStockService.readAsOf("2026-12-10")).toEqual([{ master_sku: "CC-A", total_stock: 3 }]);
    expect(asOfMock).toHaveBeenCalledWith("2026-12-10");
  });

  it("does not ask for a day before the first snapshot", async () => {
    expect(await WorkbenchStockService.readAsOf("2026-12-01")).toBeNull();
    expect(asOfMock).not.toHaveBeenCalled();
    asOfMock.mockResolvedValue([{ master_sku: "CC-A" }]);
    expect(await WorkbenchStockService.readAsOf("2026-12-02")).toEqual([{ master_sku: "CC-A" }]);
  });

  it("is null for a day with no snapshot, without a connection, and when the read fails", async () => {
    asOfMock.mockResolvedValue([]);
    expect(await WorkbenchStockService.readAsOf("2026-12-10")).toBeNull();
    asOfMock.mockResolvedValue(null);
    expect(await WorkbenchStockService.readAsOf("2026-12-10")).toBeNull();
    asOfMock.mockRejectedValue(new Error("statement timeout"));
    expect(await WorkbenchStockService.readAsOf("2026-12-10")).toBeNull();
  });

  it("is null when the env says the feed", async () => {
    vi.stubEnv("STOCK_SOURCE", "feed");
    expect(await WorkbenchStockService.readAsOf("2026-12-10")).toBeNull();
    expect(asOfMock).not.toHaveBeenCalled();
  });
});
