/**
 * How SKU Master spells a master SKU.
 *
 * Nearly every master SKU is an upper-case code, and the screens and imports
 * upper-case what they are given. A product the inventory feed brought in
 * under a name is stored as written ("Seat Cover Repackage Box - Black
 * (69*12*59 cm)"), so it has to be looked up whatever its letter case and
 * written in the stored spelling, or it joins nothing in fc_products
 * (planning team, 2026-12-22).
 */

import type { Pool } from "pg";

type SqlExecutor = Pick<Pool, "query">;

/**
 * SKU Master's spelling of each of these SKUs, keyed by the SKU in upper case.
 * Two rows that differ only by case: the upper-case one, as before.
 */
export async function readStoredSkuSpellings(skus: string[], executor: SqlExecutor): Promise<Map<string, string>> {
  const wanted = [...new Set(skus.map((sku) => sku.trim().toUpperCase()).filter(Boolean))];
  const spellings = new Map<string, string>();
  if (wanted.length === 0) return spellings;
  const result = await executor.query<{ master_sku: string }>(
    `SELECT master_sku FROM shipcore.fc_products WHERE UPPER(master_sku) = ANY($1::text[])`,
    [wanted],
  );
  for (const row of result.rows) {
    const key = row.master_sku.toUpperCase();
    if (!spellings.has(key) || row.master_sku === key) spellings.set(key, row.master_sku);
  }
  return spellings;
}

/** Answers a SKU in SKU Master's spelling; one it does not have, in upper case. */
export function spellAsStored(spellings: Map<string, string>): (sku: string) => string {
  return (sku) => {
    const key = sku.trim().toUpperCase();
    return spellings.get(key) ?? key;
  };
}
