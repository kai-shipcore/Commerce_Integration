/**
 * Quantity planning behind the Demand Planning grid's automatic order dialogs
 * (fixed target days, and per-group target days by sales range).
 *
 * Each SKU is ordered up to `adjDaily * targetDays + backorder - remainingAtArrival`,
 * rounded up to its MOQ and order multiple. With a CBM capacity, every SKU's
 * target days are scaled down by the same share until the whole order fits,
 * so the container is spread across the SKUs rather than filled by whichever
 * ones come first. The previous version filled SKUs at full target in display
 * order and left everything after the capacity ran out blank.
 *
 * In that scaled plan a need is rounded to the nearest MOQ instead of always
 * up: at least half the MOQ orders the MOQ, less orders nothing. Any capacity
 * left is handed out by demand, highest first.
 */

export type TargetOrderCandidate = {
  key: string;
  adjDaily: number;
  /** Already resolved (Replacing Soon applied). 0 covers back orders only; non-finite or negative orders nothing. */
  targetDays: number;
  backorder: number;
  /**
   * Stock left when the container arrives, after the sales expected on the
   * way. Negative when those sales outrun the stock: that shortfall is taken
   * out of the container's quantity by the grid, so it is ordered on top.
   */
  remainingAtArrival: number;
  moq: number;
  step: number;
  cbmUnit: number;
  /**
   * A need that does not come from target days (the back-orders-only sales
   * range). It is never scaled down, and 0 orders nothing.
   */
  fixedNeed?: number | null;
};

/**
 * Why a SKU gets less than its full target calls for:
 *   capacity_covered   its stock already reaches the lowered target days
 *   below_moq          the full need is under the MOQ, left out to save capacity
 *   capacity_skipped   the lowered need is under half the MOQ
 *   capacity_reduced   ordered, at the lowered target days
 */
export type TargetShortfallReason = "capacity_covered" | "below_moq" | "capacity_skipped" | "capacity_reduced";

export type TargetOrderPlan = {
  /** Planned quantity per candidate key; 0 when the SKU gets nothing. */
  qtyByKey: Map<string, number>;
  /** What the full target days call for, before any capacity limit. */
  required: { skuCount: number; qty: number; cbm: number };
  /** Share of the target days the plan covers: 1 = full target. */
  targetScale: number;
  /** SKUs the capacity limit left below their full quantity. */
  shortfallByKey: Map<string, TargetShortfallReason>;
};

/**
 * How a calculated need is rounded to an orderable quantity (planning team,
 * 2026-12-29).
 *   multiple   null rounds to the SKU's own order multiple (SKU Master); a
 *              number rounds every SKU to that multiple instead.
 *   applyMoq   false orders the smallest multiple that reaches the target,
 *              below the MOQ when the need is.
 */
export type OrderRounding = { multiple: number | null; applyMoq: boolean };

/** The fixed-target dialog's choices for the multiple, next to the SKU's own. */
export const ORDER_MULTIPLE_CHOICES = [1, 3, 5, 10] as const;

export const SKU_ORDER_ROUNDING: OrderRounding = { multiple: null, applyMoq: true };

/** The MOQ and order multiple a candidate is rounded with. */
export function orderUnitsFor(
  moq: number | null | undefined,
  orderMultiple: number | null | undefined,
  rounding: OrderRounding = SKU_ORDER_ROUNDING,
): { moq: number; step: number } {
  const chosen = rounding.multiple;
  const step = chosen != null && Number.isFinite(chosen) && chosen >= 1 ? Math.floor(chosen) : orderMultiple ?? 1;
  return { moq: rounding.applyMoq ? moq ?? 1 : 1, step };
}

const EPS = 1e-9;

function roundUpToOrder(need: number, candidate: TargetOrderCandidate): number {
  const step = Math.max(1, candidate.step || 1);
  const moq = Math.max(1, candidate.moq || 1);
  return Math.ceil(Math.max(need, moq) / step) * step;
}

/** Units the SKU is short of `scale` × its target days; <= 0 when it needs nothing. */
export function targetOrderNeed(candidate: TargetOrderCandidate, scale = 1): number {
  if (candidate.fixedNeed != null) return candidate.fixedNeed;
  if (!Number.isFinite(candidate.targetDays) || candidate.targetDays < 0) return 0;
  return candidate.adjDaily * candidate.targetDays * scale + candidate.backorder - candidate.remainingAtArrival;
}

/**
 * @param roundUpToMoq When false (a capacity-limited plan), a need below half
 *   the MOQ orders nothing instead of being rounded up to it.
 */
