import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ResolvedInventoryQuery } from "@/lib/inventory/repository";

const queryMock = vi.fn();
const poolMock = { query: queryMock };

vi.mock("@/lib/db/primary-db", () => ({ getPrimaryPool: vi.fn(() => poolMock) }));

const { InventoryRepository } = await import("@/lib/inventory/repository");

const RESOLVED: ResolvedInventoryQuery = {
  page: 1,
  limit: 20,
  offset: 0,
  exportAll: false,
  search: "",
  warehouse: "",
  groupBy: "warehouse",
  sortBy: "masterSku",
  sortOrder: "asc",
};

beforeEach(() => {
  vi.clearAllMocks();
});

const SUMMARY = { total_rows: "0", total_products: "0", total_warehouses: "0", total_on_hand: "0", total_allocated: "0", total_available: "0", total_backorder: "0" };

describe("InventoryRepository.queryStock", () => {
  it("reads the stock the last Sync wrote, not the ShipHero feed", async () => {
    queryMock.mockResolvedValueOnce({ rows: [SUMMARY] }).mockResolvedValueOnce({ rows: [] });

    await InventoryRepository.queryStock(RESOLVED);

    const [summarySql] = queryMock.mock.calls[0];
    const [rowsSql] = queryMock.mock.calls[1];
    expect(summarySql).toContain("FROM shipcore.fc_stats s");
    expect(rowsSql).toContain("FROM held");
    expect(rowsSql).toContain("(on_hand - available) AS allocated");
    expect(summarySql + rowsSql).not.toContain("coverland_inventory_by_warehouse");
  });

  it("maps the resolved sortBy/sortOrder to the correct SQL column and direction", async () => {
    queryMock.mockResolvedValueOnce({ rows: [SUMMARY] }).mockResolvedValueOnce({ rows: [] });

    await InventoryRepository.queryStock({ ...RESOLVED, sortBy: "onHand", sortOrder: "desc" });

    const [rowsSql] = queryMock.mock.calls[1];
    expect(rowsSql).toContain("ORDER BY on_hand DESC");
  });

  it("filters by SKU text and warehouse, and pages", async () => {
    queryMock.mockResolvedValueOnce({ rows: [SUMMARY] }).mockResolvedValueOnce({ rows: [] });

    await InventoryRepository.queryStock({ ...RESOLVED, search: "SC-10", warehouse: "Fullerton", limit: 50, offset: 100 });

    const [summarySql, summaryParams] = queryMock.mock.calls[0];
    const [rowsSql, rowsParams] = queryMock.mock.calls[1];
    expect(summarySql).toContain("WHERE master_sku ILIKE $1 AND warehouse = $2");
    expect(summaryParams).toEqual(["%SC-10%", "Fullerton"]);
    expect(rowsSql).toContain("LIMIT $3 OFFSET $4");
    expect(rowsParams).toEqual(["%SC-10%", "Fullerton", 50, 100]);
  });

  it("shapes warehouse rows and totals, with no back order on a warehouse row", async () => {
    queryMock
      .mockResolvedValueOnce({
        rows: [{ ...SUMMARY, total_rows: "2", total_products: "1", total_warehouses: "2", total_on_hand: "10", total_allocated: "1", total_available: "9", total_backorder: "3" }],
      })
      .mockResolvedValueOnce({
        rows: [{ master_sku: "SKU-1", on_hand: 5, allocated: 1, available: 4, backorder: null, warehouse: "Fullerton", created_at: null }],
      });

    const result = await InventoryRepository.queryStock(RESOLVED);

    expect(result.rows).toEqual([
      { masterSku: "SKU-1", onHand: 5, allocated: 1, available: 4, backorder: null, warehouse: "Fullerton", warehouseCount: undefined, createdAt: null },
    ]);
    expect(result.totalRows).toBe(2);
    expect(result.warehouses).toEqual(["Fullerton", "Canary", "Dream Trans", "Linkone", "TTM Group", "TTM Group Jefferson"]);
    expect(result.totals).toEqual({ onHand: 10, allocated: 1, available: 9, backorder: 3 });
  });

  it("shapes product rows with the SKU's back order and the Sync time", async () => {
    queryMock
      .mockResolvedValueOnce({ rows: [{ ...SUMMARY, total_products: "1" }] })
      .mockResolvedValueOnce({
        rows: [{ master_sku: "SKU-1", on_hand: 0, allocated: 0, available: 0, backorder: 7, warehouse_count: 0, created_at: new Date("2026-12-24T01:04:32.069Z") }],
      });

    const result = await InventoryRepository.queryStock({ ...RESOLVED, groupBy: "product" });

    expect(String(queryMock.mock.calls[1][0])).toContain("FROM products");
    expect(result.rows).toEqual([
      { masterSku: "SKU-1", onHand: 0, allocated: 0, available: 0, backorder: 7, warehouse: null, warehouseCount: 0, createdAt: "2026-12-24T01:04:32.069Z" },
    ]);
  });
});
