import { beforeEach, describe, expect, it, vi } from "vitest";

const queryMock = vi.fn();
const releaseMock = vi.fn();
const getLookupPoolMock = vi.fn();

vi.mock("@/lib/db/supabase-lookup", () => ({ getLookupPool: getLookupPoolMock }));

const { WorkbenchStockRepository } = await import("@/lib/workbench-stock/repository");

beforeEach(() => {
  vi.clearAllMocks();
  queryMock.mockResolvedValue({ rows: [] });
  getLookupPoolMock.mockReturnValue({ connect: async () => ({ query: queryMock, release: releaseMock }) });
});

const statements = () => queryMock.mock.calls.map((call) => String(call[0]));

describe("WorkbenchStockRepository.getStockByWarehouse", () => {
  it("returns null without a lookup connection", async () => {
    getLookupPoolMock.mockReturnValue(null);
    expect(await WorkbenchStockRepository.getStockByWarehouse()).toBeNull();
  });

  it("reads in a read-only transaction with a statement timeout, and gives the connection back", async () => {
    queryMock.mockImplementation(async (sql: string) =>
      sql.includes("inventory_view") ? { rows: [{ master_sku: "CC-A", total_stock: 3 }] } : { rows: [] });

    expect(await WorkbenchStockRepository.getStockByWarehouse()).toEqual([{ master_sku: "CC-A", total_stock: 3 }]);

    const sql = statements();
    expect(sql[0]).toBe("BEGIN");
    expect(sql[1]).toBe("SET LOCAL statement_timeout = 60000");
    expect(sql[sql.length - 1]).toBe("ROLLBACK");
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });

  it("counts on hand less unsellable, leaves out hand-entered warehouses, and takes back order from the mirror", async () => {
    await WorkbenchStockRepository.getStockByWarehouse();
    const sql = statements()[2];
    expect(sql).toContain("GREATEST(COALESCE(i.on_hand, 0) - COALESCE(i.unsellable, 0), 0) AS stock");
    expect(sql).toContain("WHERE NOT w.is_manually_managed");
    expect(sql).toContain("workbench_platform_mirror.shiphero_warehouse_product_view");
    expect(sql).toContain("e.mapping_status = 'MAPPED'");
    expect(sql).toContain("ew.mapping_status = 'MAPPED'");
    expect(sql).toContain("-SUM(COALESCE(backorder, 0))::int AS back");
  });

  it("matches the stock columns to Workbench's warehouse names", async () => {
    await WorkbenchStockRepository.getStockByWarehouse();
    const sql = statements()[2];
    expect(sql).toContain("WHEN wh IN ('fullertonprimary', 'canary', 'dreamtrans', 'linkone') THEN stock ELSE 0 END)::int AS west_stock");
    expect(sql).toContain("WHEN wh IN ('ttmgroupeast', 'ttmgroupjefferson') THEN stock ELSE 0 END)::int AS east_stock");
    expect(sql).toContain("WHEN wh IN ('ttmgroupeast') THEN available ELSE 0 END)::int AS ttm_available_stock");
  });

  it("gives the connection back when the read fails", async () => {
    queryMock.mockImplementation(async (sql: string) => {
      if (sql.includes("inventory_view")) throw new Error("timeout");
      return { rows: [] };
    });
    await expect(WorkbenchStockRepository.getStockByWarehouse()).rejects.toThrow("timeout");
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });
});

describe("WorkbenchStockRepository.getWarehousesNotCounted", () => {
  it("lists warehouses with stock that are none of the stock columns", async () => {
    queryMock.mockImplementation(async (sql: string) =>
      sql.includes("GROUP BY w.name") ? { rows: [{ warehouse: "New Place", on_hand: 9 }] } : { rows: [] });
    expect(await WorkbenchStockRepository.getWarehousesNotCounted()).toEqual([{ warehouse: "New Place", on_hand: 9 }]);
    expect(statements()[2]).toContain("NOT IN ('fullertonprimary', 'canary', 'dreamtrans', 'linkone', 'ttmgroupeast', 'ttmgroupjefferson')");
  });

  it("is empty without a lookup connection", async () => {
    getLookupPoolMock.mockReturnValue(null);
    expect(await WorkbenchStockRepository.getWarehousesNotCounted()).toEqual([]);
  });
});

describe("WorkbenchStockRepository.getStockByWarehouseAsOf", () => {
  it("reads one day of the daily snapshot, under the product's current SKU, with no back order", async () => {
    await WorkbenchStockRepository.getStockByWarehouseAsOf("2026-12-10");
    const [sql, params] = queryMock.mock.calls[2];
    expect(params).toEqual(["2026-12-10"]);
    expect(sql).toContain("FROM workbench_public.inventory_daily_snapshot_view i");
    expect(sql).toContain("AND i.snapshot_date = $1::date");
    expect(sql).toContain("JOIN workbench_public.master_product_view mp ON mp.id = i.master_product_id");
    expect(sql).toContain("mp.sku AS master_sku");
    expect(sql).toContain("WHERE NOT w.is_manually_managed");
    expect(sql).toContain("GREATEST(COALESCE(i.on_hand, 0) - COALESCE(i.unsellable, 0), 0) AS stock");
    expect(sql).not.toContain("shiphero_warehouse_product_view");
    expect(sql).toContain("THEN available ELSE 0 END)::int AS fullerton_available_stock");
  });

  it("returns null without a lookup connection", async () => {
    getLookupPoolMock.mockReturnValue(null);
    expect(await WorkbenchStockRepository.getStockByWarehouseAsOf("2026-12-10")).toBeNull();
  });
});
