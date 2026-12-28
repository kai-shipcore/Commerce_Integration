import { carCoverSegments, isCarCoverSku } from "./sku-format";
import type { SeasonalFactors } from "./seasonal-factors";
import { DEFAULT_SALES_WINDOW_WEIGHTS, type SalesWindowWeights } from "./sales-window-weights";

const MONTH_KEYS_FC = [
  "jan", "feb", "mar", "apr", "may", "jun",
  "jul", "aug", "sep", "oct", "nov", "dec",
] as const;

export function projectInventoryLifeDays(
  carryover: number,
  dailyRate: number,
  startDateStr: string,
  seasonalFactors: SeasonalFactors,
  maxDays = 730,
): number | null {
  if (carryover <= 0) return 0;
  if (dailyRate <= 0) return null;

  let remaining = carryover;
  let date = new Date(startDateStr + "T00:00:00Z");
  let totalDays = 0;

  while (totalDays < maxDays) {
    const month = date.getUTCMonth();
    const factor = seasonalFactors[MONTH_KEYS_FC[month]] ?? 1;
    const adjRate = dailyRate * factor;

    const lastDayOfMonth = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    const daysLeftInMonth = lastDayOfMonth - date.getUTCDate() + 1;
    const daysToCheck = Math.min(daysLeftInMonth, maxDays - totalDays);

    if (adjRate > 0) {
      const daysToDeplete = remaining / adjRate;
      if (daysToDeplete <= daysToCheck) {
        return totalDays + Math.ceil(daysToDeplete);
      }
      remaining -= adjRate * daysToCheck;
    }

    totalDays += daysToCheck;
    date = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
  }

  return null;
}

export type ForecastCategoryCode = "SC" | "CC" | "FM";

export function forecastCategoryCodeForSku(sku: string): ForecastCategoryCode {
  const normalized = sku.toUpperCase();
  if (isCarCoverSku(normalized)) return "CC";
  if (normalized.startsWith("CA-FM-") || normalized.split("-").includes("FM")) return "FM";
  return "SC";
}

export function currentDailyAverage(prev: number, real: number, _categoryCode?: ForecastCategoryCode): number {
  void _categoryCode;
  if (prev === 0) return real;
  const change = Math.abs((real - prev) / prev);
  if (change < 0.5) return prev * 0.1 + real * 0.9;
  return prev * 0.3 + real * 0.7;
}

export function fivePeriodThirtyDayAverage(
  sales90d: number,
  sales60d: number,
  sales30d: number,
  preorder30d: number,
  sales15d: number,
  sales7d: number,
): number {
  return Math.ceil(
    (
      sales90d / 90 * 30
      + sales60d / 60 * 30
      + sales30d
      + preorder30d
      + sales15d / 15 * 30
      + sales7d / 7 * 30
    ) / 5,
  );
}

export function weightedDailyAverage(
  sales90d: number,
  sales60d: number,
  sales30d: number,
  preorder30d: number,
  sales15d: number,
  sales7d: number,
  weights: SalesWindowWeights = DEFAULT_SALES_WINDOW_WEIGHTS,
): number {
  return Math.max(
    0.01,
    sales90d / 90 * weights.d90
      + sales60d / 60 * weights.d60
      + sales30d / 30 * weights.d30
      + preorder30d / 30 * weights.pre
      + sales15d / 15 * weights.d15
      + sales7d / 7 * weights.d7,
  );
}

export function inventoryLifeDays(carryover: number, dailyRate: number, seasonalFactor: number): number | null {
  const adjustedDailyRate = dailyRate * seasonalFactor;
  return adjustedDailyRate > 0 ? carryover / adjustedDailyRate : null;
}

