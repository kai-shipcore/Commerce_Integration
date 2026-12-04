/**
 * The automatic order dialog's target days by sales range: the settings, the
 * rules that read them, and the shape they are stored in.
 *
 * A range is a minimum average daily sales and the inventory life to order up
 * to. A target of 0 days orders the back orders only (recorded and the ones
 * estimated sales build up). The lowest range can go further and be set to
 * genuine back orders only: just the recorded ones (the grid's Back column)
 * that no earlier container fills (planning team, 2026-12-04).
 */

import { TARGET_TIER_GROUPS, type TargetTierGroup } from "@/lib/planning/auto-order-groups";

export type SalesTargetTier = {
  minSales: number;
  targetDays: number;
  /** Read on the lowest range only. */
  backordersOnly?: boolean;
};

export type TargetTierSettings = Record<TargetTierGroup, SalesTargetTier[]>;

export type SavedTargetPlan = { name: string; settings: TargetTierSettings };

/** What is kept per user: the values last entered, and the plans saved by name. */
export type StoredAutoOrderTargets = { settings: TargetTierSettings; plans: SavedTargetPlan[] };

/** Key in fc_user_preferences, and in localStorage. */
export const AUTO_ORDER_TARGETS_KEY = "planning-auto-order-targets";

export const MAX_TARGET_DAYS = 365;
export const MAX_SAVED_TARGET_PLANS = 30;

export const DEFAULT_SALES_TARGET_TIERS: SalesTargetTier[] = [
  { minSales: 10, targetDays: 90 },
  { minSales: 5, targetDays: 80 },
  { minSales: 3, targetDays: 70 },
  { minSales: 0, targetDays: 60 },
];

export function defaultTargetTierSettings(): TargetTierSettings {
  return Object.fromEntries(
    TARGET_TIER_GROUPS.map((group) => [group, DEFAULT_SALES_TARGET_TIERS.map((tier) => ({ ...tier }))]),
  ) as TargetTierSettings;
}

function isUsableTier(tier: SalesTargetTier): boolean {
  return Number.isFinite(tier.minSales) && Number.isFinite(tier.targetDays) && tier.targetDays >= 0;
}

/** Original index of the range with the lowest minimum sales, or -1 with no ranges. */
export function lowestTierIndex(tiers: SalesTargetTier[]): number {
  let lowest = -1;
  tiers.forEach((tier, index) => {
    if (!Number.isFinite(tier.minSales)) return;
    if (lowest === -1 || tier.minSales < tiers[lowest].minSales) lowest = index;
  });
  return lowest;
}

/** Original index of the range that applies to avgSales, or -1 when none does. */
export function tierIndexForAverage(avgSales: number, tiers: SalesTargetTier[]): number {
  let bestIndex = -1;
  tiers.forEach((tier, index) => {
    if (!isUsableTier(tier) || avgSales < tier.minSales) return;
    if (bestIndex === -1 || tier.minSales > tiers[bestIndex].minSales) bestIndex = index;
  });
  return bestIndex;
}

export type ResolvedSalesTarget = {
  /** NaN when no range applies: the SKU is not ordered. */
  targetDays: number;
  /** True when the SKU sits in the lowest range and that range is genuine back orders only. */
  backordersOnly: boolean;
};

export function salesTargetForAverage(avgSales: number, tiers: SalesTargetTier[]): ResolvedSalesTarget {
  const index = tierIndexForAverage(avgSales, tiers);
  if (index === -1) return { targetDays: Number.NaN, backordersOnly: false };
  return {
    targetDays: tiers[index].targetDays,
    backordersOnly: tiers[index].backordersOnly === true && index === lowestTierIndex(tiers),
  };
}

function normalizeTiers(raw: unknown): SalesTargetTier[] | null {
  if (!Array.isArray(raw)) return null;
  const tiers: SalesTargetTier[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const { minSales, targetDays, backordersOnly } = item as Record<string, unknown>;
    if (typeof minSales !== "number" || typeof targetDays !== "number") continue;
    if (!Number.isFinite(minSales) || !Number.isFinite(targetDays)) continue;
    tiers.push({
      minSales: Math.max(0, minSales),
      targetDays: Math.min(MAX_TARGET_DAYS, Math.max(0, targetDays)),
      ...(backordersOnly === true ? { backordersOnly: true } : {}),
    });
  }
  return tiers.length > 0 ? tiers : null;
}

/** Stored settings, with the defaults for any group that is missing or unreadable. */
export function normalizeTargetTierSettings(raw: unknown): TargetTierSettings {
  const settings = defaultTargetTierSettings();
  if (!raw || typeof raw !== "object") return settings;
  for (const group of TARGET_TIER_GROUPS) {
    const tiers = normalizeTiers((raw as Record<string, unknown>)[group]);
    if (tiers) settings[group] = tiers;
  }
  return settings;
}

export function normalizeStoredAutoOrderTargets(raw: unknown): StoredAutoOrderTargets {
  const source = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const plans: SavedTargetPlan[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(source.plans) ? source.plans : []) {
    if (!item || typeof item !== "object") continue;
    const name = String((item as Record<string, unknown>).name ?? "").trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    plans.push({ name, settings: normalizeTargetTierSettings((item as Record<string, unknown>).settings) });
    if (plans.length >= MAX_SAVED_TARGET_PLANS) break;
  }
  return { settings: normalizeTargetTierSettings(source.settings), plans };
}

/** Saves under `name`, replacing a plan of the same name. */
export function withSavedPlan(stored: StoredAutoOrderTargets, name: string): StoredAutoOrderTargets {
  const trimmed = name.trim();
  if (!trimmed) return stored;
  const plan: SavedTargetPlan = { name: trimmed, settings: normalizeTargetTierSettings(stored.settings) };
  const others = stored.plans.filter((item) => item.name !== trimmed);
  return { ...stored, plans: [...others, plan].slice(-MAX_SAVED_TARGET_PLANS) };
}

export function withoutSavedPlan(stored: StoredAutoOrderTargets, name: string): StoredAutoOrderTargets {
  return { ...stored, plans: stored.plans.filter((item) => item.name !== name) };
}

/** Sales thresholds go down to 0.01 (a "under 0.02" range), so two decimals. */
export function formatSalesThreshold(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
}
