// The CBM total above each container column on the Demand Planning grid.
//
// It is the container's load, so it counts every SKU the dashboard loaded,
// whether or not a filter is hiding its row (planning team, 2026-12-04). It
// used to be summed over the filtered rows with the other column totals, so
// the same container read a different CBM under every search, sales status,
// urgency or column filter.

type CbmRow = {
  sku: string;
  cbm_per_unit?: number | null;
  containers?: Record<string, { inbound_qty?: number | null; cbm_unit?: number | null } | undefined> | null;
};

type CbmQtyOverride = { inbound_qty: number | null; cbm_unit?: number | null };

/**
 * Total CBM per container name over `rows`, which must be the unfiltered rows.
 * Unsaved edits count as they do in the cells: `qtyOverrides` is keyed
 * `${sku}::${containerName}`, `cbmPerUnitOverrides` by SKU.
 */
export function containerCbmTotals(
  rows: readonly CbmRow[],
  containerNames: readonly string[],
  qtyOverrides: ReadonlyMap<string, CbmQtyOverride>,
  cbmPerUnitOverrides: ReadonlyMap<string, number>,
): Map<string, number> {
  const totals = new Map<string, number>();
  for (const name of containerNames) {
    let total = 0;
    for (const row of rows) {
      const raw = row.containers?.[name];
      const override = qtyOverrides.get(`${row.sku}::${name}`);
      const qty = override !== undefined ? override.inbound_qty ?? 0 : raw?.inbound_qty ?? 0;
      if (!qty) continue;
      const cbmUnit = override?.cbm_unit
        ?? raw?.cbm_unit
        ?? cbmPerUnitOverrides.get(row.sku)
        ?? row.cbm_per_unit
        ?? 0;
      total += qty * cbmUnit;
    }
    totals.set(name, total);
  }
  return totals;
}