export function targetOrderQty(candidate: TargetOrderCandidate, scale = 1, roundUpToMoq = true): number {
  const need = targetOrderNeed(candidate, scale);
  if (need <= 0) return 0;
  const fixed = candidate.fixedNeed != null;
  if (!roundUpToMoq && !fixed && need < Math.max(1, candidate.moq || 1) / 2) return 0;
  return roundUpToOrder(need, candidate);
}

/**
 * @param capacityCbm CBM available to these candidates (after anything that
 *   stays in the container), or null for no limit.
 */
export function planTargetOrders(candidates: TargetOrderCandidate[], capacityCbm: number | null): TargetOrderPlan {
  const quantitiesAt = (scale: number) => candidates.map((candidate) => targetOrderQty(candidate, scale));
  const cbmOf = (quantities: number[]) =>
    quantities.reduce((sum, qty, index) => sum + qty * candidates[index].cbmUnit, 0);

  const full = quantitiesAt(1);
  const required = {
    skuCount: full.filter((qty) => qty > 0).length,
    qty: full.reduce((sum, qty) => sum + qty, 0),
    cbm: cbmOf(full),
  };

  let quantities = full;
  let targetScale = 1;
  if (capacityCbm != null && required.cbm > capacityCbm + EPS) {
    const capacity = Math.max(0, capacityCbm);
    // Short on capacity, a need is rounded to the nearest MOQ rather than
    // always up. Rounding every need up spends the container on slow sellers
    // that need a fraction of their MOQ (a Seat Cover container has ~1,100
    // SKUs selling 0.03 a day, each rounded up to 10) and leaves the fast
    // sellers short. It also makes every empty SKU jump from 0 to its MOQ at
    // the same scale, which collapses the scaling below to 0.
    //
    // Skipping every need below the MOQ, as this did before, went too far the
    // other way: an out-of-stock SKU needing 6 of an MOQ of 9 got nothing
    // while faster SKUs were filled well past their MOQ, although the MOQ
    // would still have left it under its target (planning team, 2026-12-04).
    const strictAt = (scale: number) => candidates.map((candidate) => targetOrderQty(candidate, scale, false));
    let lo = 0;
    let hi = 1;
    let next = full;
    if (cbmOf(strictAt(1)) <= capacity + EPS) {
      lo = 1;
    } else {
      // Quantity only grows with the scale, so the largest scale that fits
      // is a plain bisection.
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (cbmOf(strictAt(mid)) <= capacity + EPS) lo = mid;
        else hi = mid;
      }
      next = strictAt(hi);
    }
    targetScale = lo;
    quantities = strictAt(lo);

    // Back orders alone can still overflow. Trim what remains in order so
    // the result never exceeds capacity.
    let used = 0;
    quantities = quantities.map((qty, index) => {
      if (qty <= 0) return 0;
      const candidate = candidates[index];
      const remaining = capacity - used;
      let planned = qty;
      if (planned * candidate.cbmUnit > remaining + EPS) {
        const step = Math.max(1, candidate.step || 1);
        const moq = Math.max(1, candidate.moq || 1);
        planned = candidate.cbmUnit > 0 ? Math.floor(remaining / candidate.cbmUnit / step) * step : 0;
        if (planned < moq) return 0;
      }
      used += planned * candidate.cbmUnit;
      return planned;
    });

    // Spend what is left SKU by SKU, highest demand first: on the next step
    // of the scale (SKUs whose need just reached half their MOQ), or, when
    // every such need already fits, on rounding the rest up to MOQ.
    const order = candidates
      .map((candidate, index) => ({ index, demand: candidate.adjDaily * Math.max(0, candidate.targetDays) }))
      .filter(({ index }) => next[index] > quantities[index])
      .sort((a, b) => b.demand - a.demand);
    for (const { index } of order) {
      const extra = (next[index] - quantities[index]) * candidates[index].cbmUnit;
      if (used + extra > capacity + EPS) continue;
      used += extra;
      quantities[index] = next[index];
    }
  }

  const shortfallByKey = new Map<string, TargetShortfallReason>();
  candidates.forEach((candidate, index) => {
    if (quantities[index] >= full[index]) return;
    if (quantities[index] > 0) shortfallByKey.set(candidate.key, "capacity_reduced");
    else if (targetOrderNeed(candidate, targetScale) <= 0) shortfallByKey.set(candidate.key, "capacity_covered");
    else if (targetOrderNeed(candidate, 1) < Math.max(1, candidate.moq || 1)) shortfallByKey.set(candidate.key, "below_moq");
    else shortfallByKey.set(candidate.key, "capacity_skipped");
  });

  return {
    qtyByKey: new Map(candidates.map((candidate, index) => [candidate.key, quantities[index]])),
    required,
    targetScale,
    shortfallByKey,
  };
}
