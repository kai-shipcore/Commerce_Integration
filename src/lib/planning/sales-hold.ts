/**
 * Code Guide:
 * Sales hold for Fixed Size SKUs (fc_products.fixed_size, ticked on the SKU
 * Master page): products whose size does not change, so they never sell as a
 * Custom SKU. When one sells out, its sales fall for lack of stock, not for
 * lack of demand, so Demand Planning keeps its T.Avg current at the value it
 * had the day before, and carries that value forward day after day until the
 * SKU's own sales are back up to it. (Planning team, 2026-12-02. Until then
 * the team did this by hand with a floor on the Min Sales page.)
 *
 * Judged once per planning day (Los Angeles), by the first Demand Planning
 * Sync of that day:
 *
 *  - not held: out of stock and the calculated value is below yesterday's
 *    -> held at yesterday's value (red);
 *  - held, calculated value at or above the held value -> released;
 *  - held, not recovered, out of stock -> red;
 *  - held, not recovered, in stock -> one colour per week since the restock:
 *    orange, yellow, green, blue, indigo, then violet for as long as it lasts.
 *
 * The held value ranks with the Min Sales floor: T.Avg current is the higher
 * of the two, and a manual override still wins over both.
 *
 * Pure and client-safe.
 */

/** Stage 0 is out of stock; 1 to 6 are weeks back in stock without recovering. */
export const SALES_HOLD_STAGES = [
  { key: "red", fill: "#f87171", ko: "재고 0, 세일즈 감소", en: "Out of stock, sales down" },
  { key: "orange", fill: "#fb923c", ko: "재입고 1주차, 세일즈 미회복", en: "Restocked, week 1, sales not recovered" },
  { key: "yellow", fill: "#fde047", ko: "재입고 2주차, 세일즈 미회복", en: "Restocked, week 2, sales not recovered" },
  { key: "green", fill: "#4ade80", ko: "재입고 3주차, 세일즈 미회복", en: "Restocked, week 3, sales not recovered" },
  { key: "blue", fill: "#60a5fa", ko: "재입고 4주차, 세일즈 미회복", en: "Restocked, week 4, sales not recovered" },
  { key: "indigo", fill: "#818cf8", ko: "재입고 5주차, 세일즈 미회복", en: "Restocked, week 5, sales not recovered" },
  { key: "violet", fill: "#c084fc", ko: "재입고 6주차 이상, 세일즈 미회복", en: "Restocked, week 6 or later, sales not recovered" },
] as const;

export const SALES_HOLD_LAST_STAGE = SALES_HOLD_STAGES.length - 1;

export interface SalesHoldState {
  /** Yesterday's T.Avg current: the calculated value when not held, the frozen value when held. */
  referenceValue: number;
  /** Null when not held. */
  stage: number | null;
  /** First day of the hold (YYYY-MM-DD), null when not held. */
  heldSince: string | null;
  /** Day stock came back during the hold, null while out of stock or not held. */
  restockedOn: string | null;
  /** The planning day this state was judged on. */
  evaluatedOn: string;
}

