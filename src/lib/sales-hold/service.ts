import { DemandPlanningService } from "@/lib/demand-planning/service";
import { invalidatePlanningDashboardCache } from "@/lib/planning/dashboard-cache";
import { planningLocalDateString } from "@/lib/planning/date-utils";
import { evaluateSalesHold, type SalesHoldState } from "@/lib/planning/sales-hold";
import { SalesHoldRepository } from "@/lib/sales-hold/repository";

export interface SalesHoldEvaluationResult {
  /** The planning day (Los Angeles) the judgement is for. */
  date: string;
  /** Fixed Size SKUs on the dashboard. */
  fixedSizeSkus: number;
  /** SKUs judged by this run; 0 when an earlier Sync today already did. */
  judged: number;
  /** SKUs whose T.Avg current is held after this run. */
  held: number;
  /** Holds that began in this run. */
  started: number;
  /** Holds that ended in this run because sales recovered. */
  released: number;
}

/**
 * The daily judgement of the sales hold on Fixed Size SKUs. Part of the
 * Demand Planning Sync job, after the stats refresh and before the sales rate
 * push to Workbench, so the rates sent carry the held values.
 */
export const SalesHoldService = {
  /**
   * @param salesWindowWeights The Sync's own weights, so the calculated value
   *   judged is the one on the dashboard of the person who clicked Sync.
   */
  async evaluate(options: { salesWindowWeights?: unknown } = {}): Promise<SalesHoldEvaluationResult> {
    const date = planningLocalDateString();
    const removed = await SalesHoldRepository.deleteNotFixedSize();
    const result: SalesHoldEvaluationResult = { date, fixedSizeSkus: 0, judged: 0, held: 0, started: 0, released: 0 };

    if ((await SalesHoldRepository.countFixedSizeProducts()) === 0) {
      if (removed > 0) await invalidatePlanningDashboardCache();
      return result;
    }

    // Custom sales: the source the dashboard opens on and the one the sales
    // rate push reads, so the value judged is the value people see.
    const [{ data }, states] = await Promise.all([
      DemandPlanningService.getDashboardData({
        mode: "custom",
        includeContainers: false,
        rawContainers: false,
        includeDrafts: false,
        categoryCodes: null,
        asOf: null,
        salesWeightsParam: options.salesWindowWeights == null ? null : JSON.stringify(options.salesWindowWeights),
      }),
      SalesHoldRepository.findAll(),
    ]);

    const changed: Array<{ masterSku: string; state: SalesHoldState }> = [];
    for (const row of data.rows) {
      if (!row.fixed_size) continue;
      result.fixedSizeSkus += 1;
      const previous = states.get(row.sku) ?? null;
      const next = evaluateSalesHold(previous, {
        date,
        calculated: row.total_avg_curr_calculated ?? row.total_avg_curr_auto ?? row.total_avg_curr,
        // Stock on hand: transit cannot be sold, so a SKU with only transit
        // stock is out of stock.
        stock: (row.total_stock ?? 0) - (row.transit_stock ?? 0),
      });
      if (next.stage !== null) result.held += 1;
      if (next === previous) continue;
      result.judged += 1;
      if (next.stage !== null && (previous?.stage ?? null) === null) result.started += 1;
      if (next.stage === null && previous !== null && previous.stage !== null) result.released += 1;
      changed.push({ masterSku: row.sku, state: next });
    }

    await SalesHoldRepository.save(changed);
    if (changed.length > 0 || removed > 0) await invalidatePlanningDashboardCache();
    return result;
  },
};
