import type { ContainerMeta, ContainerRowData, DemandRow } from "@/types/demand-planning";
import { ALL_COLS, CON_SUBCOLS, urgStatus } from "./columns";

const baseColumns = new Map(ALL_COLS.map((column) => [column.id, column]));
const containerColumns = new Map(CON_SUBCOLS.map((column) => [column.id, column]));

/** Use the same row, overrides and display values as the grid, even when the
 * source column is hidden. An unknown column differs from a known empty cell. */
export function readFormatSource(
  columnId: string, row: DemandRow, rowIndex: number, containers: ContainerMeta[],
  containerData: (container: ContainerMeta) => ContainerRowData,
) {
  const base = baseColumns.get(columnId);
  if (base) return base.val(row, rowIndex, urgStatus(row));
  const separator = columnId.lastIndexOf("::");
  if (separator < 0) return undefined;
  const column = containerColumns.get(columnId.slice(separator + 2));
  const container = containers.find((item) => item.name === columnId.slice(0, separator));
  return column && container ? column.val(containerData(container), container, row) : undefined;
}

export function containerCellData(
  row: DemandRow, container: ContainerMeta, override?: Partial<ContainerRowData>, chain?: Partial<ContainerRowData>,
): ContainerRowData {
  const raw = row.containers?.[container.name] ?? {
    item_id: null, cbm_unit: null, inbound_qty: null, open_orders: 0, avail_qty: null,
    est_sales: 0, backorder: 0, carryover: null, eta: container.eta, inv_life: null,
    est_sod: null, plan_sod: null, cbm: 0,
  };
  return { ...raw, ...override, ...chain };
}
