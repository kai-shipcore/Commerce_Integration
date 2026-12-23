/**
 * The ShipHero feed's stock set against Workbench's, SKU by SKU.
 *
 * Both sides come in the columns the Sync writes to `fc_stats`
 * (`total_stock`, `back`, the West / East available figures), one row per
 * master SKU. SKUs are matched whatever their letter case.
 */

export type StockRow = Record<string, unknown>;

export type StockDifference = {
  sku: string;
  feedStock: number;
  workbenchStock: number;
  feedAvailable: number;
  workbenchAvailable: number;
  feedBack: number;
  workbenchBack: number;
};

export type OneSidedStock = { sku: string; stock: number; back: number };

export type StockComparison = {
  feedSkus: number;
  workbenchSkus: number;
  /** SKUs both sides list. */
  sharedSkus: number;
  /** Of the shared SKUs: how many differ, and by how many units in all. */
  stockDiffering: number;
  stockUnits: number;
  availableDiffering: number;
  availableUnits: number;
  backDiffering: number;
  backUnits: number;
  /** SKUs only the feed lists: they read 0 once stock comes from Workbench. */
  feedOnlySkus: number;
  feedOnlyWithStock: number;
  feedOnlyUnits: number;
  /** SKUs only Workbench lists. */
  workbenchOnlySkus: number;
  workbenchOnlyWithStock: number;
  workbenchOnlyUnits: number;
  /** The largest differences first, cut to `SAMPLE_LIMIT`. */
  differences: StockDifference[];
  feedOnly: OneSidedStock[];
  workbenchOnly: OneSidedStock[];
};

export const SAMPLE_LIMIT = 50;

function int(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function available(row: StockRow): number {
  return int(row.west_available_stock) + int(row.east_available_stock);
}

function byKey(rows: StockRow[]): Map<string, StockRow> {
  return new Map(rows.map((row) => [String(row.master_sku).trim().toUpperCase(), row]));
}

function oneSided(rows: StockRow[]): OneSidedStock[] {
  return rows
    .map((row) => ({ sku: String(row.master_sku), stock: int(row.total_stock), back: int(row.back) }))
    .filter((row) => row.stock !== 0 || row.back !== 0)
    .sort((a, b) => Math.abs(b.stock) - Math.abs(a.stock) || a.sku.localeCompare(b.sku));
}

export function compareStock(feedRows: StockRow[], workbenchRows: StockRow[]): StockComparison {
  const feed = byKey(feedRows);
  const workbench = byKey(workbenchRows);

  const differences: StockDifference[] = [];
  let sharedSkus = 0;
  let stockDiffering = 0;
  let stockUnits = 0;
  let availableDiffering = 0;
  let availableUnits = 0;
  let backDiffering = 0;
  let backUnits = 0;

  for (const [key, feedRow] of feed) {
    const workbenchRow = workbench.get(key);
    if (!workbenchRow) continue;
    sharedSkus += 1;
    const difference: StockDifference = {
      sku: String(workbenchRow.master_sku),
      feedStock: int(feedRow.total_stock),
      workbenchStock: int(workbenchRow.total_stock),
      feedAvailable: available(feedRow),
      workbenchAvailable: available(workbenchRow),
      feedBack: int(feedRow.back),
      workbenchBack: int(workbenchRow.back),
    };
    const stockGap = Math.abs(difference.feedStock - difference.workbenchStock);
    const availableGap = Math.abs(difference.feedAvailable - difference.workbenchAvailable);
    const backGap = Math.abs(difference.feedBack - difference.workbenchBack);
    if (stockGap > 0) { stockDiffering += 1; stockUnits += stockGap; }
    if (availableGap > 0) { availableDiffering += 1; availableUnits += availableGap; }
    if (backGap > 0) { backDiffering += 1; backUnits += backGap; }
    if (stockGap > 0 || availableGap > 0 || backGap > 0) differences.push(difference);
  }

  const gap = (d: StockDifference) =>
    Math.abs(d.feedStock - d.workbenchStock) + Math.abs(d.feedAvailable - d.workbenchAvailable) + Math.abs(d.feedBack - d.workbenchBack);
  differences.sort((a, b) => gap(b) - gap(a) || a.sku.localeCompare(b.sku));

  const feedOnlyRows = [...feed].filter(([key]) => !workbench.has(key)).map(([, row]) => row);
  const workbenchOnlyRows = [...workbench].filter(([key]) => !feed.has(key)).map(([, row]) => row);
  const feedOnly = oneSided(feedOnlyRows);
  const workbenchOnly = oneSided(workbenchOnlyRows);
  const units = (rows: OneSidedStock[]) => rows.reduce((sum, row) => sum + row.stock, 0);
  const withStock = (rows: OneSidedStock[]) => rows.filter((row) => row.stock !== 0).length;

  return {
    feedSkus: feed.size,
    workbenchSkus: workbench.size,
    sharedSkus,
    stockDiffering,
    stockUnits,
    availableDiffering,
    availableUnits,
    backDiffering,
    backUnits,
    feedOnlySkus: feedOnlyRows.length,
    feedOnlyWithStock: withStock(feedOnly),
    feedOnlyUnits: units(feedOnly),
    workbenchOnlySkus: workbenchOnlyRows.length,
    workbenchOnlyWithStock: withStock(workbenchOnly),
    workbenchOnlyUnits: units(workbenchOnly),
    differences: differences.slice(0, SAMPLE_LIMIT),
    feedOnly: feedOnly.slice(0, SAMPLE_LIMIT),
    workbenchOnly: workbenchOnly.slice(0, SAMPLE_LIMIT),
  };
}
