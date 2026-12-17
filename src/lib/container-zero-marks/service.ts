import { NotFoundError, ValidationError } from "@/lib/errors";
import { invalidatePlanningDashboardCache } from "@/lib/planning/dashboard-cache";
import { ContainerZeroMarkRepository } from "./repository";

export interface ZeroMarkChange {
  master_sku: string;
  /** true: the cell shows a typed 0. false: the cell is plain again. */
  marked: boolean;
}

/**
 * The 0 a planner types into a Con. Qty cell on Demand Planning, kept so the
 * cell goes on showing it. It is a marker only: the container holds no item
 * for it, so nothing is sent to Workbench and no quantity changes.
 */
export const ContainerZeroMarkService = {
  async save(containerId: number, changes: ZeroMarkChange[], userId: string | null): Promise<{ saved: number }> {
    // The last word on a SKU wins, should one be listed twice.
    const bySku = new Map<string, boolean>();
    for (const change of changes) {
      const sku = change.master_sku.trim().toUpperCase();
      if (!sku) throw new ValidationError("master_sku is required");
      bySku.set(sku, change.marked);
    }
    if (bySku.size === 0) return { saved: 0 };
    if (!(await ContainerZeroMarkRepository.containerExists(containerId))) {
      throw new NotFoundError("Container not found");
    }

    const marked = [...bySku].filter(([, value]) => value).map(([sku]) => sku);
    const cleared = [...bySku].filter(([, value]) => !value).map(([sku]) => sku);
    await ContainerZeroMarkRepository.setMarks(containerId, marked, userId);
    await ContainerZeroMarkRepository.clearMarks(containerId, cleared);
    await invalidatePlanningDashboardCache();
    return { saved: bySku.size };
  },
};
