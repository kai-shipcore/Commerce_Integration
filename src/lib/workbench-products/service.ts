/**
 * Demand Pilot's SKU list and SKU status follow Workbench's master products
 * (Taeho, 2026-12-23; the mapping is in planning/workbench-product-status.ts).
 *
 * - **Read in the Sync** (`apply`, from `DemandPlanningService.refreshStats`
 *   and after SKU Master's Sync Inventory): a master product missing here is
 *   added, each SKU takes Workbench's status, and a SKU Workbench has no
 *   master product for is set Inactive. Nothing is deleted. So a status
 *   changed in Workbench shows after the next Sync.
 * - **The Sync adds no SKU Workbench lacks** (`registered`): sales under such a
 *   code stay in the snapshot and show once the SKU is registered there.
 * - **Not changed here** (Taeho, 2026-12-24): SKU Master shows the two
 *   statuses and its edit, Excel import and deactivate no longer set them. Until
 *   then (from 2026-12-23) a status changed there was sent to Workbench
 *   first (`send`); that is gone, and a status is changed in Workbench.
 * - **CBM, MOQ and order multiple are Workbench's too** (Taeho, 2026-12-24):
 *   the same `apply` writes them onto `fc_products`, and a changed CBM onto the
 *   SKU's container lines. They are edited in Workbench, not here: Demand
 *   Pilot's screens show them and no longer change them. A figure Workbench has
 *   not entered leaves the one here.
 */

import { SkuMasterRepository } from "@/lib/sku-master/repository";
import { WorkbenchProductRepository } from "./repository";

export type WorkbenchProductApplyResult =
  | {
      status: "applied";
      products: number;
      added: number;
      statusChanged: number;
      /** Set Inactive: not a Workbench master product. */
      deactivated: number;
      /** SKUs whose CBM, MOQ or order multiple was set to Workbench's. */
      procurementChanged: number;
      /** Set when the figures could not be read; the SKUs keep the ones they had. */
      procurementError?: string;
      /** Set when no SKU was set Inactive because too many would have been. */
      notDeactivated?: string;
    }
  | { status: "skipped"; reason: string }
  | { status: "failed"; error: string };

/** More Active SKUs than this share missing from Workbench's list is a list cut short, not a clean-up. */
const MAX_DEACTIVATED_SHARE = 0.1;

export const WorkbenchProductService = {
  /** Never throws: a Workbench that cannot be read leaves the SKUs as they are. */
  async apply(): Promise<WorkbenchProductApplyResult> {
    try {
      const products = await WorkbenchProductRepository.list();
      if (products === null) return { status: "skipped", reason: "No lookup database connection" };
      // No products at all is a view that could not be read, not an empty
      // catalogue: setting every SKU Inactive on it would empty the grid.
      if (products.length === 0) return { status: "skipped", reason: "Workbench returned no master products" };

      const skus = products.map((product) => product.sku);
      const { inserted } = await SkuMasterRepository.insertMissingProducts(skus);
      const statusChanged = await WorkbenchProductRepository.applyStatuses(products);
      const procurement = await this.applyProcurement();
      const { others, active } = await WorkbenchProductRepository.countActiveOthers(skus);
      if (others > active * MAX_DEACTIVATED_SHARE) {
        const notDeactivated = `${others} of ${active} Active SKUs are not in Workbench's list: too many to set Inactive in one Sync`;
        console.warn("[workbench-products]", notDeactivated);
        return { status: "applied", products: products.length, added: inserted, statusChanged, deactivated: 0, notDeactivated, ...procurement };
      }
      const deactivated = others === 0 ? 0 : await WorkbenchProductRepository.deactivateOthers(skus);
      return { status: "applied", products: products.length, added: inserted, statusChanged, deactivated, ...procurement };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn("[workbench-products] could not apply Workbench's master products", message);
      return { status: "failed", error: message };
    }
  },

  /**
   * Workbench's CBM, MOQ and order multiple onto the SKUs here. On its own, so
   * that figures that cannot be read leave the statuses applied.
   */
  async applyProcurement(): Promise<{ procurementChanged: number; procurementError?: string }> {
    try {
      const figures = await WorkbenchProductRepository.listProcurement();
      if (!figures) return { procurementChanged: 0 };
      return { procurementChanged: await WorkbenchProductRepository.applyProcurement(figures) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn("[workbench-products] could not apply Workbench's CBM, MOQ and order multiple", message);
      return { procurementChanged: 0, procurementError: message };
    }
  },

  /**
   * The SKUs of the list that are Workbench master products. Every one of them
   * when Workbench cannot be read: a Sync then adds what it found, as before.
   */
  async registered(masterSkus: string[]): Promise<string[]> {
    try {
      const products = await WorkbenchProductRepository.list();
      if (!products || products.length === 0) return masterSkus;
      const known = new Set(products.map((product) => product.sku));
      return masterSkus.filter((sku) => known.has(sku));
    } catch {
      return masterSkus;
    }
  },
};
