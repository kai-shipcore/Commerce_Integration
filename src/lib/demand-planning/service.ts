/**
 * Business logic for the Demand Planning domain: assembling the dashboard's
 * per-SKU demand/supply chain projection (getDashboardData) and the "Sync"
 * stats-refresh pipeline (refreshStats).
 *
 * getDashboardData mirrors the original route's logic closely — this is
 * "demand vs supply matching" math (baseline + left-to-right chain
 * projection across containers), not something safe to redesign during a
 * layering pass. refreshStats similarly preserves the original's lack of a
 * DB transaction: each step is independently idempotent/re-runnable, so
 * wrapping it in one transaction would be a behavior change, not a cleanup.
 *
 * The `fc_pinned_rows` reference-row feature (PINNED_ROWS_ENABLED = false)
 * was dead code — always disabled, never reachable — and has been removed
 * rather than carried over into the service layer.
 */

import { getPlanningDashboardCache, setPlanningDashboardCache, invalidatePlanningDashboardCache } from "@/lib/planning/dashboard-cache";
import { addSheetDays, planningLocalDateString } from "@/lib/planning/date-utils";
import {
  currentDailyAverage,
  fivePeriodThirtyDayAverage,
  forecastCategoryCodeForSku,
  inventoryLifeDays,
  sheetBaselineBackorderQty,
  sheetContainerBackorderQty,
  sheetContainerEstimatedSales,
  weightedDailyAverage,
} from "@/lib/planning/forecast-calculations";
import { toFinalMasterSku } from "@/lib/planning/master-sku";
import { isCarCoverSku, isSteeringWheelSku } from "@/lib/planning/sku-format";
import { colorRuleReference, withReferenceSales, type SalesReference } from "@/lib/planning/reference-sales";
import { applyMinTotalAvgCurr } from "@/lib/planning/min-sales";
import { applySalesHold } from "@/lib/planning/sales-hold";
import { DEFAULT_SEASONAL_FACTORS, seasonalFactorForEta } from "@/lib/planning/seasonal-factors";
import {
  DEFAULT_SALES_WINDOW_WEIGHTS,
  FBA_SALES_WINDOW_WEIGHTS,
  normalizeSalesWindowWeights,
  parseSalesWindowWeightsParam,
  type SalesWindowWeights,
} from "@/lib/planning/sales-window-weights";
import {
  DEFAULT_OOS_LOST_DEMAND_WEIGHTS,
  normalizeOosLostDemandWeights,
  type CategoryKey,
  type OosLostDemandWeights,
} from "@/lib/planning/oos-lost-demand-weights";
import { OosImpactService } from "@/lib/oos-impact/service";
import { VelocityService, SyncInProgressError } from "@/lib/velocity/service";
import { ServiceUnavailableError } from "@/lib/errors";
import { DemandPlanningRepository, type DashboardCategoryCode, type VelRow, type InventorySnapshotRow } from "@/lib/demand-planning/repository";
import { SkuMasterRepository } from "@/lib/sku-master/repository";
import { FloorMatSetRepository } from "@/lib/sku-master/floor-mat-set-repository";
import { buildFloorMatView } from "@/lib/planning/floor-mat-dashboard";
import { accumulatesBackorder } from "@/lib/planning/floor-mat-sets";
import { TransitStockRepository } from "@/lib/transit-stock/repository";
import { WorkbenchProductService, type WorkbenchProductApplyResult } from "@/lib/workbench-products/service";
import { WorkbenchStockService } from "@/lib/workbench-stock/service";
import type { ContainerRowData, DemandPlanningData, DemandPlanningContainerDetails, DemandRow } from "@/types/demand-planning";
import { mapContainerDetails } from "./container-details";

/**
 * The typed-0 marks, or none while their table is not there yet: this code can
 * reach a server before its migration does, and a marker must not take the
 * dashboard down. Any other failure is a real one and is thrown.
 */
async function zeroMarksOrNone(filters: Parameters<typeof DemandPlanningRepository.getZeroMarks>[0]) {
  try {
    return await DemandPlanningRepository.getZeroMarks(filters);
  } catch (error) {
    if ((error as { code?: string } | null)?.code === "42P01") return [];
    throw error;
  }
}

// ─── Shared parsing helpers ─────────────────────────────────────────────

// Parses seat / no / color / tone from a master SKU string.
// CA-SC-{no}-{seat}-{size}-{color}-{tone}  e.g. CA-SC-10-F-10-BK-1TO
// CA-FM-{no}-{seat}-{size}-{color}          e.g. CA-FM-10-F-10-BK
function parseSku(sku: string): { seat: string; no: number; color: string; tone: string } {
  const p = sku.toUpperCase().split("-");
  if (p[0] === "CA" && p[1] === "SC" && p.length >= 6) {
    return { no: parseInt(p[2]) || 0, seat: p[3] ?? "", color: p[5] ?? "", tone: p[6] ?? "" };
  }
  if (p[0] === "CA" && p[1] === "FM" && p.length >= 5) {
    return { no: parseInt(p[2]) || 0, seat: p[3] ?? "", color: p[5] ?? "", tone: "" };
  }
  return { no: 0, seat: "", color: "", tone: "" };
}

function inferCategoryCode(sku: string): "SC" | "CC" | "FM" | "AC" | "SWC" {
  const normalized = sku.toUpperCase();
  if (isSteeringWheelSku(normalized)) return "SWC";
  if (isCarCoverSku(normalized)) return "CC";
  if (normalized.startsWith("CA-FM-") || normalized.split("-").includes("FM")) return "FM";
  if (normalized.startsWith("CA-SC-") || normalized.startsWith("CL-SC-")) return "SC";
  return "AC";
}

// Every per-SKU sales figure the dashboard derives its numbers from. The raw
// windows are summed; the three `*_prev` averages are stored columns with no
// window to re-derive them from, so they are summed directly (their 0.01 floor
// is applied afterwards, at the call site, exactly as before).
const SALES_WINDOW_KEYS = [
  "west_90d", "west_60d", "west_30d", "west_15d", "west_7d", "west_30d_pre",
  "east_90d", "east_60d", "east_30d", "east_15d", "east_7d", "east_30d_pre",
  "fba_90d_sales", "fba_60d_sales", "fba_30d_sales", "fba_15d_sales", "fba_7d_sales", "fba_30d_pre",
  "avg_daily_prev", "east_avg_prev", "fba_avg_prev",
] as const;

type SalesWindows = Record<(typeof SALES_WINDOW_KEYS)[number], number>;

/** The stored daily averages among the keys above; the rest are unit counts. */
const SALES_AVERAGE_KEYS: ReadonlySet<string> = new Set(["avg_daily_prev", "east_avg_prev", "fba_avg_prev"]);

/** Stock quantities that roll up from a legacy SKU onto its final SKU, on top
 *  of the sales windows above. `back` is deliberately not here: back orders
 *  are demand, and demand is already covered by the sales roll-up. */
const STOCK_ROLLUP_KEYS = [
  "west_stock", "east_stock", "west_available_stock", "east_available_stock", "transit_stock",
  "fullerton_stock", "canary_stock", "ttm_stock", "ttm_jeff_stock", "dream_trans_stock", "linkone_stock",
  "fullerton_available_stock", "canary_available_stock", "ttm_available_stock", "ttm_jeff_available_stock",
  "dream_trans_available_stock", "linkone_available_stock",
  "total_stock",
] as const;

type StockBuckets = Record<(typeof STOCK_ROLLUP_KEYS)[number], number>;

/** A SKU's stock on a past day. `byWarehouse` is set when Workbench's daily snapshot answered. */
type HistoricalStockRow = InventorySnapshotRow & { byWarehouse?: Record<string, unknown> };

/** A SKU Workbench's snapshot of a day does not hold: nothing in any warehouse. */
const NO_STOCK_THAT_DAY = { available_stock: 0, backorder: 0, byWarehouse: {} } as const;

/** How far getVelocitySnapshot reaches behind its as-of date to fill the
 *  "previous period" windows. */
const VELOCITY_WINDOW_LOOKBACK_DAYS = 96;

/** Later of two YYYY-MM-DD strings, ignoring nulls. Lexicographic comparison
 *  is ordering for this format. */
function maxDateString(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return a > b ? a : b;
}

/** The dashboard cache is keyed per category scope; the codes are sorted so
 *  the same selection never produces two entries. */
function categoryCacheKey(categoryCodes: DashboardCategoryCode[] | null): string | undefined {
  return categoryCodes?.length ? [...categoryCodes].sort().join("+") : undefined;
}

function categoryCodeForStatsRow(r: Record<string, unknown>, masterSku: string): "SC" | "CC" | "FM" | "AC" | "SWC" {
  return r.category_code === "SC" || r.category_code === "CC" || r.category_code === "FM" || r.category_code === "AC" || r.category_code === "SWC"
    ? r.category_code
    : inferCategoryCode(masterSku);
}

// DB status values for containers that have confirmed quantities.
const ACTIVE = `('shipped', 'packing_received')`;

export interface DashboardQuery {
  mode: "link" | "custom";
  includeContainers: boolean;
  rawContainers: boolean;
  includeDrafts: boolean;
  categoryCodes: DashboardCategoryCode[] | null;
  asOf: string | null;
  salesWeightsParam: string | null;
}

export interface DashboardResult {
  data: DemandPlanningData;
  cacheStatus: "HIT" | "MISS";
}

