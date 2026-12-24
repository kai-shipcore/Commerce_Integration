import { describe, it, expect, vi, beforeEach } from "vitest";

const queryMock = vi.fn();

vi.mock("@/lib/db/primary-db", () => ({ getPrimaryPool: vi.fn(() => ({ query: queryMock })) }));

const { InventoryManagementRepository } = await import("@/lib/inventory-management/repository");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("InventoryManagementRepository.getStockBySkuAndWarehouse", () => {
  it("returns the stock the last Sync wrote, with when it wrote it", async () => {
    const rows = [{ master_sku: "CA-SC-10-F-10-BK-1TO", warehouse: "Fullerton", on_hand: 9, available: 7 }];
    queryMock
      .mockResolvedValueOnce({ rows })
      .mockResolvedValueOnce({ rows: [{ synced_at: new Date("2026-12-24T01:04:32.069Z") }] });

    expect(await InventoryManagementRepository.getStockBySkuAndWarehouse()).toEqual({
      rows,
      syncedAt: "2026-12-24T01:04:32.069Z",
    });
  });

  it("reads fc_stats, one row per warehouse column, and leaves out the empty ones", async () => {
    queryMock.mockResolvedValue({ rows: [] });

    await InventoryManagementRepository.getStockBySkuAndWarehouse();

    const sql = String(queryMock.mock.calls[0][0]);
    expect(sql).toContain("FROM shipcore.fc_stats s");
    expect(sql).toContain("('Fullerton', COALESCE(s.fullerton_stock, 0), COALESCE(s.fullerton_available_stock, 0))");
    expect(sql).toContain("('TTM Group Jefferson', COALESCE(s.ttm_jeff_stock, 0), COALESCE(s.ttm_jeff_available_stock, 0))");
    expect(sql).toContain("WHERE on_hand <> 0 OR available <> 0");
    expect(sql).not.toContain("coverland_inventory_by_warehouse");
  });

  it("has no Sync time before any Sync has run", async () => {
    queryMock.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ synced_at: null }] });

    expect(await InventoryManagementRepository.getStockBySkuAndWarehouse()).toEqual({ rows: [], syncedAt: null });
  });
});
