/**
 * Code Guide:
 * Sales ordered under a master SKU that lost its `CA-` prefix are counted under
 * the SKU that has it.
 *
 * A Shopify order line for an accessory carries `CL-NP-15-F-01-BK-1TO-AC001`.
 * The lookup view's master SKU function takes the `CL-` and the `-AC001` off
 * and answers `NP-15-F-01-BK-1TO`; the product is `CA-NP-15-F-01-BK-1TO` in
 * ShipHero and in SKU Master. Demand Planning then showed two rows: the `CA-`
 * one with the stock and no sales, the bare one with the sales and no stock
 * (planning team, 2026-12-23).
 *
 * A bare code is folded only when SKU Master has the `CA-` code, so a SKU that
 * really has no prefix (`CC-…`, `C-SJ-GR-7`) is left as it is.
 *
 * Pure and client-safe.
 */

const PREFIX = "CA-";
const keyOf = (sku: string) => sku.trim().toUpperCase();

/** The `CA-` codes to look for in SKU Master, upper case: one per ordered SKU that has no prefix. */
export function caPrefixCandidates(orderedSkus: Iterable<string | null | undefined>): string[] {
  const candidates = new Set<string>();
  for (const sku of orderedSkus) {
    const key = keyOf(sku ?? "");
    if (key && !key.startsWith(PREFIX)) candidates.add(PREFIX + key);
  }
  return [...candidates];
}

/**
 * Bare code (upper case) → the `CA-` code as SKU Master spells it, for each
 * `CA-` code SKU Master has. The same shape as `buildSkuAliasMap`, so
 * `foldRenamedSkuRows` applies it.
 */
export function buildMissingCaPrefixAliases(storedCaSkus: readonly string[]): Map<string, string> {
  const aliases = new Map<string, string>();
  for (const stored of storedCaSkus) {
    const key = keyOf(stored);
    if (key.startsWith(PREFIX) && key.length > PREFIX.length) aliases.set(key.slice(PREFIX.length), stored.trim());
  }
  return aliases;
}