export const DemandPlanningService = {
  async getContainerDetails(query: Omit<DashboardQuery, "includeContainers" | "rawContainers">): Promise<{
    data: DemandPlanningContainerDetails;
    cacheStatus: "HIT" | "MISS";
  }> {
    const todayDefault = planningLocalDateString();
    const todayStr = query.asOf && /^\d{4}-\d{2}-\d{2}$/.test(query.asOf) ? query.asOf : todayDefault;
    const dateKey = todayStr === todayDefault ? undefined : todayStr;
    // Distinct payload type and namespace, still under planning:dashboard:* so
    // all existing container writes and Sync invalidate this cache as well.
    const variant = "containers-only-v2:" + encodeURIComponent(JSON.stringify(parseSalesWindowWeightsParam(query.salesWeightsParam)));
    const cached = await getPlanningDashboardCache<DemandPlanningContainerDetails>(
      query.mode, true, dateKey, query.includeDrafts, categoryCacheKey(query.categoryCodes), true, variant,
    );
    if (cached) return { data: cached.data, cacheStatus: "HIT" };
    const [headers, cross] = await Promise.all([
      DemandPlanningRepository.getContainerHeaders(query.categoryCodes),
      DemandPlanningRepository.getCrossData({
        mode: query.mode,
        categoryCodes: query.categoryCodes,
        inboundStatuses: query.includeDrafts ? "('shipped', 'packing_received', 'draft')" : ACTIVE,
        rawContainers: true,
      }),
    ]);
    const [categories, otherCbm, zeroMarks] = await Promise.all([
      DemandPlanningRepository.getContainerCategories(headers.map(row => row.id)),
      DemandPlanningRepository.getOtherCategoryCbm(query.categoryCodes),
      zeroMarksOrNone({ categoryCodes: query.categoryCodes, inboundStatuses: ACTIVE, rawContainers: true }),
    ]);
    const { containers, crossMap } = mapContainerDetails(headers, categories, cross, todayStr, otherCbm, zeroMarks);
    const data: DemandPlanningContainerDetails = {
      containers,
      rows: Array.from(crossMap, ([sku, entries]) => ({ sku, containers: Object.fromEntries(entries) })),
    };
    setPlanningDashboardCache(
      query.mode, { success: true, data }, true, dateKey, query.includeDrafts, categoryCacheKey(query.categoryCodes), true, variant,
    );
    return { data, cacheStatus: "MISS" };
  },
  // Exposed standalone (not just as part of getDashboardData) for pages like
  // OOS Impact that trigger the same refreshStats pipeline via its "Sync"
  // button but don't otherwise need the full demand-planning dashboard payload.
  async getLastSync(): Promise<string | null> {
    return DemandPlanningRepository.getLastSync();
  },

  async getDashboardData(query: DashboardQuery): Promise<DashboardResult> {
    const inboundStatuses = query.includeDrafts ? "('shipped', 'packing_received', 'draft')" : ACTIVE;
    const todayDefault = planningLocalDateString();
    const todayStr = query.asOf && /^\d{4}-\d{2}-\d{2}$/.test(query.asOf) ? query.asOf : todayDefault;
    const isToday = todayStr === todayDefault;
    const salesWindowWeights = parseSalesWindowWeightsParam(query.salesWeightsParam);
    const salesWeightsCacheKey = encodeURIComponent(JSON.stringify(salesWindowWeights));

    const cached = await getPlanningDashboardCache(
      query.mode, query.includeContainers, isToday ? undefined : todayStr,
      query.includeDrafts, categoryCacheKey(query.categoryCodes), query.rawContainers, salesWeightsCacheKey,
    );
    if (cached) {
      return { data: (cached as { data: DemandPlanningData }).data, cacheStatus: "HIT" };
    }

    const filters = { mode: query.mode, categoryCodes: query.categoryCodes, inboundStatuses };

    const [containersResult, rowsResult, availStockResult, lastSync, salesSyncedAt, invSnapshotRows, workbenchAsOfRows, invCoverage, velocityMinDate, colorReferenceRules] = await Promise.all([
      DemandPlanningRepository.getContainerHeaders(query.categoryCodes),
      DemandPlanningRepository.getStatsRows(filters),
      DemandPlanningRepository.getAvailableStockTotals(query.categoryCodes),
      DemandPlanningRepository.getLastSync(),
      DemandPlanningRepository.getSalesSyncedAt(),
      isToday
        ? Promise.resolve([] as InventorySnapshotRow[])
        : DemandPlanningRepository.getInventorySnapshotAsOf(todayStr),
      // Workbench's snapshot of that day, from 2026-12-02; null before it.
      isToday ? Promise.resolve(null) : WorkbenchStockService.readAsOf(todayStr),
      // Neither lookup may take the dashboard down with it; the date picker
      // just loses the corresponding half of its lower bound.
      DemandPlanningRepository.getInventoryHistoryCoverage().catch(() => null),
      DemandPlanningRepository.getVelocityHistoryMinDate().catch(() => null),
      DemandPlanningRepository.getSalesReferenceColorRules(),
    ]);

    const containerIds = containersResult.map((r) => r.id);
    const [categoriesResult, crossResult, otherCbmResult, zeroMarksResult] = await Promise.all([
      DemandPlanningRepository.getContainerCategories(containerIds),
      query.includeContainers
        ? DemandPlanningRepository.getCrossData({ ...filters, rawContainers: query.rawContainers })
        : Promise.resolve([]),
      DemandPlanningRepository.getOtherCategoryCbm(query.categoryCodes),
      query.includeContainers
        ? zeroMarksOrNone({ ...filters, rawContainers: query.rawContainers })
        : Promise.resolve([]),
    ]);

    const availStockMap = new Map<string, { remaining: number; mistake: number }>();
    for (const r of availStockResult) {
      const entry = availStockMap.get(r.master_sku) ?? { remaining: 0, mistake: 0 };
      if (r.source_type === "remaining") entry.remaining = parseInt(r.total_qty) || 0;
      if (r.source_type === "mistake") entry.mistake = parseInt(r.total_qty) || 0;
      availStockMap.set(r.master_sku, entry);
    }

    // ── Historical velocity (when asOf != today) ──────────────────────
    type VelEntry = VelRow & { _avg_curr: number; _east_curr: number; _fba_curr: number };
    const linkVelMap = new Map<string, VelEntry>();
    const customVelMap = new Map<string, VelEntry>();

    if (!isToday) {
      function buildVelEntry(r: VelRow): VelEntry {
        const categoryCode = forecastCategoryCodeForSku(r.master_sku);
        const wPrev = Number(r.avg_daily_prev);
        const wReal = weightedDailyAverage(r.west_90d, r.west_60d, r.west_30d, r.west_30d_pre, r.west_15d, r.west_7d, salesWindowWeights);
        const ePrev = Number(r.east_avg_prev);
        const eReal = weightedDailyAverage(r.east_90d, r.east_60d, r.east_30d, r.east_30d_pre, r.east_15d, r.east_7d, salesWindowWeights);
        const fbaPrev = Number(r.fba_avg_prev ?? 0);
        const fbaReal = weightedDailyAverage(
          r.fba_90d, r.fba_60d, r.fba_30d, r.fba_30d_pre, r.fba_15d, r.fba_7d,
          FBA_SALES_WINDOW_WEIGHTS,
        );
        return {
          master_sku: r.master_sku,
          west_90d: Number(r.west_90d), west_60d: Number(r.west_60d), west_30d: Number(r.west_30d),
          west_15d: Number(r.west_15d), west_7d: Number(r.west_7d), west_30d_pre: Number(r.west_30d_pre),
          east_90d: Number(r.east_90d), east_60d: Number(r.east_60d), east_30d: Number(r.east_30d),
          east_15d: Number(r.east_15d), east_7d: Number(r.east_7d), east_30d_pre: Number(r.east_30d_pre),
          avg_daily_prev: wPrev, avg_daily_real: wReal,
          east_avg_prev: ePrev, east_avg_real: eReal,
          fba_avg_real: fbaReal, fba_avg_prev: fbaPrev,
          fba_90d: Number(r.fba_90d), fba_60d: Number(r.fba_60d), fba_30d: Number(r.fba_30d),
          fba_15d: Number(r.fba_15d), fba_7d: Number(r.fba_7d), fba_30d_pre: Number(r.fba_30d_pre),
          _avg_curr: currentDailyAverage(wPrev, wReal, categoryCode),
          _east_curr: currentDailyAverage(ePrev, eReal, categoryCode),
          _fba_curr: currentDailyAverage(fbaPrev, fbaReal, categoryCode),
        };
      }

      const [linkVelRows, customVelRows] = await Promise.all([
        query.mode === "link" ? DemandPlanningRepository.getVelocitySnapshot("link", todayStr) : Promise.resolve([]),
        DemandPlanningRepository.getVelocitySnapshot("custom", todayStr),
      ]);
      for (const r of linkVelRows) linkVelMap.set(r.master_sku, buildVelEntry(r));
      for (const r of customVelRows) customVelMap.set(r.master_sku, buildVelEntry(r));
    }

    // -- Historical inventory (when asOf != today) ---------------------
    //
    // Same shape as the velocity maps above: only populated when asOf != today,
    // and the row loop switches on whether a SKU is in the map rather than on
    // isToday. A SKU with no history row falls back to its current fc_stats
    // values, as the velocity path does - in practice that is rare, since every
    // SKU in the live inventory view is covered by the history.
    //
    // Only SKU totals come back. vw_coverland_inventory_history has no
    // warehouse breakdown matching the five buckets the grid shows (it carries
    // fullerton_qty and ttmgroup_qty - no Canary, and TTM Group and Jefferson
    // are not split), so the per-warehouse columns are blanked for a historical
    // date rather than filled with today's numbers dressed up as the past.
    //
    // transit_stock has no history at all: fc_transit_records keeps no
    // status-change log and deletes rows outright. It stays current, and
    // total_stock is historical available plus that current transit, so the
    // column keeps the same definition it has in the live view.
    //
    // Before the history starts carrying quantities every row in it is a zero,
    // written when the view was consumed for out-of-stock tracking alone.
    // Replaying those would render the whole catalogue as empty, which reads as
    // a fact rather than as an absence, so such a date keeps the current stock
    // and says so through inventory_historical.
    const inventoryHistoryMinDate = invCoverage?.min_date ?? null;
    const inventoryUsable = !inventoryHistoryMinDate || todayStr >= inventoryHistoryMinDate;

    // The earliest date both halves of the view can answer completely, which is
    // what the picker offers as its lower bound.
    //
    // The velocity side needs more than it looks: getVelocitySnapshot reads back
    // to asOf - 96 days to fill the "previous" windows, so a date any closer
    // than that to the oldest order in the snapshots returns a truncated 90-day
    // window. Nothing about the result says so — the sales figures simply come
    // out low, and inventory life correspondingly long, which is the shape of
    // mistake that is hardest to notice.
    const asOfMinDate = maxDateString(
      inventoryHistoryMinDate,
      velocityMinDate ? addSheetDays(velocityMinDate, VELOCITY_WINDOW_LOOKBACK_DAYS) : null,
    );
    // From 2026-12-02 the stock of a past day is Workbench's daily snapshot
    // (Taeho, 2026-12-24): the same figures the Sync writes for today, by
    // warehouse, so the warehouse columns are filled and not blanked. A SKU
    // the snapshot does not hold had no stock that day. The back order still
    // comes from the inventory history: Workbench keeps today's only.
    const invMap = new Map<string, HistoricalStockRow>();
    let inventorySnapshotDate: string | null = null;
    const stockFromWorkbench = workbenchAsOfRows !== null;
    if (workbenchAsOfRows) {
      const backorderBySku = new Map(invSnapshotRows.map((row) => [row.master_sku, Number(row.backorder) || 0]));
      inventorySnapshotDate = todayStr;
      for (const row of workbenchAsOfRows) {
        const sku = String(row.master_sku);
        invMap.set(sku, {
          master_sku: sku,
          snapshot_date: todayStr,
          available_stock: Number(row.west_available_stock ?? 0) + Number(row.east_available_stock ?? 0),
          backorder: backorderBySku.get(sku) ?? 0,
          byWarehouse: row,
        });
      }
      for (const [sku, backorder] of backorderBySku) {
        if (!invMap.has(sku)) invMap.set(sku, { ...NO_STOCK_THAT_DAY, master_sku: sku, snapshot_date: todayStr, backorder });
      }
    } else if (inventoryUsable) {
      for (const row of invSnapshotRows) {
        invMap.set(row.master_sku, row);
        if (!inventorySnapshotDate || row.snapshot_date > inventorySnapshotDate) {
          inventorySnapshotDate = row.snapshot_date;
        }
      }
    }

    // Both the roll-up pre-pass and the row loop below have to resolve a SKU's
    // sales the same way: the historical snapshot wins when asOf != today,
    // otherwise the stored fc_stats columns.
    function velEntryFor(r: Record<string, unknown>, masterSku: string): VelEntry | undefined {
      const categoryCode = categoryCodeForStatsRow(r, masterSku);
      const velSourceMap = (categoryCode === "CC" || categoryCode === "FM" || categoryCode === "SWC") ? customVelMap : linkVelMap;
      return velSourceMap.get(masterSku);
    }

    function effectiveSalesWindows(r: Record<string, unknown>, vel: VelEntry | undefined): SalesWindows {
      return {
        west_90d: Number(vel ? vel.west_90d : r.west_90d),
        west_60d: Number(vel ? vel.west_60d : r.west_60d),
        west_30d: Number(vel ? vel.west_30d : r.west_30d),
        west_15d: Number(vel ? vel.west_15d : r.west_15d),
        west_7d: Number(vel ? vel.west_7d : r.west_7d),
        west_30d_pre: Number(vel ? vel.west_30d_pre : r.west_30d_pre),
        east_90d: Number(vel ? vel.east_90d : r.east_90d),
        east_60d: Number(vel ? vel.east_60d : r.east_60d),
        east_30d: Number(vel ? vel.east_30d : r.east_30d),
        east_15d: Number(vel ? vel.east_15d : r.east_15d),
        east_7d: Number(vel ? vel.east_7d : r.east_7d),
        east_30d_pre: Number(vel ? vel.east_30d_pre : r.east_30d_pre),
        fba_90d_sales: Number(vel ? vel.fba_90d : r.fba_90d_sales ?? 0),
        fba_60d_sales: Number(vel ? vel.fba_60d : r.fba_60d_sales ?? 0),
        fba_30d_sales: Number(vel ? vel.fba_30d : r.fba_30d_sales ?? 0),
        fba_15d_sales: Number(vel ? vel.fba_15d : r.fba_15d_sales ?? 0),
        fba_7d_sales: Number(vel ? vel.fba_7d : r.fba_7d_sales ?? 0),
        fba_30d_pre: Number(vel ? vel.fba_30d_pre : r.fba_30d_pre ?? 0),
        avg_daily_prev: Number(vel ? vel.avg_daily_prev : r.avg_daily_prev),
        east_avg_prev: Number(vel ? vel.east_avg_prev : r.east_avg_prev),
        fba_avg_prev: Number(vel ? vel.fba_avg_prev : r.fba_avg_prev ?? 0),
      };
    }

    // ── Assemble response ──────────────────────────────────────────────

    const { containers, crossMap } = mapContainerDetails(containersResult, categoriesResult, crossResult, todayStr, otherCbmResult, zeroMarksResult);

    // Stock the same way: current fc_stats columns, or the inventory history's
    // SKU total (plus current transit) when asOf != today.
    const invFor = (sku: string): HistoricalStockRow | undefined =>
      invMap.get(sku) ?? (stockFromWorkbench ? { ...NO_STOCK_THAT_DAY, master_sku: sku, snapshot_date: todayStr } : undefined);

    function effectiveStock(r: Record<string, unknown>, inv: HistoricalStockRow | undefined): StockBuckets {
      const stock = Object.fromEntries(
        STOCK_ROLLUP_KEYS.map((key) => [key, Number(r[key] ?? 0)]),
      ) as StockBuckets;
      // Workbench's snapshot answers by warehouse; transit stays current.
      if (inv?.byWarehouse) {
        for (const key of STOCK_ROLLUP_KEYS) {
          if (key !== "transit_stock" && key !== "total_stock") stock[key] = Number(inv.byWarehouse[key] ?? 0);
        }
      }
      // fc_stats.total_stock is west_available + east_available + transit; the
      // historical equivalent is the view's SKU-total available plus that same
      // (current) transit figure.
      if (inv) stock.total_stock = inv.available_stock + stock.transit_stock;
      return stock;
    }

    // ── Final-SKU roll-up (TN→TNS, BKGR→BKLG) ──────────────────────────
    //
    // The factory no longer produces the legacy line/colour, so demand has to
    // sit on the SKU that actually gets ordered, and the legacy units still in
    // the warehouse are sold as the final SKU — a BKGR cover ships against a
    // BKLG order. So both sales and available stock (West, East, Transit) roll
    // up: the legacy row stays exactly as it is (own sales and own stock
    // included) and only the final row gains the legacy row's figures on top
    // of its own. The final SKU's inventory life, S.O.D. and container chain
    // are then planned against the combined stock.
    //
    // Back orders do not roll up: they are demand, and the sales roll-up
    // already carries the legacy demand.
    //
    // Consequence, accepted deliberately: the same units appear on both rows,
    // so column totals and any cross-row sum count them twice.
    const rollupWindows = new Map<string, SalesWindows>();
    const rollupStock = new Map<string, StockBuckets>();
    const rollupSources = new Map<string, string[]>();
    for (const r of rowsResult) {
      const sku = r.sku as string;
      if (!isCarCoverSku(sku)) continue;
      const finalSku = toFinalMasterSku(sku);
      if (finalSku === sku) continue;
      const windows = effectiveSalesWindows(r, velEntryFor(r, sku));
      const stock = effectiveStock(r, invFor(sku));
      const accumulated = rollupWindows.get(finalSku);
      if (accumulated) {
        // Both remaps can fire independently, so more than one legacy SKU can
        // feed the same final SKU. Accumulate rather than overwrite.
        for (const key of SALES_WINDOW_KEYS) accumulated[key] += windows[key];
        const accumulatedStock = rollupStock.get(finalSku)!;
        for (const key of STOCK_ROLLUP_KEYS) accumulatedStock[key] += stock[key];
        rollupSources.get(finalSku)!.push(sku);
      } else {
        rollupWindows.set(finalSku, windows);
        rollupStock.set(finalSku, stock);
        rollupSources.set(finalSku, [sku]);
      }
    }

    // A row's sales with any rolled-up legacy sales on top.
    const rowBySku = new Map<string, Record<string, unknown>>(rowsResult.map((r) => [r.sku as string, r]));
    const combinedSalesFor = (r: Record<string, unknown>, sku: string): SalesWindows => {
      const own = effectiveSalesWindows(r, velEntryFor(r, sku));
      const contributed = rollupWindows.get(sku);
      return contributed
        ? (Object.fromEntries(SALES_WINDOW_KEYS.map((key) => [key, own[key] + contributed[key]])) as SalesWindows)
        : own;
    };

    // S.O.D. from a stock figure, shared by the row build below and the floor
    // mat pass after it, which raises Total Stock and has to redo both.
    const asOfMs = new Date(todayStr).getTime();
    const sodDateFor = (totalStock: number, rate: number): string | null => {
      if (!rate) return null;
      const d = new Date(asOfMs);
      d.setDate(d.getDate() + Math.floor(totalStock / rate));
      return d.toISOString().slice(0, 10);
    };
    const sodDaysRawFor = (totalStock: number, back: number, rawAvgReal: number): number =>
      back < 0 ? -1 : rawAvgReal > 0 ? Math.floor(totalStock / rawAvgReal) : 9999;
    // The two rates S.O.D. is measured with, as the row build used them
    // (before the 2-decimal rounding the row itself carries).
    const sodRatesBySku = new Map<string, { rawAvgReal: number; avgReal: number }>();

    const rows: DemandRow[] = rowsResult.map((r) => {
      const masterSku = r.sku as string;
      const rowSku = masterSku;
      const { seat, no, color, tone } = parseSku(masterSku);
      const categoryCode = categoryCodeForStatsRow(r, masterSku);

      const containerInfo = r.latest_container
        ? `${r.latest_eta ?? ""} - (${r.latest_container}) - ${r.latest_qty ?? ""}`
        : "";

      const inv = invFor(masterSku);
      const rolledUpFrom = rollupSources.get(masterSku);
      const ownStock = effectiveStock(r, inv);
      const contributedStock = rollupStock.get(masterSku);
      const stock: StockBuckets = contributedStock
        ? (Object.fromEntries(
            STOCK_ROLLUP_KEYS.map((key) => [key, ownStock[key] + contributedStock[key]]),
          ) as StockBuckets)
        : ownStock;
      const totalStock = stock.total_stock;
      // fc_stats stores back orders negated; the history view stores them positive.
      const back = inv ? -inv.backorder || 0 : (r.back as number);
      // Blanked rather than zeroed for a historical date - see the note above.
      // Workbench's snapshot has the warehouses; the inventory history does not.
      const warehouseStock = <T,>(current: T) => (inv && !inv.byWarehouse ? null : current);

      const skuCross = query.includeContainers ? crossMap.get(masterSku) : undefined;
      const containersObj: Record<string, ContainerRowData> = {};
      if (skuCross) {
        for (const [name, data] of skuCross) containersObj[name] = data;
      }

      const vel = velEntryFor(r, masterSku);
      const contributed = rollupWindows.get(masterSku);
      // Reference sales: each figure is the higher of the SKU's own and a share
      // of the same figure on its reference SKU (see reference-sales.ts). A
      // reference registered for this SKU on the Min Sales page comes first,
      // then the colour rules. The reference is read at its own sales, never at
      // what it references in turn, and its row has to be on the grid: an
      // inactive or filtered-out one gives nothing.
      const registeredReferenceSku = typeof r.sales_reference_sku === "string" ? r.sales_reference_sku : null;
      const registeredReferencePct = Number(r.sales_reference_pct);
      const reference: SalesReference | null =
        registeredReferenceSku !== null && Number.isFinite(registeredReferencePct) && registeredReferencePct > 0
          ? { referenceSku: registeredReferenceSku, pct: registeredReferencePct }
          : colorRuleReference(masterSku, colorReferenceRules);
      const referenceSku = reference && reference.referenceSku !== masterSku ? reference.referenceSku : null;
      const referenceRow = referenceSku ? rowBySku.get(referenceSku) : undefined;
      const ownSales = combinedSalesFor(r, masterSku);
      const sales: SalesWindows = referenceRow
        ? withReferenceSales(ownSales, combinedSalesFor(referenceRow, referenceSku!), SALES_AVERAGE_KEYS, reference!.pct)
        : ownSales;

      const west_90d = sales.west_90d;
      const west_60d = sales.west_60d;
      const west_30d = sales.west_30d;
      const west_15d = sales.west_15d;
      const west_7d = sales.west_7d;
      const west_30d_pre = sales.west_30d_pre;
      const east_90d = sales.east_90d;
      const east_60d = sales.east_60d;
      const east_30d = sales.east_30d;
      const east_15d = sales.east_15d;
      const east_7d = sales.east_7d;
      const east_30d_pre = sales.east_30d_pre;
      const fba_90d_sales = sales.fba_90d_sales;
      const fba_60d_sales = sales.fba_60d_sales;
      const fba_30d_sales = sales.fba_30d_sales;
      const fba_15d_sales = sales.fba_15d_sales;
      const fba_7d_sales = sales.fba_7d_sales;
      const fba_30d_pre = sales.fba_30d_pre;
      const avg_daily_prev = Math.max(0.01, sales.avg_daily_prev);
      const avg_daily_real = weightedDailyAverage(west_90d, west_60d, west_30d, west_30d_pre, west_15d, west_7d, salesWindowWeights);
      const avg_daily_curr = Math.max(0.01, currentDailyAverage(avg_daily_prev, avg_daily_real, categoryCode as "SC" | "CC" | "FM" | undefined));
      const east_avg_prev = Math.max(0.01, sales.east_avg_prev);
      const east_avg_real = weightedDailyAverage(east_90d, east_60d, east_30d, east_30d_pre, east_15d, east_7d, salesWindowWeights);
      // currentDailyAverage's categoryCode param is unused at runtime (kept for call-site symmetry);
      // categoryCode here can be AC/SWC too, which the narrower ForecastCategoryCode type doesn't include.
      const east_avg_curr = Math.max(0.01, currentDailyAverage(east_avg_prev, east_avg_real, categoryCode as "SC" | "CC" | "FM" | undefined));
      const isCarCover = categoryCode === "CC";
      const fbm_avg_prev = isCarCover
        ? Math.max(0.01, avg_daily_prev + east_avg_prev)
        : avg_daily_prev + east_avg_prev;
      const fbm_avg_real = isCarCover
        ? weightedDailyAverage(
            west_90d + east_90d,
            west_60d + east_60d,
            west_30d + east_30d,
            west_30d_pre + east_30d_pre,
            west_15d + east_15d,
            west_7d + east_7d,
            salesWindowWeights,
          )
        : avg_daily_real + east_avg_real;
      const fbm_avg_curr = isCarCover
        ? currentDailyAverage(fbm_avg_prev, fbm_avg_real, categoryCode)
        : avg_daily_curr + east_avg_curr;
      const fba_avg_prev = Math.max(0.01, sales.fba_avg_prev);
      const fba_avg_real = weightedDailyAverage(
        fba_90d_sales, fba_60d_sales, fba_30d_sales, fba_30d_pre, fba_15d_sales, fba_7d_sales,
        FBA_SALES_WINDOW_WEIGHTS,
      );
      const fba_avg_curr = Math.max(0.01, currentDailyAverage(fba_avg_prev, fba_avg_real, categoryCode as "SC" | "CC" | "FM" | undefined));
      // The stored fba_30d column knows nothing about rolled-up sales, so a row
      // that received any has to re-derive it. Same formula refreshStats uses.
      const fba_30d = vel || contributed || referenceRow
        ? fivePeriodThirtyDayAverage(fba_90d_sales, fba_60d_sales, fba_30d_sales, 0, fba_15d_sales, fba_7d_sales)
        : r.fba_30d as number;
      const oos_days_90d = (r.oos_days_90d as number | null) ?? null;
      const oos_lost_demand_90d = (r.oos_lost_demand_90d as number | null) ?? null;
      // The 90/60/30/15/7 windows already count pre-orders as sales (West: preorder,
      // East: ttm_preorder), so the *_30d_pre breakdown columns must not be added again.
      const west_fbm_30d = fivePeriodThirtyDayAverage(west_90d, west_60d, west_30d, 0, west_15d, west_7d);
      const east_fbm_30d = fivePeriodThirtyDayAverage(east_90d, east_60d, east_30d, 0, east_15d, east_7d);
      const fbm_30d = fivePeriodThirtyDayAverage(
        west_90d + east_90d,
        west_60d + east_60d,
        west_30d + east_30d,
        0,
        west_15d + east_15d,
        west_7d + east_7d,
      );
      const total_30d = (isCarCover ? fbm_30d : west_fbm_30d + east_fbm_30d) + fba_30d;
      // Floor mats sell through West FBM only, so their total is the West
      // average alone. East and FBA each carry a 0.01 floor, which used to add
      // 0.02 to every floor mat (CA-FM-80-FM15165: West 0.45, total 0.47;
      // planning team, 2026-12-02).
      const isFloorMat = categoryCode === "FM";
      const total_avg_prev_auto = isCarCover
        ? fbm_avg_prev + fba_avg_prev
        : isFloorMat
          ? avg_daily_prev
          : Math.max(0.03, avg_daily_prev + east_avg_prev + fba_avg_prev);
      const total_avg_real_auto = isCarCover
        ? fbm_avg_real + fba_avg_real
        : isFloorMat
          ? Math.max(0.01, avg_daily_real)
          : Math.max(0.03, avg_daily_real + east_avg_real + fba_avg_real);
      const total_avg_prev_override = r.total_avg_prev_override == null ? null : Number(r.total_avg_prev_override);
      const total_avg_real_override = r.total_avg_real_override == null ? null : Number(r.total_avg_real_override);
      const total_avg_prev = total_avg_prev_override ?? total_avg_prev_auto;
      const total_avg_real = total_avg_real_override ?? total_avg_real_auto;
      const total_avg_curr_calculated = isCarCover
        ? fbm_avg_curr + fba_avg_curr
        : isFloorMat
          ? avg_daily_curr
          : Math.max(0.03, avg_daily_curr + east_avg_curr + fba_avg_curr);
      // Sales hold on a Fixed Size SKU that sold out: the value it had before
      // replaces a lower calculated one (see sales-hold.ts). It ranks with the
      // Min Sales floor below, so the higher of the two shows. The hold is
      // today's state and nothing records its past, so an As of view is left
      // on the calculated value.
      const fixed_size = r.fixed_size === true;
      const heldValue = isToday && fixed_size && r.sales_hold_value != null ? Number(r.sales_hold_value) : null;
      const held = applySalesHold(total_avg_curr_calculated, heldValue);
      const total_avg_curr_auto = held.value;
      const total_avg_curr_override = r.total_avg_curr_override == null
        ? null
        : Number(r.total_avg_curr_override);
      // Min Sales page floor: replaces a calculated value below the registered
      // minimum. A manual override still wins over both, so the floor is only
      // reported as applied when no override is set.
      const total_avg_curr_min = r.total_avg_curr_min == null ? null : Number(r.total_avg_curr_min);
      const floored = applyMinTotalAvgCurr(total_avg_curr_auto, total_avg_curr_min);
      const total_avg_curr = total_avg_curr_override ?? floored.value;
      const total_avg_curr_min_applied = total_avg_curr_override === null && floored.applied;

      const availQty = totalStock + back;
      const carryover = availQty >= 0 ? availQty : 0;
      const baselineBackorder = sheetBaselineBackorderQty(masterSku, availQty, total_30d);
      const dailyRate = total_avg_curr;
      const invLife = inventoryLifeDays(carryover, dailyRate, seasonalFactorForEta(todayStr, DEFAULT_SEASONAL_FACTORS));
      const rawAvgReal = r.total_avg_real as number;
      sodRatesBySku.set(masterSku, { rawAvgReal, avgReal: total_avg_real });
      const sod_days_raw = sodDaysRawFor(totalStock, back, rawAvgReal);
      const sod = sodDateFor(totalStock, total_avg_real);
      const planSod = invLife !== null ? addSheetDays(todayStr, invLife) : null;

      if (!query.rawContainers) {
        containersObj["Base"] = {
          item_id: null, cbm_unit: null, inbound_qty: null,
          open_orders: 0, avail_qty: availQty, est_sales: 0,
          backorder: baselineBackorder,
          carryover, eta: todayStr, inv_life: invLife,
          est_sod: sod, plan_sod: planSod, cbm: 0,
        };
      }

      if (!query.rawContainers && !containersObj.Base) {
        const baselineData = Object.values(containersObj).find((value) => value.eta === todayStr && value.est_sales === 0 && value.cbm === 0);
        if (baselineData) containersObj.Base = baselineData;
      }

      let prevCarryover = carryover;
      let prevBackorder = baselineBackorder;
      let prevSod = sod;
      let prevEta = todayStr;

      for (const c of query.rawContainers ? [] : containers.slice(1)) {
        const raw = containersObj[c.name];
        if (!raw) continue;
        const qty = raw?.inbound_qty ?? 0;
        const eta = c.eta ?? todayStr;

        const openOrders = prevCarryover > 0 ? 0 : (prevBackorder > qty ? -qty : -prevBackorder);
        const availQtyC = prevCarryover > 0 ? prevCarryover + qty : qty - prevBackorder;

        const daysBetween = Math.round(
          (new Date(eta).getTime() - new Date(prevEta).getTime()) / 86400000,
        );
        const seasonalFactor = seasonalFactorForEta(eta, DEFAULT_SEASONAL_FACTORS);
        const estSales = sheetContainerEstimatedSales(
          masterSku, daysBetween, dailyRate, seasonalFactor, availQtyC, qty,
        );
        const backorderC = sheetContainerBackorderQty(
          masterSku, total_30d, estSales, availQtyC, accumulatesBackorder(r.floor_mat_type as string | null),
        );
        const carryoverC = backorderC >= 1 ? 0 : Math.max(0, availQtyC - estSales);
        const invLifeC = inventoryLifeDays(carryoverC, dailyRate, seasonalFactor);

        const sodFromThis = invLifeC !== null ? addSheetDays(eta, invLifeC) : null;
        const estSodC: string | null = (!qty || carryoverC === 0)
          ? prevSod
          : sodFromThis === null
            ? null
            : (prevSod && prevSod > sodFromThis ? prevSod : sodFromThis);
        const planSodC = sodFromThis;

        containersObj[c.name] = {
          ...(raw ?? { item_id: null, cbm_unit: null, inbound_qty: null, cbm: 0, eta }),
          open_orders: openOrders,
          avail_qty: availQtyC,
          est_sales: estSales,
          backorder: backorderC,
          carryover: carryoverC,
          inv_life: invLifeC,
          est_sod: estSodC,
          plan_sod: planSodC,
        };

        prevCarryover = carryoverC;
        prevBackorder = backorderC;
        prevSod = estSodC;
        prevEta = eta;
      }

      return {
        container_info: containerInfo,
        cbm: (r.cbm_unit as number) ?? 0,
        cbm_per_unit: (r.cbm_per_unit as number) ?? 0,
        case_qty: (r.case_qty as number) ?? 1,
        moq: (r.moq as number) ?? 1,
        order_multiple: (r.order_multiple as number) ?? (r.moq as number) ?? 1,
        seat, no, color, tone,
        back,
        // TBD went on 2026-12-24: Workbench has no such status, it is Discontinued.
        sales_status: (r.sales_status === "TBD" ? "Discontinued" : r.sales_status) as DemandRow["sales_status"],
        floor_mat_type: (r.floor_mat_type as DemandRow["floor_mat_type"]) ?? null,
        category_code: categoryCode,
        sku: rowSku,
        ...(rolledUpFrom ? { rolled_up_from: rolledUpFrom } : {}),
        ...(referenceRow ? { sales_reference_sku: referenceSku!, sales_reference_pct: reference!.pct } : {}),
        west_stock: warehouseStock(stock.west_stock),
        east_stock: warehouseStock(stock.east_stock),
        west_available_stock: warehouseStock(stock.west_available_stock),
        east_available_stock: warehouseStock(stock.east_available_stock),
        transit_stock: stock.transit_stock,
        fullerton_stock: warehouseStock(stock.fullerton_stock),
        canary_stock: warehouseStock(stock.canary_stock),
        ttm_stock: warehouseStock(stock.ttm_stock),
        ttm_jeff_stock: warehouseStock(stock.ttm_jeff_stock),
        dream_trans_stock: warehouseStock(stock.dream_trans_stock),
        linkone_stock: warehouseStock(stock.linkone_stock),
        fullerton_available_stock: warehouseStock(stock.fullerton_available_stock),
        canary_available_stock: warehouseStock(stock.canary_available_stock),
        ttm_available_stock: warehouseStock(stock.ttm_available_stock),
        ttm_jeff_available_stock: warehouseStock(stock.ttm_jeff_available_stock),
        dream_trans_available_stock: warehouseStock(stock.dream_trans_available_stock),
        linkone_available_stock: warehouseStock(stock.linkone_available_stock),
        total_stock: totalStock,
        stock_mode: "available",
        west_90d, west_60d, west_30d, west_15d, west_7d, west_30d_pre,
        east_90d, east_60d, east_30d, east_15d, east_7d, east_30d_pre,
        fba_90d_sales, fba_60d_sales, fba_30d_sales, fba_15d_sales, fba_7d_sales, fba_30d_pre,
        avg_daily_prev: Math.round(avg_daily_prev * 100) / 100,
        avg_daily_real: Math.round(avg_daily_real * 100) / 100,
        avg_daily_curr: Math.round(avg_daily_curr * 100) / 100,
        east_avg_prev: Math.round(east_avg_prev * 100) / 100,
        east_avg_real: Math.round(east_avg_real * 100) / 100,
        east_avg_curr: Math.round(east_avg_curr * 100) / 100,
        fba_avg_prev: Math.round(fba_avg_prev * 100) / 100,
        fba_avg_real: Math.round(fba_avg_real * 100) / 100,
        fba_avg_curr: Math.round(fba_avg_curr * 100) / 100,
        west_fbm_30d, east_fbm_30d, fba_30d, total_30d,
        total_avg_prev: isCarCover ? total_avg_prev : Math.round(total_avg_prev * 100) / 100,
        total_avg_real: isCarCover ? total_avg_real : Math.round(total_avg_real * 100) / 100,
        total_avg_curr: isCarCover ? total_avg_curr : Math.round(total_avg_curr * 100) / 100,
        total_avg_curr_auto: isCarCover ? total_avg_curr_auto : Math.round(total_avg_curr_auto * 100) / 100,
        total_avg_curr_override,
        total_avg_curr_min,
        total_avg_curr_min_applied,
        ...(fixed_size
          ? {
              fixed_size: true,
              total_avg_curr_calculated: isCarCover ? total_avg_curr_calculated : Math.round(total_avg_curr_calculated * 100) / 100,
            }
          : {}),
        ...(held.applied
          ? { sales_hold: { value: held.value, stage: Number(r.sales_hold_stage ?? 0), since: (r.sales_hold_since as string | null) ?? null } }
          : {}),
        // Replacing Soon page: the auto-fill calculations cap this SKU at the
        // registered inventory life. Null when the SKU is not registered.
        replacing_soon_days: r.replacing_soon_days == null ? null : Number(r.replacing_soon_days),
        replacing_soon_replacement_sku: (r.replacing_soon_replacement_sku as string | null) ?? null,
        replacing_soon_note: (r.replacing_soon_note as string | null) ?? null,
        total_avg_prev_override,
        total_avg_real_override,
        total_avg_prev_auto: isCarCover ? total_avg_prev_auto : Math.round(total_avg_prev_auto * 100) / 100,
        total_avg_real_auto: isCarCover ? total_avg_real_auto : Math.round(total_avg_real_auto * 100) / 100,
        oos_days_90d, oos_lost_demand_90d,
        total_inbound_qty: r.total_inbound_qty as number | null,
        containers_list: (r.containers_list as string | null) ?? null,
        next_eta: (r.next_eta as string | null) ?? null,
        remaining: availStockMap.get(masterSku)?.remaining ?? 0,
        mistake: availStockMap.get(masterSku)?.mistake ?? 0,
        memo: (r.memo as string | null) ?? null,
        sod,
        sod_days_raw,
        containers: query.includeContainers ? containersObj : {},
      } as DemandRow;
    });

    // ── Floor mat sets ───────────────────────────────────────────────────
    //
    // A floor mat Master Set SKU can be assembled from loose 1st / 2nd Row
    // components. The sets that current component stock makes ("Loose Sets On
    // Hand") count as the master's own stock, so they are added to Total Stock
    // here and S.O.D. is redone from the new total. Sets that incoming
    // containers will make depend on the container quantities on screen and
    // are worked out in the grid (see src/lib/planning/floor-mat-dashboard.ts).
    const floorMatRows = rows.filter((row) => row.category_code === "FM");
    if (floorMatRows.length > 0) {
      const sets = await FloorMatSetRepository.findBySkus(floorMatRows.map((row) => row.sku));
      for (const row of floorMatRows) {
        const set = sets.get(row.sku);
        if (set) row.fm_set = set;
      }
      const view = sets.size > 0 ? buildFloorMatView(rows, [], () => 0) : null;
      for (const row of view ? floorMatRows : []) {
        const onHand = view!.result.masters.get(row.sku)?.pairs[0] ?? 0;
        if (onHand <= 0) continue;
        row.loose_sets_on_hand = onHand;
        row.total_stock += onHand;
        const rates = sodRatesBySku.get(row.sku);
        row.sod_days_raw = sodDaysRawFor(row.total_stock, row.back, rates?.rawAvgReal ?? 0);
        row.sod = sodDateFor(row.total_stock, rates?.avgReal ?? 0);
      }
    }

    const data: DemandPlanningData = {
      containers, rows, pinned_rows: [], last_sync: lastSync,
      sales_synced_at: salesSyncedAt,
      as_of: todayStr,
      inventory_historical: invMap.size > 0,
      inventory_by_warehouse: stockFromWorkbench,
      inventory_snapshot_date: inventorySnapshotDate,
      inventory_history_min_date: inventoryHistoryMinDate,
      sales_history_min_date: velocityMinDate,
      as_of_min_date: asOfMinDate,
    };
    const response = { success: true as const, data };
    setPlanningDashboardCache(
      query.mode, response, query.includeContainers, isToday ? undefined : todayStr,
      query.includeDrafts, categoryCacheKey(query.categoryCodes), query.rawContainers, salesWeightsCacheKey,
    );

    return { data, cacheStatus: "MISS" };
  },

  // ─── Stats refresh ("Sync" pipeline) ────────────────────────────────

  async refreshStats(rawWeights: { salesWindowWeights?: unknown; oosLostDemandWeights?: unknown }): Promise<RefreshStatsResult | null> {
    const salesWindowWeights: SalesWindowWeights = rawWeights.salesWindowWeights
      ? normalizeSalesWindowWeights(rawWeights.salesWindowWeights)
      : DEFAULT_SALES_WINDOW_WEIGHTS;
    const oosLostDemandWeights: OosLostDemandWeights = rawWeights.oosLostDemandWeights
      ? normalizeOosLostDemandWeights(rawWeights.oosLostDemandWeights)
      : DEFAULT_OOS_LOST_DEMAND_WEIGHTS;

    // ── Step 0: Velocity snapshot ────────────────────────────────────
    // Steps 2 and 5 read fc_velocity_*_snapshot, which until this step was
    // refreshed only by the Velocity page's own Sync button. This job then
    // aggregated whatever snapshot that page had last pulled — days old in
    // practice — while the Velocity page re-aggregated a snapshot the user
    // had just refreshed. Same SKU, same windows, different numbers
    // (CC-CC-15-DGCH05-BKRD-STR on 11/02: West 7D 4 here vs 8 there, the
    // snapshot here being from 10/28). Pull the snapshot first so both
    // pages derive from the same rows.
    const velocitySync = await syncVelocitySnapshot();
    if (velocitySync === null) return null; // no lookup DB connection available

    // ── Step 1: Inventory ────────────────────────────────────────────
    // Workbench's stock (workbench-stock/service.ts), or the ShipHero feed
    // when the env says so. A Workbench that could not be read gives no rows
    // and the stock columns stay as the last Sync left them.
    const stock = await WorkbenchStockService.readForSync();
    if (stock === null) return null; // no lookup DB connection available
    const invRows = stock.rows;

    const invCols = ["master_sku", "west_stock", "east_stock", "total_stock", "back", "west_available_stock", "east_available_stock", "fullerton_stock", "canary_stock", "ttm_stock", "ttm_jeff_stock", "dream_trans_stock", "linkone_stock", "fullerton_available_stock", "canary_available_stock", "ttm_available_stock", "ttm_jeff_available_stock", "dream_trans_available_stock", "linkone_available_stock"];
    const invUpdate = `west_stock                    = EXCLUDED.west_stock,
       east_stock                    = EXCLUDED.east_stock,
       total_stock                   = EXCLUDED.total_stock,
       back                          = EXCLUDED.back,
       west_available_stock          = EXCLUDED.west_available_stock,
       east_available_stock          = EXCLUDED.east_available_stock,
       fullerton_stock               = EXCLUDED.fullerton_stock,
       canary_stock                  = EXCLUDED.canary_stock,
       ttm_stock                     = EXCLUDED.ttm_stock,
       ttm_jeff_stock                = EXCLUDED.ttm_jeff_stock,
       dream_trans_stock             = EXCLUDED.dream_trans_stock,
       linkone_stock                 = EXCLUDED.linkone_stock,
       fullerton_available_stock     = EXCLUDED.fullerton_available_stock,
       canary_available_stock        = EXCLUDED.canary_available_stock,
       ttm_available_stock           = EXCLUDED.ttm_available_stock,
       ttm_jeff_available_stock      = EXCLUDED.ttm_jeff_available_stock,
       dream_trans_available_stock   = EXCLUDED.dream_trans_available_stock,
       linkone_available_stock       = EXCLUDED.linkone_available_stock,
       calculated_at                 = NOW(),
       updated_at                    = NOW()`;
    await Promise.all([
      DemandPlanningRepository.batchUpsert("shipcore.fc_stats", invRows, invCols, invUpdate),
      DemandPlanningRepository.batchUpsert("shipcore.fc_stats_custom", invRows, invCols, invUpdate),
    ]);

    // A SKU Workbench's stock does not list holds nothing: Workbench's stock is
    // the stock. Not under the feed, which never cleared, and not when the
    // read gave no rows.
    let stockCleared = 0;
    if (stock.source === "workbench") {
      const stockSkus = invRows.map((row) => String(row.master_sku));
      const stockCols = invCols.filter((column) => column !== "master_sku");
      const [cleared] = await Promise.all([
        DemandPlanningRepository.clearStockNotIn("shipcore.fc_stats", stockSkus, stockCols),
        DemandPlanningRepository.clearStockNotIn("shipcore.fc_stats_custom", stockSkus, stockCols),
      ]);
      stockCleared = cleared;
    }

    // ── The SKU list and status are Workbench's ──────────────────────
    // Before Step 1a, which gives a row to every Active SKU: a product made
    // Active in Workbench shows after this Sync, and one made Inactive there
    // gets no new row (workbench-products/service.ts).
    let workbenchProducts = await WorkbenchProductService.apply();

    // ── Step 1a: a row for every Active SKU ──────────────────────────
    // Before the transit reconciliation below, which only updates rows that
    // exist: a SKU with neither stock nor sales would miss its transit stock.
    const statsRowsAdded = await DemandPlanningRepository.insertMissingStatsRows();

    // Reconcile the denormalized dashboard values on every manual Sync. The
    // targeted transit-record APIs keep individual SKUs current, while this
    // full pass repairs historical drift or out-of-band database changes.
    await TransitStockRepository.syncAllStats();

    // ── Step 1b: OOS episodes ────────────────────────────────────────
    const oosEpisodeRows = (await DemandPlanningRepository.getOosEpisodes()).map((r) => ({
      master_sku: r.master_sku,
      oos_started_on: r.oos_started_on,
      back_in_stock_on: r.back_in_stock_on,
      synced_at: new Date(),
    })) as Record<string, unknown>[];
    await DemandPlanningRepository.batchUpsert(
      "shipcore.fc_inventory_history_snapshot",
      oosEpisodeRows,
      ["master_sku", "oos_started_on", "back_in_stock_on", "synced_at"],
      `back_in_stock_on = EXCLUDED.back_in_stock_on,
       synced_at        = EXCLUDED.synced_at`,
      ["master_sku", "oos_started_on"],
    );

    // ── Step 4: OOS days in the last 90 days ─────────────────────────
    const oosAggRows = (await DemandPlanningRepository.getOosAgg()) as Record<string, unknown>[];
    const oosAggCols = ["master_sku", "oos_days_90d"];
    const oosAggUpdate = `oos_days_90d = EXCLUDED.oos_days_90d, updated_at = NOW()`;
    await Promise.all([
      DemandPlanningRepository.batchUpsert("shipcore.fc_stats", oosAggRows, oosAggCols, oosAggUpdate),
      DemandPlanningRepository.batchUpsert("shipcore.fc_stats_custom", oosAggRows, oosAggCols, oosAggUpdate),
    ]);

    // ── Step 5: OOS lost demand ───────────────────────────────────────
    type CategoryRatioRow = { category_code: string; shopify_90d: number; amazon_90d: number; ebay_90d: number; walmart_90d: number };
    function autoWeightsByCategory(rows: CategoryRatioRow[]): Record<string, { amazon: number; ebay: number; walmart: number }> {
      const result: Record<string, { amazon: number; ebay: number; walmart: number }> = {};
      for (const row of rows) {
        const shopify90d = Math.max(Number(row.shopify_90d), 1);
        result[row.category_code] = {
          amazon: Number(row.amazon_90d) / shopify90d,
          ebay: Number(row.ebay_90d) / shopify90d,
          walmart: Number(row.walmart_90d) / shopify90d,
        };
      }
      return result;
    }
    type LostDemandRawRow = {
      master_sku: string; category_code: string; clipped_days: number;
      shopify_qty: number; amazon_qty: number; ebay_qty: number; walmart_qty: number;
    };
    function computeLostDemandBySku(
      rows: LostDemandRawRow[],
      autoWeights: Record<string, { amazon: number; ebay: number; walmart: number }>,
    ): Record<string, unknown>[] {
      const totals = new Map<string, number>();
      for (const row of rows) {
        const cat: CategoryKey = row.category_code === "CC" ? "CC" : row.category_code === "FM" ? "FM" : row.category_code === "SWC" ? "SWC" : "SC";
        const override = oosLostDemandWeights[cat];
        const auto = autoWeights[cat] ?? { amazon: 0, ebay: 0, walmart: 0 };
        const wAmazon = override.amazon ?? auto.amazon;
        const wEbay = override.ebay ?? auto.ebay;
        const wWalmart = override.walmart ?? auto.walmart;
        const shopifyQty = Number(row.shopify_qty);
        const lostAmazon = Math.max(0, shopifyQty * wAmazon - Number(row.amazon_qty));
        const lostEbay = Math.max(0, shopifyQty * wEbay - Number(row.ebay_qty));
        const lostWalmart = Math.max(0, shopifyQty * wWalmart - Number(row.walmart_qty));
        totals.set(row.master_sku, (totals.get(row.master_sku) ?? 0) + lostAmazon + lostEbay + lostWalmart);
      }
      return Array.from(totals, ([master_sku, total]) => ({
        master_sku,
        oos_lost_demand_90d: Math.round(total * 100) / 100,
      }));
    }

    const [lostDemandLinkRows, lostDemandCustomRows, linkRatioRows, customRatioRows] = await Promise.all([
      DemandPlanningRepository.getOosLostDemandRaw("link"),
      DemandPlanningRepository.getOosLostDemandRaw("custom"),
      DemandPlanningRepository.getCategoryChannelRatio("link"),
      DemandPlanningRepository.getCategoryChannelRatio("custom"),
    ]);
    const lostDemandCols = ["master_sku", "oos_lost_demand_90d"];
    const lostDemandUpdate = `oos_lost_demand_90d = EXCLUDED.oos_lost_demand_90d, updated_at = NOW()`;
    await Promise.all([
      DemandPlanningRepository.batchUpsert("shipcore.fc_stats", computeLostDemandBySku(lostDemandLinkRows, autoWeightsByCategory(linkRatioRows)), lostDemandCols, lostDemandUpdate),
      DemandPlanningRepository.batchUpsert("shipcore.fc_stats_custom", computeLostDemandBySku(lostDemandCustomRows, autoWeightsByCategory(customRatioRows)), lostDemandCols, lostDemandUpdate),
    ]);

    // ── Step 2: Sales velocity ────────────────────────────────────────
    const planningDate = planningLocalDateString();
    await DemandPlanningRepository.zeroVelocityColumns();

    const [linkRows, customRows] = await Promise.all([
      DemandPlanningRepository.getSalesVelocity("link", planningDate),
      DemandPlanningRepository.getSalesVelocity("custom", planningDate),
    ]);

    const salesCols = [
      "master_sku", "sales_status",
      "west_90d", "west_60d", "west_30d", "west_15d", "west_7d", "west_30d_pre",
      "east_90d", "east_60d", "east_30d", "east_15d", "east_7d", "east_30d_pre",
      "fba_90d_sales", "fba_60d_sales", "fba_30d_sales", "fba_15d_sales", "fba_7d_sales", "fba_30d_pre",
      "avg_daily_real", "avg_daily_prev", "avg_daily_curr",
      "east_avg_real", "east_avg_prev", "east_avg_curr",
      "total_avg_prev", "total_avg_real", "total_avg_curr",
      "west_fbm_30d", "east_fbm_30d", "total_30d",
      "fba_avg_prev", "fba_avg_real", "fba_avg_curr", "fba_30d",
    ];
    const salesUpdateSet = `
      sales_status    = EXCLUDED.sales_status,
      west_90d        = EXCLUDED.west_90d,
      west_60d        = EXCLUDED.west_60d,
      west_30d        = EXCLUDED.west_30d,
      west_15d        = EXCLUDED.west_15d,
      west_7d         = EXCLUDED.west_7d,
      west_30d_pre    = EXCLUDED.west_30d_pre,
      east_90d        = EXCLUDED.east_90d,
      east_60d        = EXCLUDED.east_60d,
      east_30d        = EXCLUDED.east_30d,
      east_15d        = EXCLUDED.east_15d,
      east_7d         = EXCLUDED.east_7d,
      east_30d_pre    = EXCLUDED.east_30d_pre,
      fba_90d_sales   = EXCLUDED.fba_90d_sales,
      fba_60d_sales   = EXCLUDED.fba_60d_sales,
      fba_30d_sales   = EXCLUDED.fba_30d_sales,
      fba_15d_sales   = EXCLUDED.fba_15d_sales,
      fba_7d_sales    = EXCLUDED.fba_7d_sales,
      fba_30d_pre     = EXCLUDED.fba_30d_pre,
      avg_daily_real  = EXCLUDED.avg_daily_real,
      avg_daily_prev  = EXCLUDED.avg_daily_prev,
      avg_daily_curr  = EXCLUDED.avg_daily_curr,
      east_avg_real   = EXCLUDED.east_avg_real,
      east_avg_prev   = EXCLUDED.east_avg_prev,
      east_avg_curr   = EXCLUDED.east_avg_curr,
      total_avg_prev  = EXCLUDED.total_avg_prev,
      total_avg_real  = EXCLUDED.total_avg_real,
      total_avg_curr  = EXCLUDED.total_avg_curr,
      west_fbm_30d    = EXCLUDED.west_fbm_30d,
      east_fbm_30d    = EXCLUDED.east_fbm_30d,
      total_30d       = EXCLUDED.total_30d,
      fba_avg_prev    = EXCLUDED.fba_avg_prev,
      fba_avg_real    = EXCLUDED.fba_avg_real,
      fba_avg_curr    = EXCLUDED.fba_avg_curr,
      fba_30d         = EXCLUDED.fba_30d,
      calculated_at   = NOW(),
      updated_at      = NOW()`;

    for (const r of [...linkRows, ...customRows]) {
      const categoryCode = forecastCategoryCodeForSku(String(r.master_sku));
      const wPrev = Number(r.avg_daily_prev);
      const wReal = weightedDailyAverage(
        Number(r.west_90d), Number(r.west_60d), Number(r.west_30d), Number(r.west_30d_pre), Number(r.west_15d), Number(r.west_7d), salesWindowWeights,
      );
      const ePrev = Number(r.east_avg_prev);
      const eReal = weightedDailyAverage(
        Number(r.east_90d), Number(r.east_60d), Number(r.east_30d), Number(r.east_30d_pre), Number(r.east_15d), Number(r.east_7d), salesWindowWeights,
      );
      const fbaPrev = Number(r.fba_avg_prev ?? 0);
      const fbaReal = weightedDailyAverage(
        Number(r.fba_90d ?? 0), Number(r.fba_60d ?? 0), Number(r.fba_30d ?? 0), Number(r.fba_30d_pre ?? 0),
        Number(r.fba_15d ?? 0), Number(r.fba_7d ?? 0), FBA_SALES_WINDOW_WEIGHTS,
      );
      const wCurr = currentDailyAverage(wPrev, wReal, categoryCode);
      const eCurr = currentDailyAverage(ePrev, eReal, categoryCode);
      const isCarCover = categoryCode === "CC";
      const fbmPrev = isCarCover ? Math.max(0.01, wPrev + ePrev) : wPrev + ePrev;
      const fbmReal = isCarCover
        ? weightedDailyAverage(
            Number(r.west_90d) + Number(r.east_90d),
            Number(r.west_60d) + Number(r.east_60d),
            Number(r.west_30d) + Number(r.east_30d),
            Number(r.west_30d_pre) + Number(r.east_30d_pre),
            Number(r.west_15d) + Number(r.east_15d),
            Number(r.west_7d) + Number(r.east_7d),
            salesWindowWeights,
          )
        : wReal + eReal;
      const fbmCurr = isCarCover ? currentDailyAverage(fbmPrev, fbmReal, categoryCode) : wCurr + eCurr;
      const fbaCurr = currentDailyAverage(fbaPrev, fbaReal, categoryCode);

      r.avg_daily_prev = wPrev;
      r.avg_daily_real = wReal;
      r.east_avg_prev = ePrev;
      r.east_avg_real = eReal;
      r.avg_daily_curr = wCurr;
      r.east_avg_curr = eCurr;
      // Floor mats: West only, as on the dashboard (see getDashboardData).
      const isFloorMat = categoryCode === "FM";
      r.total_avg_prev = isFloorMat ? wPrev : fbmPrev + fbaPrev;
      r.total_avg_real = isFloorMat ? wReal : fbmReal + fbaReal;
      r.total_avg_curr = isFloorMat ? wCurr : fbmCurr + fbaCurr;
      r.fba_avg_prev = fbaPrev;
      r.fba_avg_real = fbaReal;
      r.fba_avg_curr = fbaCurr;
      r.fba_90d_sales = Number(r.fba_90d ?? 0);
      r.fba_60d_sales = Number(r.fba_60d ?? 0);
      r.fba_30d_sales = Number(r.fba_30d ?? 0);
      r.fba_15d_sales = Number(r.fba_15d ?? 0);
      r.fba_7d_sales = Number(r.fba_7d ?? 0);
      r.fba_30d_pre = Number(r.fba_30d_pre ?? 0);

      const w90 = Number(r.west_90d), w60 = Number(r.west_60d), w30 = Number(r.west_30d);
      const w15 = Number(r.west_15d), w7 = Number(r.west_7d);
      const e90 = Number(r.east_90d), e60 = Number(r.east_60d), e30 = Number(r.east_30d);
      const e15 = Number(r.east_15d), e7 = Number(r.east_7d);
      // The 30d windows already include pre-orders (the *_30d_pre columns are a
      // breakdown of them), so nothing is added on top here.
      r.west_fbm_30d = fivePeriodThirtyDayAverage(w90, w60, w30, 0, w15, w7);
      r.east_fbm_30d = fivePeriodThirtyDayAverage(e90, e60, e30, 0, e15, e7);
      const fbm30d = fivePeriodThirtyDayAverage(
        w90 + e90, w60 + e60, w30 + e30, 0, w15 + e15, w7 + e7,
      );
      r.fba_30d = fivePeriodThirtyDayAverage(
        Number(r.fba_90d ?? 0), Number(r.fba_60d ?? 0), Number(r.fba_30d ?? 0), 0,
        Number(r.fba_15d ?? 0), Number(r.fba_7d ?? 0),
      );
      r.total_30d = (isCarCover
        ? fbm30d
        : (r.west_fbm_30d as number) + (r.east_fbm_30d as number)) + (r.fba_30d as number);
    }

    await Promise.all([
      DemandPlanningRepository.batchUpsert("shipcore.fc_stats", linkRows, salesCols, salesUpdateSet),
      DemandPlanningRepository.batchUpsert("shipcore.fc_stats_custom", customRows, salesCols, salesUpdateSet),
    ]);

    // ── Step 3a: Backfill fc_products for any master SKU with real
    // inventory/sales/pre-order data but no product row yet. Before this,
    // only a separate, manual "SKU Master" sync (inventory-only) could add
    // new SKUs to fc_products — a SKU with pre-order/sales velocity but no
    // inventory yet (a new color announced ahead of stock, say) never got
    // picked up there and stayed unclassified until someone happened to
    // notice. Reusing the rows already fetched above for Steps 1/2 costs no
    // extra query. insertMissingProducts only INSERTs where no row exists —
    // it never reactivates a SKU someone deliberately deactivated.
    const discoveredMasterSkus = [...new Set([
      ...invRows.map((r) => String(r.master_sku)),
      ...linkRows.map((r) => String(r.master_sku)),
      ...customRows.map((r) => String(r.master_sku)),
    ])];
    // Only the ones Workbench has a master product for: a code that is not
    // registered there is not a SKU here either. Its sales stay in the
    // snapshot and show once it is registered.
    const { inserted: productsBackfilled } = await SkuMasterRepository.insertMissingProducts(
      await WorkbenchProductService.registered(discoveredMasterSkus),
    );

    // ── Step 3b: Sync SWC SKUs into fc_products ──────────────────────
    await DemandPlanningRepository.upsertSwcProducts();

    // The SWC step above can add a steering wheel code found in sales as an
    // Active product. One that is not a Workbench master product is set
    // Inactive in this Sync, not the next.
    if (workbenchProducts.status === "applied") {
      const again = await WorkbenchProductService.apply();
      if (again.status === "applied") {
        workbenchProducts = {
          ...workbenchProducts,
          statusChanged: workbenchProducts.statusChanged + again.statusChanged,
          deactivated: workbenchProducts.deactivated + again.deactivated,
          notDeactivated: again.notDeactivated ?? workbenchProducts.notDeactivated,
          procurementChanged: workbenchProducts.procurementChanged + again.procurementChanged,
          procurementError: again.procurementError ?? workbenchProducts.procurementError,
        };
      }
    }

    await Promise.all([
      invalidatePlanningDashboardCache(),
      OosImpactService.invalidateAll(),
    ]);

    return {
      inventoryUpserted: invRows.length,
      linkSalesUpserted: linkRows.length,
      customSalesUpserted: customRows.length,
      productsBackfilled,
      statsRowsAdded,
      stockSource: stock.source,
      ...(stock.source === "kept" ? { stockKeptReason: stock.reason } : {}),
      stockCleared,
      workbenchProducts,
      velocityLinkUpserted: velocitySync.linkUpserted,
      velocityCustomUpserted: velocitySync.customUpserted,
      velocitySnapshotStale: velocitySync.stale,
    };
  },
};