/**
 * Google Sheet BF (Base Back Order): no recent sales means no back order.
 *
 * That rule guards against a *derived* back order — negative available stock
 * read as unmet demand on a SKU nobody is buying. It must not erase a back
 * order that `fc_stats.back` actually records, which is an order someone
 * placed. Without the override, a SKU out of stock long enough to accumulate
 * back orders reports none, because being out of stock is what drove its
 * 30-day sales to zero in the first place.
 *
 * `recordedBackorder` is in positive units, i.e. `-row.back`.
 *
 * Only the part the stock on hand does not fill is owed. `availableQty` is
 * stock less the recorded back order, so stock that fills it has already been
 * spent on it there. Returning the whole recorded quantity took it off twice
 * wherever nothing was left over: Total Stock 2 with Back -2 read Avail 0 at
 * Base, then -2 at the next container (`CA-FM-80-FS-14123-BK-1TO`,
 * 2026-12-28).
 */
export function baselineBackorderQty(
  availableQty: number,
  total30d: number,
  recordedBackorder = 0,
): number {
  if (recordedBackorder > 0) return Math.min(recordedBackorder, Math.max(0, -availableQty));
  return total30d <= 0 ? 0 : Math.max(0, -availableQty);
}

/** Car Cover's source sheet suppresses back orders for the `-03-` SKU family. */
export function isCarCover03Sku(sku: string): boolean {
  const normalized = sku.toUpperCase();
  return isCarCoverSku(normalized) && normalized.includes("-03-");
}

export function sheetBaselineBackorderQty(
  sku: string,
  availableQty: number,
  total30d: number,
  recordedBackorder = 0,
): number {
  return isCarCover03Sku(sku) ? 0 : baselineBackorderQty(availableQty, total30d, recordedBackorder);
}

/** A Fabric 15 (Pongee) car cover, in either SKU format. */
export function isCarCover15Sku(sku: string): boolean {
  const segments = carCoverSegments(sku);
  return segments !== null && segments.parts[segments.fabric] === "15";
}

/**
 * Mirrors the sheet's Est. Sales formula for each container interval:
 *
 *   Car Cover Fabric 03   the projection, capped at the stock before this
 *                         container's own quantity
 *   Car Cover Fabric 15   days × daily average × seasonal factor, with or
 *                         without stock (planning team, 2026-12-03)
 *   any other car cover   0 while nothing is available, else the projection
 *   everything else       the projection (SWC included)
 *
 * Fabric 15 used to fall under the zero-stock rule too. A sold-out SKU then
 * projected no sales, so it built no Back Order and the next container's
 * automatic order had nothing to add for it.
 *
 * The result is a whole number. The chain used to carry it as a decimal and
 * round Avail Qty, Est. Sales and Carry over independently at display time,
 * so the three cells did not add up: 15.6 / 0.3 / 15.3 drew as 16 / 0 / 15,
 * a unit that seemed to vanish and then reappear a few containers later.
 * Rounding here, once, means Carry over = Avail − Est. Sales holds on screen
 * and the integer carries cleanly into the next container.
 */
export function sheetContainerEstimatedSales(
  sku: string,
  daysBetween: number,
  dailyRate: number,
  seasonalFactor: number,
  availableQty: number,
  inboundQty: number,
): number {
  const projectedSales = daysBetween * dailyRate * seasonalFactor;
  if (isCarCover03Sku(sku)) {
    return Math.round(Math.min(projectedSales, Math.max(availableQty - inboundQty, 0)));
  }
  if (isCarCoverSku(sku) && !isCarCover15Sku(sku) && availableQty === 0) return 0;
  return Math.round(projectedSales);
}

/**
 * A container's back order. With no recent sales the forecast-derived
 * shortfall is still suppressed (the BF rule), but a back order carried in
 * from the previous container stays owed until a container covers it.
 * Returning 0 there dropped a recorded back order at the first container
 * after Base, so every later container's auto-fill saw nothing to ship.
 */
export function sheetContainerBackorderQty(
  sku: string,
  total30d: number,
  estimatedSales: number,
  availableQty: number,
  /**
   * False for rows whose back order must not grow with forecast sales (floor
   * mat 1st / 2nd Row components, see accumulatesBackorder): they show only
   * the live back order still unfilled after this container, never a
   * projected shortfall.
   */
  accumulates = true,
): number {
  if (isCarCover03Sku(sku)) return 0;
  if (total30d <= 0 || !accumulates) return Math.max(0, -availableQty);
  return Math.max(0, estimatedSales - availableQty);
}
