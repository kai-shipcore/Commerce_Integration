/**
 * Code Guide:
 * Rewrites renamed master SKUs inside saved view JSON (tab view state, user
 * preferences): cell colours are keyed `SKU::column`, formula overrides and
 * row heights by the SKU alone.
 *
 * Used by scripts/move-renamed-skus.ts. Pure.
 */

const SEPARATOR = "::";

/** The SKU is the first `::` part; the rest (container, column) is kept. */
function rewriteText(text: string, aliases: ReadonlyMap<string, string>): string {
  const [sku, ...rest] = text.split(SEPARATOR);
  const current = aliases.get(sku.trim().toUpperCase());
  return current === undefined ? text : [current, ...rest].join(SEPARATOR);
}

/**
 * The same JSON with every renamed SKU in its current code, keys and strings
 * both. A key the current code already has is kept as it is: it was set after
 * the rename.
 */
export function rewriteRenamedSkus(value: unknown, aliases: ReadonlyMap<string, string>): unknown {
  if (typeof value === "string") return rewriteText(value, aliases);
  if (Array.isArray(value)) return value.map((item) => rewriteRenamedSkus(item, aliases));
  if (value === null || typeof value !== "object") return value;
  const source = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(source)) {
    const newKey = rewriteText(key, aliases);
    if (newKey !== key && Object.hasOwn(source, newKey)) continue;
    result[newKey] = rewriteRenamedSkus(item, aliases);
  }
  return result;
}