export interface SalesHoldInput {
  /** Planning day (YYYY-MM-DD, Los Angeles). */
  date: string;
  /** T.Avg current as calculated from sales, before any hold, floor or override. */
  calculated: number;
  /** Stock on hand; transit is not counted. */
  stock: number;
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** The colour stage for a hold that has been back in stock since `restockedOn`. */
export function restockStage(restockedOn: string, date: string): number {
  const weeks = Math.floor(Math.max(0, daysBetween(restockedOn, date)) / 7);
  return Math.min(SALES_HOLD_LAST_STAGE, 1 + weeks);
}

/**
 * The next day's state. A state already judged on `input.date` is returned as
 * it is, so a second Sync on the same day changes nothing: comparing against a
 * value from minutes ago would never see a drop.
 */
export function evaluateSalesHold(previous: SalesHoldState | null, input: SalesHoldInput): SalesHoldState {
  const free: SalesHoldState = {
    referenceValue: input.calculated,
    stage: null,
    heldSince: null,
    restockedOn: null,
    evaluatedOn: input.date,
  };
  // First day as a Fixed Size SKU: nothing to compare with yet.
  if (!previous) return free;
  if (previous.evaluatedOn >= input.date) return previous;

  const outOfStock = input.stock <= 0;
  const held = previous.stage !== null;

  if (!held) {
    if (outOfStock && input.calculated < previous.referenceValue) {
      return {
        referenceValue: previous.referenceValue,
        stage: 0,
        heldSince: input.date,
        restockedOn: null,
        evaluatedOn: input.date,
      };
    }
    return free;
  }

  // Recovered: the SKU's own sales are back up to the held value.
  if (input.calculated >= previous.referenceValue) return free;

  if (outOfStock) {
    return { ...previous, stage: 0, restockedOn: null, evaluatedOn: input.date };
  }
  const restockedOn = previous.restockedOn ?? input.date;
  return { ...previous, stage: restockStage(restockedOn, input.date), restockedOn, evaluatedOn: input.date };
}

export interface AppliedSalesHold {
  value: number;
  /** True only when the held value replaced a lower calculated one. */
  applied: boolean;
}

/**
 * The calculated T.Avg current with a hold on top. A SKU whose sales are back
 * above the held value reads as calculated at once, without waiting for the
 * next day's judgement to release it.
 */
export function applySalesHold(calculated: number, heldValue: number | null | undefined): AppliedSalesHold {
  if (heldValue === null || heldValue === undefined || !Number.isFinite(heldValue)) {
    return { value: calculated, applied: false };
  }
  if (calculated < heldValue) return { value: heldValue, applied: true };
  return { value: calculated, applied: false };
}

/** Clamps a stored stage onto SALES_HOLD_STAGES. */
export function salesHoldStage(stage: number): (typeof SALES_HOLD_STAGES)[number] {
  const index = Math.min(SALES_HOLD_LAST_STAGE, Math.max(0, Math.trunc(stage)));
  return SALES_HOLD_STAGES[index];
}

/** The row fields the grid needs to show a hold. */
export interface SalesHoldRow {
  sales_hold?: { value: number; stage: number; since: string | null };
  total_avg_curr_calculated?: number;
  total_avg_curr_override?: number | null;
  total_avg_curr_min_applied?: boolean;
}

/**
 * The hold the T.Avg current cell is showing, or null. A manual override, or a
 * Min Sales floor above the held value, is what the cell shows instead, so the
 * hold's colour would then describe a number that is not on screen.
 */
export function shownSalesHold(row: SalesHoldRow | null | undefined): NonNullable<SalesHoldRow["sales_hold"]> | null {
  if (!row?.sales_hold) return null;
  if (row.total_avg_curr_override != null || row.total_avg_curr_min_applied) return null;
  return row.sales_hold;
}

/** Cell fill for a shown hold, or null. */
export function salesHoldFill(row: SalesHoldRow | null | undefined): string | null {
  const hold = shownSalesHold(row);
  return hold ? salesHoldStage(hold.stage).fill : null;
}

/** Tooltip for a shown hold, or null. */
export function salesHoldTitle(row: SalesHoldRow | null | undefined, pick: (ko: string, en: string) => string): string | null {
  const hold = shownSalesHold(row);
  if (!hold) return null;
  const stage = salesHoldStage(hold.stage);
  const calculated = row?.total_avg_curr_calculated ?? 0;
  const since = hold.since ? pick(` (${hold.since}부터)`, ` (since ${hold.since})`) : "";
  return pick(
    `세일즈 고정: ${stage.ko}${since}\n실제 계산값 ${calculated} → 고정값 ${hold.value} (Fixed Size SKU)`,
    `Sales held: ${stage.en}${since}\nCalculated ${calculated} → held at ${hold.value} (Fixed Size SKU)`,
  );
}