export type RefreshStatsResult = {
  inventoryUpserted: number;
  linkSalesUpserted: number;
  customSalesUpserted: number;
  productsBackfilled: number;
  /** Active SKUs with neither stock nor sales that were given a stats row, so they show on the grid. */
  statsRowsAdded: number;
  /** Where this Sync's stock came from; `kept` when Workbench could not be read and no stock was written. */
  stockSource: "workbench" | "feed" | "kept";
  stockKeptReason?: string;
  /** SKUs whose stock was set to 0 because Workbench's stock does not list them. */
  stockCleared: number;
  /** The SKU list and status taken from Workbench's master products (workbench-products/service.ts). */
  workbenchProducts: WorkbenchProductApplyResult;
  /** Rows written to fc_velocity_link_snapshot / fc_velocity_custom_snapshot by Step 0. */
  velocityLinkUpserted: number;
  velocityCustomUpserted: number;
  /** True when Step 0 gave up waiting on a concurrent Velocity-page sync and
   *  the stats were computed from the snapshot as it already stood. */
  velocitySnapshotStale: boolean;
};

// How long Step 0 keeps retrying while someone else holds the velocity sync
// lock (a Sync click on the Velocity page). The incremental sync itself takes
// well under a minute, so three minutes covers a back-to-back full sync too.
const VELOCITY_SYNC_WAIT_MS = 3 * 60 * 1000;
const VELOCITY_SYNC_RETRY_MS = 2_500;

async function syncVelocitySnapshot(): Promise<{ linkUpserted: number; customUpserted: number; stale: boolean } | null> {
  const deadline = Date.now() + VELOCITY_SYNC_WAIT_MS;
  for (;;) {
    try {
      const { linkUpserted, customUpserted } = await VelocityService.runSync(false);
      return { linkUpserted, customUpserted, stale: false };
    } catch (error) {
      // Same contract as Step 1's `invRows === null`: no lookup DB, no refresh.
      if (error instanceof ServiceUnavailableError) return null;
      if (!(error instanceof SyncInProgressError)) throw error;
      // Someone is syncing from the Velocity page right now. Their pull is as
      // good as ours, so wait for the lock rather than failing the job; once
      // it frees, our own (now near-empty) incremental sync confirms the
      // snapshot is current. Past the deadline, compute from what is there
      // and say so in the result.
      if (Date.now() >= deadline) {
        console.warn("[demand-planning/refreshStats] velocity sync still held by another request; computing stats from the existing snapshot");
        return { linkUpserted: 0, customUpserted: 0, stale: true };
      }
      await new Promise((resolve) => setTimeout(resolve, VELOCITY_SYNC_RETRY_MS));
    }
  }
}
