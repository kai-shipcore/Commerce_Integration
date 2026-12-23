/**
 * The Workbench warehouse each of Demand Pilot's stock columns reads.
 *
 * Matched by Workbench's warehouse name with case, spaces and punctuation set
 * aside (`workbenchWarehouseKeySql`). Workbench's names are not ShipHero's:
 * Fullerton is "Fullerton Primary", TTM Group is "TTM Group (East)", Linkone
 * is "Link One".
 */
export const WORKBENCH_STOCK_WAREHOUSES = {
  fullerton: "fullertonprimary",
  canary: "canary",
  dream_trans: "dreamtrans",
  linkone: "linkone",
  ttm: "ttmgroupeast",
  ttm_jeff: "ttmgroupjefferson",
} as const;

export const WEST_STOCK_WAREHOUSE_KEYS: readonly string[] = [
  WORKBENCH_STOCK_WAREHOUSES.fullerton,
  WORKBENCH_STOCK_WAREHOUSES.canary,
  WORKBENCH_STOCK_WAREHOUSES.dream_trans,
  WORKBENCH_STOCK_WAREHOUSES.linkone,
];

export const EAST_STOCK_WAREHOUSE_KEYS: readonly string[] = [
  WORKBENCH_STOCK_WAREHOUSES.ttm,
  WORKBENCH_STOCK_WAREHOUSES.ttm_jeff,
];

export const ALL_STOCK_WAREHOUSE_KEYS: readonly string[] = [
  ...WEST_STOCK_WAREHOUSE_KEYS,
  ...EAST_STOCK_WAREHOUSE_KEYS,
];

/** A warehouse name as the keys above are written: lower case, letters and digits only. */
export function workbenchWarehouseKeySql(nameExpression: string): string {
  return `lower(regexp_replace(${nameExpression}, '[^A-Za-z0-9]', '', 'g'))`;
}

export function sqlTextList(values: readonly string[]): string {
  return values.map((value) => `'${value}'`).join(", ");
}
