/**
 * Demand Pilot's stock is Workbench's (Taeho, 2026-12-23): the Sync writes
 * what `readForSync` returns to `fc_stats`. It was the ShipHero feed in
 * Supabase (`ecommerce_data.coverland_inventory_by_warehouse`).
 *
 * - **The way back** is `STOCK_SOURCE=feed` in the server's env and one Sync.
 *   Unset, or any other value, reads Workbench.
 * - **A Workbench that cannot be read leaves the stock as the last Sync left
 *   it** (`source: "kept"`). It does not fall back to the feed: the two differ
 *   by the SKUs Workbench has no master product for, and a Sync that swapped
 *   sources on a bad read would move those in and out of stock.
 * - **Every Sync still compares the two** (`compareWithFeed`), recorded as the
 *   job's `result.stockComparison` and shown in the Sync History detail pane.
 *   It never fails the job.
 */

import { DemandPlanningRepository } from "@/lib/demand-planning/repository";
import { compareStock, type StockComparison } from "./comparison";
import { WorkbenchStockRepository } from "./repository";

export type StockComparisonResult =
  | ({ status: "compared"; warehousesNotCounted: { warehouse: string; on_hand: number }[] } & StockComparison)
  | { status: "skipped"; reason: string }
  | { status: "failed"; error: string };

export type StockSource = "workbench" | "feed";

/** Where the Sync is set to read stock: Workbench unless the env says the feed. */
export function configuredStockSource(): StockSource {
  return process.env.STOCK_SOURCE?.trim().toLowerCase() === "feed" ? "feed" : "workbench";
}

export type StockForSync =
  | { source: StockSource; rows: Record<string, unknown>[] }
  /** Workbench could not be read: the Sync writes no stock this time. */
  | { source: "kept"; rows: []; reason: string };

/** The first day Workbench kept a daily snapshot of its inventory. */
export const WORKBENCH_SNAPSHOT_FIRST_DAY = "2026-12-02";

export const WorkbenchStockService = {
  /**
   * The stock at the end of a past day, for the As of view, one row per master
   * SKU by warehouse. Null when Workbench cannot answer for that day, and the
   * As of view then reads the old inventory history as before: a day before
   * the first snapshot, a day with no snapshot, a read that failed, or
   * `STOCK_SOURCE=feed`. Never throws.
   */
  async readAsOf(date: string): Promise<Record<string, unknown>[] | null> {
    if (configuredStockSource() === "feed" || date < WORKBENCH_SNAPSHOT_FIRST_DAY) return null;
    try {
      const rows = await WorkbenchStockRepository.getStockByWarehouseAsOf(date);
      return rows && rows.length > 0 ? rows : null;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[workbench-stock] could not read Workbench's stock as of ${date}; reading the inventory history`, reason);
      return null;
    }
  },

  /**
   * The stock the Sync writes, one row per master SKU. Null without a lookup
   * connection, which stops the Sync as it always did.
   */
  async readForSync(): Promise<StockForSync | null> {
    if (configuredStockSource() === "feed") {
      const rows = await DemandPlanningRepository.getInventoryByWarehouse();
      return rows === null ? null : { source: "feed", rows };
    }
    try {
      const rows = await WorkbenchStockRepository.getStockByWarehouse();
      if (rows === null) return null;
      // No rows at all is a view that could not be read, not empty warehouses.
      if (rows.length === 0) return { source: "kept", rows: [], reason: "Workbench returned no stock" };
      return { source: "workbench", rows };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn("[workbench-stock] could not read Workbench's stock; the stock stays as it was", reason);
      return { source: "kept", rows: [], reason };
    }
  },

  /** Never throws: a Workbench that cannot be read is reported, not raised. */
  async compareWithFeed(): Promise<StockComparisonResult> {
    try {
      const [feedRows, workbenchRows] = await Promise.all([
        DemandPlanningRepository.getInventoryByWarehouse(),
        WorkbenchStockRepository.getStockByWarehouse(),
      ]);
      if (feedRows === null || workbenchRows === null) {
        return { status: "skipped", reason: "No lookup database connection" };
      }
      // No rows at all is a view that could not be read, not empty warehouses.
      if (workbenchRows.length === 0) return { status: "skipped", reason: "Workbench returned no stock" };
      const warehousesNotCounted = await WorkbenchStockRepository.getWarehousesNotCounted();
      return { status: "compared", ...compareStock(feedRows, workbenchRows), warehousesNotCounted };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn("[workbench-stock] could not compare the feed's stock with Workbench's", message);
      return { status: "failed", error: message };
    }
  },
};
