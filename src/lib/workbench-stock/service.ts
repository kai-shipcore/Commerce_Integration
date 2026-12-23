/**
 * Demand Pilot's stock is moving from the ShipHero feed in Supabase to
 * Workbench (Taeho, 2026-12-23). This is the first step: every Sync reads
 * both and records how they differ, and changes no number on any screen.
 * The Sync still writes the feed's stock to `fc_stats`.
 *
 * The outcome is the job's `result.stockComparison`, shown in the Sync
 * History detail pane. It never fails the job.
 */

import { DemandPlanningRepository } from "@/lib/demand-planning/repository";
import { compareStock, type StockComparison } from "./comparison";
import { WorkbenchStockRepository } from "./repository";

export type StockComparisonResult =
  | ({ status: "compared"; warehousesNotCounted: { warehouse: string; on_hand: number }[] } & StockComparison)
  | { status: "skipped"; reason: string }
  | { status: "failed"; error: string };

export const WorkbenchStockService = {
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
