import { describe, expect, it } from "vitest";
import { SYNCED_STOCK_WAREHOUSES, syncedStockByWarehouseSql } from "@/lib/planning/synced-stock";

describe("syncedStockByWarehouseSql", () => {
  it("gives one row per warehouse column of fc_stats", () => {
    const sql = syncedStockByWarehouseSql();
    for (const warehouse of SYNCED_STOCK_WAREHOUSES) {
      expect(sql).toContain(`('${warehouse.name}', COALESCE(s.${warehouse.onHand}, 0), COALESCE(s.${warehouse.available}, 0))`);
    }
    expect(sql).toContain("FROM shipcore.fc_stats s");
  });

  it("gives back order as a positive number: fc_stats keeps it negative", () => {
    expect(syncedStockByWarehouseSql()).toContain("ABS(COALESCE(s.back, 0))::int AS backorder");
  });

  it("names the warehouses as the Inventory Management columns do", () => {
    expect(SYNCED_STOCK_WAREHOUSES.map((warehouse) => warehouse.name)).toEqual([
      "Fullerton", "Canary", "Dream Trans", "Linkone", "TTM Group", "TTM Group Jefferson",
    ]);
  });
});
