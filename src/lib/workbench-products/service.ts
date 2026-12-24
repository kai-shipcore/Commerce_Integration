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
 * - **Written when it is changed here** (`send`, from SKU Master's edit,
 *   deactivate and Excel import): Workbench first, then `fc_products`. Left
 *   unsent, the next Sync would put Workbench's status back over the edit.
 * - **CBM, MOQ and order multiple are Workbench's too** (Taeho, 2026-12-24):
 *   the same `apply` writes them onto `fc_products`, and a changed CBM onto the
 *   SKU's container lines. They are edited in Workbench, not here: Demand
 *   Pilot's screens show them and no longer change them. A figure Workbench has
 *   not entered leaves the one here.
 */

import { ServiceUnavailableError, ValidationError } from "@/lib/errors";
import { workbenchStatusFor } from "@/lib/planning/workbench-product-status";
import { SkuMasterRepository } from "@/lib/sku-master/repository";
import { WorkbenchApiError, workbenchConfig, workbenchRequest } from "@/lib/workbench/client";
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

  /**
   * Gives Workbench the status a SKU is about to have here. Call it before the
   * write to `fc_products`; a refusal throws and nothing is saved.
   */
  async send(
    masterSku: string,
    status: "active" | "inactive",
    salesStatus: string | null | undefined,
    actor: string | null,
  ): Promise<void> {
    const config = workbenchConfig();
    if (!config) return;
    const product = await WorkbenchProductRepository.findBySku(masterSku);
    if (product === undefined) return;
    if (product === null) {
      // Nothing to tell Workbench: the Sync keeps such a SKU Inactive.
      if (status === "inactive") return;
      throw new ValidationError(
        `${masterSku} is not a master product in Workbench. Register it there first: Demand Pilot lists Workbench's master products, and the next Sync would set this SKU Inactive again.`,
      );
    }

    const target = workbenchStatusFor(status, salesStatus);
    const body: Record<string, string> = {};
    if (product.productionStatus !== target.productionStatus) body.productionStatus = target.productionStatus;
    if (product.salesStatus !== target.salesStatus) body.salesStatus = target.salesStatus;
    if (Object.keys(body).length === 0) return;
    body.reason = `Changed in Demand Pilot SKU Master${actor ? ` by ${actor}` : ""}`.slice(0, 500);

    try {
      await workbenchRequest(config, "POST", `/api/v1/master-products/${product.id}/change-status`, { body });
    } catch (error) {
      if (error instanceof WorkbenchApiError && error.status >= 400 && error.status < 500 && error.status !== 401 && error.status !== 403) {
        throw new ValidationError(`Workbench did not take the status of ${masterSku}: ${error.apiMessage ?? error.message}`);
      }
      throw new ServiceUnavailableError(
        `The status of ${masterSku} could not be saved to Workbench: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  },
};
