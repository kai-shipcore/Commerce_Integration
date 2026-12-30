import { carCoverSegments, isCarCoverSku, isSteeringWheelSku, parseUnifiedSku } from "@/lib/planning/sku-format";
import { differenceInCalendarDays, parseISO } from "date-fns";
import { planningLocalDateString } from "@/lib/planning/date-utils";
import {
  parseColumnFilters,
  serializeColumnFilters,
  type ColumnFilter,
} from "@/lib/planning/column-filter";
import { normalizeGridSort, type GridSort } from "@/lib/planning/grid-sort";
import type { BaseCategoryFilter, CategoryFilter, ColumnGroupKey, ContainerMeta, ContainerRowData, DemandRow, UrgencyFilter, UrgencyStatus } from "@/types/demand-planning";
import { FLOOR_MAT_TYPES, formatPreOrder, type FloorMatType } from "@/lib/planning/floor-mat-sets";
import { formatSplit, type MasterPairing, type PairingLocation } from "@/lib/planning/floor-mat-pairing";
import {
  componentPairingLines,
  floorMatMaster,
  floorMatTotalStock,
  looseSetsOrdered,
  pairsAfter,
  pairsAfterContainer,
  usableArrival,
  usableArrivalIn,
} from "@/lib/planning/floor-mat-dashboard";

// The header and the fill picker must agree on the default after Reset.
// Several Workbench statuses share the planning step packing_received.
export function defaultContainerHeaderPalette(container: ContainerMeta) {
  if (container.workbench_status === "PURCHASE_ORDER_SENT") {
    return { fill: "#FFEDBD", statusColor: "#823500", totalColor: "#004F3D" };
  }
  if (container.workbench_status === "DRAFT" || (!container.workbench_status && container.status === "draft")) {
    return { fill: "#9FC5E8", statusColor: "inherit", totalColor: "inherit" };
  }
  if (container.status === "shipped") {
    return { fill: "#2B3951", statusColor: "#93C5FD", totalColor: "#8FE6A6" };
  }
  if (container.status === "packing_received") {
    return { fill: "#553F1F", statusColor: "#FCD34D", totalColor: "#8FE6A6" };
  }
  return { fill: "#2A2825", statusColor: "inherit", totalColor: "#8FE6A6" };
}

export const TINT_COLORS: Record<string, string> = {
  "t-stock":   "#F5F9FF",
  "t-fmset":   "#F4FBF4",
  "t-wsales":  "#F5FBF7",
  "t-esales":  "#FAF5FF",
  "t-fbasales":"#F3F8FF",
  "t-avg":     "#FFFEF0",
  "t-total":   "#F5FCFC",
  "t-inb":     "#FDF5FF",
  "t-oos":     "#FFF5F5",
  "t-cn":      "#F0F9FF",
  "t-cn-life": "#EAF6FF",
  "t-cn-sod":  "#E5F3FF",
};

export const GROUP_HEADER_COLORS: Record<string, string> = {
  "gh-fix":    "#1E1C19",
  "gh-stock":  "#1A3555",
  "gh-fmset":  "#1F3A24",
  "gh-wsales": "#153028",
  "gh-esales": "#2A1E42",
  "gh-fbasales":"#182A46",
  "gh-avg":    "#303010",
  "gh-total":  "#182828",
  "gh-inb":    "#281828",
  "gh-con":    "#0D2535",
  "gh-oos":    "#3A1414",
};

export const GROUP_LABELS: Record<string, string> = {
  fix:    "Basic Info",
  fmset:  "Floor Mat Sets",
  stock:  "Inventory",
  wsales: "West FBM Sales",
  esales: "East FBM Sales",
  fbasales: "FBA Sales",
  wavg:   "West Avg Daily",
  eavg:   "East Avg Daily",
  fba:    "FBA Avg",
  s30:    "Sales 30D",
  tavg:   "Total Avg Daily",
  oos:    "OOS (90D)",
  inb:    "입고 / 컨테이너 / SOD",
};

export const GROUP_BTN_COLORS: Record<string, string> = {
  fmset:  "#1F3A24",
  wsales: "#153028",
  esales: "#2A1E42",
  fbasales: "#182A46",
  wavg:   "#2C2A10",
  eavg:   "#2C2A10",
  fba:    "#1E2A10",
  s30:    "#182828",
  tavg:   "#1A2818",
  oos:    "#3A1414",
  inb:    "#281828",
  con:    "#0D2535",
};

// The date every "days from here" figure in the grid is measured against.
//
// Deliberately not a constant. The As of control can move the whole view to a
// past date, and a module constant frozen at import time kept the grid pinned
// to the real today regardless — so a historical view redrew its container
// chain from the wrong end the moment anything was edited, and the urgency
// colours never matched the dates being shown. REAL_TODAY stays separate for
// the few callers that genuinely mean today.
export const REAL_TODAY = planningLocalDateString();

let anchorDate = REAL_TODAY;

/** Called by the dashboard when the As of date changes. Passing nothing (or
 *  today's date) puts the grid back on the real today. */
export function setPlanningAnchor(date?: string | null): void {
  anchorDate = date || REAL_TODAY;
}

export function getPlanningAnchor(): string {
  return anchorDate;
}

export function daysTo(d: string | null | undefined): number | null {
  if (!d) return null;
  try {
    return differenceInCalendarDays(parseISO(d), parseISO(anchorDate));
  } catch {
    return null;
  }
}

export function urgStatus(row: DemandRow): UrgencyStatus {
  if ((row.back ?? 0) < 0) return "crit";
  const d = row.sod_days_raw;
  if (d !== undefined && d !== null) {
    if (d <= 30) return "crit";
    if (d <= 60) return "warn";
    if (d > 180 && d < 9999) return "over";
    return "ok";
  }
  const dt = daysTo(row.sod);
  if (dt !== null && dt <= 30) return "crit";
  if (dt !== null && dt <= 60) return "warn";
  return "ok";
}

export function lifeCls(v: number | null | undefined): string {
  if (v === null || v === undefined) return "";
  if (v <= 30) return "lv-crit";
  if (v <= 60) return "lv-warn";
  if (v > 90) return "lv-over";
  return "lv-ok";
}

export function compactContainerList(value: string | null | undefined): string {
  if (!value) return "";

  return value
    .split(",")
    .map((entry) => {
      const trimmed = entry.trim();
      const match = trimmed.match(/^(\d+)(?:-[^(]+)?(\s*\([^)]*\))?$/);
      return match ? `${match[1]}${match[2] ?? ""}` : trimmed;
    })
    .join(", ");
}

function avgOrBlank(value: number | null | undefined): string {
  return value === null || value === undefined ? "" : (Math.round(value * 100) / 100).toFixed(2);
}

// Sales figures on this row include a discontinued SKU's (see rolled_up_from).
// Without the marker the row's numbers look unreconcilable against Velocity.
function rollupMark(row: DemandRow): string {
  const sources = row.rolled_up_from;
  if (!sources?.length) return "";
  return `<span class="rollup-mark" title="Sales and stock include ${sources.join(", ")}">+</span>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch);
}

// Sales on this row are the higher of its own and a share of another SKU's
// (see sales_reference_sku). Without the marker a new colour showing sales it
// never made looks like a sync error against Velocity.
function salesReferenceMark(row: DemandRow): string {
  const reference = row.sales_reference_sku;
  if (!reference) return "";
  const pct = `${Number((row.sales_reference_pct ?? 0).toFixed(2))}%`;
  const title = `Sales are the higher of this SKU's own and ${pct} of ${reference}`;
  return `<span class="sales-reference-mark" title="${escapeHtml(title)}">${pct}</span>`;
}

// Registered on the Replacing Soon page: the auto-fill calculations stock this
// SKU only up to the registered inventory life, so its order looks small.
function replacingSoonMark(row: DemandRow): string {
  const days = row.replacing_soon_days;
  if (days == null) return "";
  const lines = [`Replacing soon: auto orders up to ${days} days of inventory life`];
  if (row.replacing_soon_replacement_sku) lines.push(`Replacement: ${row.replacing_soon_replacement_sku}`);
  if (row.replacing_soon_note) lines.push(row.replacing_soon_note);
  return `<span class="replacing-soon-mark" title="${escapeHtml(lines.join(" | "))}">${days}d</span>`;
}

export type CellContent =
  | string
  | number
  | { html: string }
  | null;

export interface ColDef {
  id: string;
  grp: ColumnGroupKey;
  label: string;
  w: number;
  align: "num" | "ctr" | "left";
  tint: string;
  gh: string;
  bold?: boolean;
  fontSize?: number;
  val: (row: DemandRow, idx: number, urg: UrgencyStatus) => CellContent;
  sortVal?: (row: DemandRow) => string | number | null | undefined;
}

export interface ConSubColDef {
  id: string;
  label: string;
  w: number;
  align: "num" | "ctr" | "left";
  tint: string;
  fontSize?: number;
  val: (cd: ContainerRowData, container: ContainerMeta, row: DemandRow) => CellContent;
}

/** Per-warehouse stock is null on a historical (As of) view — the inventory
 *  history carries SKU totals only. Rendering that as 0 would read as "this
 *  warehouse was empty" rather than "this is not knowable for that date". */
function warehouseCell(v: number | null | undefined): string | number {
  return v ?? "\u2014";
}


/** Several values in one cell, one per line (a master's 3rd Row SKUs and the
 *  stock / Pre-Order that goes with each). The lines show once the row is
 *  taller than the default; at the default height the first one does. */
function cellLines(values: string[]): CellContent {
  if (values.length === 0) return "";
  if (values.length === 1) return values[0];
  return { html: values.map(escapeHtml).join("<br>") };
}

/** A pairing figure, blank for rows that are not a pairable master. */
function pairingCell(row: DemandRow, pick: (master: MasterPairing) => number): number | string {
  const master = floorMatMaster(row.sku);
  return master?.pairable ? pick(master) : "";
}

function splitCell(row: DemandRow, location: PairingLocation): string {
  const master = floorMatMaster(row.sku);
  return master ? formatSplit(master.split[location]) ?? "" : "";
}

export const ALL_COLS: ColDef[] = [
  // Always-visible base columns
  { id: "row_num",   grp: "fix", label: "#",                w: 36,  align: "num",  tint: "",        gh: "gh-fix",    val: (_r, i) => i + 1 },
  { id: "cont_info", grp: "fix", label: "Container\nInfo.", w: 190, align: "left", tint: "",        gh: "gh-fix",    fontSize: 10, val: (r) => r.container_info || "" },
  { id: "qty_ctn",   grp: "fix", label: "Qty/Ctn",          w: 52,  align: "num",  tint: "",        gh: "gh-fix",    val: (r) => r.case_qty ?? 1, sortVal: (r) => r.case_qty ?? 1 },
  { id: "cbm",       grp: "fix", label: "CBM",              w: 56,  align: "num",  tint: "",        gh: "gh-fix",    val: (r) => r.cbm_per_unit ? r.cbm_per_unit.toFixed(4) : "", sortVal: (r) => r.cbm_per_unit ?? -1 },
  { id: "workflow_note", grp: "fix", label: "Note",          w: 110, align: "left", tint: "",        gh: "gh-fix",    val: (r) => r.workflow_note ?? "", sortVal: (r) => r.workflow_note ?? "" },
  { id: "workflow_note_2", grp: "fix", label: "Note 2",      w: 110, align: "left", tint: "",        gh: "gh-fix",    val: (r) => r.workflow_note_2 ?? "", sortVal: (r) => r.workflow_note_2 ?? "" },
  { id: "workflow_note_3", grp: "fix", label: "Note 3",      w: 110, align: "left", tint: "",        gh: "gh-fix",    val: (r) => r.workflow_note_3 ?? "", sortVal: (r) => r.workflow_note_3 ?? "" },
  { id: "back",      grp: "fix", label: "Back",             w: 38,  align: "num",  tint: "",        gh: "gh-fix",    val: (r) => { const b = r.back || 0; return b < 0 ? { html: `<span class="bo-pos">${b}</span>` } : (b || ""); }, sortVal: (r) => r.back ?? 0 },
  { id: "status",    grp: "fix", label: "Sales\nStatus",    w: 72,  align: "ctr",  tint: "",        gh: "gh-fix",    val: (r) => ({ html: `<span class="sc ${r.sales_status === "Custom" ? "sc-cust" : r.sales_status === "Part" ? "sc-part" : r.sales_status === "Hold" ? "sc-hold" : r.sales_status === "Discontinued" ? "sc-disc" : r.sales_status === "SWC" ? "sc-swc" : "sc-orig"}">${salesStatusCellLabel(r.sales_status)}</span>` }), sortVal: (r) => r.sales_status ?? "" },
  { id: "floor_mat_type", grp: "fix", label: "Floor Mat\nType", w: 86, align: "ctr", tint: "", gh: "gh-fix", val: (r) => r.floor_mat_type ?? "", sortVal: (r) => r.floor_mat_type ?? "" },
  // Ticked on SKU Master: a product that never sells as Custom. Its T.Avg
  // current is held while it is sold out (see sales-hold.ts).
  { id: "fixed_size", grp: "fix", label: "Fixed\nSize", w: 44, align: "ctr", tint: "", gh: "gh-fix", val: (r) => (r.fixed_size ? "O" : ""), sortVal: (r) => (r.fixed_size ? 1 : 0) },
  { id: "sku",       grp: "fix", label: "Master SKU",       w: 180, align: "left", tint: "",        gh: "gh-fix",    val: (r, _i, u) => ({ html: `<span class="dot ${u === "crit" ? "d-crit" : u === "warn" ? "d-warn" : "d-ok"}"></span>${r.sku}${rollupMark(r)}${salesReferenceMark(r)}${replacingSoonMark(r)}` }), sortVal: (r) => r.sku },
  { id: "fullerton", grp: "stock", label: "Fullerton\nStock", w: 64,  align: "num",  tint: "t-stock", gh: "gh-stock",  val: (r) => warehouseCell(r.fullerton_available_stock) },
  { id: "canary",    grp: "stock", label: "Canary\nStock",    w: 58,  align: "num",  tint: "t-stock", gh: "gh-stock",  val: (r) => warehouseCell(r.canary_available_stock) },
  { id: "ttm",       grp: "stock", label: "TTM\nStock",       w: 52,  align: "num",  tint: "t-stock", gh: "gh-stock",  val: (r) => warehouseCell(r.ttm_available_stock) },
  { id: "ttm_jeff",  grp: "stock", label: "TTM Jeff\nStock",  w: 68,  align: "num",  tint: "t-stock", gh: "gh-stock",  val: (r) => warehouseCell(r.ttm_jeff_available_stock) },
  { id: "dream_trans", grp: "stock", label: "Dream Trans\nStock", w: 76, align: "num", tint: "t-stock", gh: "gh-stock", val: (r) => warehouseCell(r.dream_trans_available_stock) },
  { id: "linkone",   grp: "stock", label: "Linkone\nStock",   w: 60,  align: "num",  tint: "t-stock", gh: "gh-stock",  val: (r) => warehouseCell(r.linkone_available_stock) },
  { id: "west",      grp: "stock", label: "West\nStock",      w: 52,  align: "num",  tint: "t-stock", gh: "gh-stock",  val: (r) => warehouseCell(r.west_available_stock) },
  { id: "east",      grp: "stock", label: "East\nStock",      w: 46,  align: "num",  tint: "t-stock", gh: "gh-stock",  val: (r) => warehouseCell(r.east_available_stock) },
  // Sets a master can assemble from loose components on hand. Counted in Total Stock.
  { id: "loose_on_hand", grp: "stock", label: "Loose Sets\nOn Hand", w: 64, align: "num", tint: "t-stock", gh: "gh-stock", val: (r) => r.loose_sets_on_hand ?? (r.fm_set?.rearSku ? 0 : ""), sortVal: (r) => r.loose_sets_on_hand ?? 0 },
  { id: "total",     grp: "stock", label: "Total\nStock",     w: 50,  align: "num",  tint: "t-stock", gh: "gh-stock",  val: (r) => r.total_stock ?? 0, bold: true },
  { id: "transit",   grp: "stock", label: "Transit\nStock",   w: 52,  align: "num",  tint: "t-stock", gh: "gh-stock",  val: (r) => r.transit_stock || 0 },
  // West Sales
  { id: "w90",  grp: "wsales", label: "West\n90D",  w: 44, align: "num", tint: "t-wsales", gh: "gh-wsales", val: (r) => r.west_90d || 0 },
  { id: "w60",  grp: "wsales", label: "West\n60D",  w: 44, align: "num", tint: "t-wsales", gh: "gh-wsales", val: (r) => r.west_60d || 0 },
  { id: "w30",  grp: "wsales", label: "West\n30D",  w: 44, align: "num", tint: "t-wsales", gh: "gh-wsales", val: (r) => r.west_30d || 0, bold: true },
  { id: "w15",  grp: "wsales", label: "West\n15D",  w: 42, align: "num", tint: "t-wsales", gh: "gh-wsales", val: (r) => r.west_15d || 0 },
  { id: "w7",   grp: "wsales", label: "West\n7D",   w: 40, align: "num", tint: "t-wsales", gh: "gh-wsales", val: (r) => r.west_7d || 0 },
  { id: "wpre", grp: "wsales", label: "W Pre\n30D", w: 38, align: "num", tint: "t-wsales", gh: "gh-wsales", val: (r) => r.west_30d_pre || 0 },
  // East Sales
  { id: "e90",  grp: "esales", label: "East\n90D",  w: 44, align: "num", tint: "t-esales", gh: "gh-esales", val: (r) => r.east_90d || 0 },
  { id: "e60",  grp: "esales", label: "East\n60D",  w: 44, align: "num", tint: "t-esales", gh: "gh-esales", val: (r) => r.east_60d || 0 },
  { id: "e30",  grp: "esales", label: "East\n30D",  w: 44, align: "num", tint: "t-esales", gh: "gh-esales", val: (r) => r.east_30d || 0, bold: true },
  { id: "e15",  grp: "esales", label: "East\n15D",  w: 42, align: "num", tint: "t-esales", gh: "gh-esales", val: (r) => r.east_15d || 0 },
  { id: "e7",   grp: "esales", label: "East\n7D",   w: 40, align: "num", tint: "t-esales", gh: "gh-esales", val: (r) => r.east_7d || 0 },
  { id: "epre", grp: "esales", label: "E Pre\n30D", w: 38, align: "num", tint: "t-esales", gh: "gh-esales", val: (r) => r.east_30d_pre || 0 },
  // FBA Sales
  { id: "f90",  grp: "fbasales", label: "FBA\n90D",  w: 44, align: "num", tint: "t-fbasales", gh: "gh-fbasales", val: (r) => r.fba_90d_sales || 0 },
  { id: "f60",  grp: "fbasales", label: "FBA\n60D",  w: 44, align: "num", tint: "t-fbasales", gh: "gh-fbasales", val: (r) => r.fba_60d_sales || 0 },
  { id: "f30",  grp: "fbasales", label: "FBA\n30D",  w: 44, align: "num", tint: "t-fbasales", gh: "gh-fbasales", val: (r) => r.fba_30d_sales || 0, bold: true },
  { id: "f15",  grp: "fbasales", label: "FBA\n15D",  w: 42, align: "num", tint: "t-fbasales", gh: "gh-fbasales", val: (r) => r.fba_15d_sales || 0 },
  { id: "f7",   grp: "fbasales", label: "FBA\n7D",   w: 40, align: "num", tint: "t-fbasales", gh: "gh-fbasales", val: (r) => r.fba_7d_sales || 0 },
  { id: "fpre", grp: "fbasales", label: "FBA Pre\n30D", w: 46, align: "num", tint: "t-fbasales", gh: "gh-fbasales", val: (r) => r.fba_30d_pre || 0 },
  // West Avg Daily
  { id: "wavg_p", grp: "wavg", label: "W Avg\n이전", w: 56, align: "num", tint: "t-avg", gh: "gh-avg", val: (r) => avgOrBlank(r.avg_daily_prev), sortVal: (r) => r.avg_daily_prev ?? -1 },
  { id: "wavg_r", grp: "wavg", label: "W Avg\n실제", w: 56, align: "num", tint: "t-avg", gh: "gh-avg", val: (r) => avgOrBlank(r.avg_daily_real), sortVal: (r) => r.avg_daily_real ?? -1 },
  { id: "wavg_c", grp: "wavg", label: "W Avg\n현재", w: 56, align: "num", tint: "t-avg", gh: "gh-avg", bold: true, val: (r) => {
    if (r.avg_daily_curr === null || r.avg_daily_curr === undefined) return "";
    const n = Math.round(r.avg_daily_curr * 100) / 100;
    const s = n.toFixed(2);
    if (n >= 10) return { html: `<span class="lv-crit">${s}</span>` };
    if (n >= 5)  return { html: `<span class="lv-warn">${s}</span>` };
    return s;
  }, sortVal: (r) => r.avg_daily_curr ?? -1 },
  // East Avg Daily
  { id: "eavg_p", grp: "eavg", label: "E Avg\n이전", w: 56, align: "num", tint: "t-avg", gh: "gh-avg", val: (r) => avgOrBlank(r.east_avg_prev), sortVal: (r) => r.east_avg_prev ?? -1 },
  { id: "eavg_r", grp: "eavg", label: "E Avg\n실제", w: 56, align: "num", tint: "t-avg", gh: "gh-avg", val: (r) => avgOrBlank(r.east_avg_real), sortVal: (r) => r.east_avg_real ?? -1 },
  { id: "eavg_c", grp: "eavg", label: "E Avg\n현재", w: 56, align: "num", tint: "t-avg", gh: "gh-avg", bold: true, val: (r) => avgOrBlank(r.east_avg_curr), sortVal: (r) => r.east_avg_curr ?? -1 },
  // FBA Avg
  { id: "fba_p", grp: "fba", label: "FBA\n이전", w: 56, align: "num", tint: "t-avg", gh: "gh-avg", val: (r) => avgOrBlank(r.fba_avg_prev), sortVal: (r) => r.fba_avg_prev ?? -1 },
  { id: "fba_r", grp: "fba", label: "FBA\n실제", w: 56, align: "num", tint: "t-avg", gh: "gh-avg", val: (r) => r.fba_avg_real === null || r.fba_avg_real === undefined ? "" : (Math.round(Math.max(0.01, r.fba_avg_real) * 100) / 100).toFixed(2), sortVal: (r) => r.fba_avg_real ?? -1 },
  { id: "fba_c", grp: "fba", label: "FBA\n현재", w: 56, align: "num", tint: "t-avg", gh: "gh-avg", val: (r) => r.fba_avg_curr === null || r.fba_avg_curr === undefined ? "" : (Math.round(Math.max(0.01, r.fba_avg_curr) * 100) / 100).toFixed(2), sortVal: (r) => r.fba_avg_curr ?? -1 },
  // 30D Sales
  { id: "wfbm30", grp: "s30", label: "W FBM\n30D",  w: 50, align: "num", tint: "t-total", gh: "gh-total", val: (r) => r.west_fbm_30d || 0 },
  { id: "efbm30", grp: "s30", label: "E FBM\n30D",  w: 44, align: "num", tint: "t-total", gh: "gh-total", val: (r) => r.east_fbm_30d || 0 },
  { id: "fba30",  grp: "s30", label: "FBA\n30D",    w: 40, align: "num", tint: "t-total", gh: "gh-total", val: (r) => r.fba_30d || 0 },
  { id: "tot30",  grp: "s30", label: "Total\n30D",  w: 52, align: "num", tint: "t-total", gh: "gh-total", bold: true, val: (r) => r.total_30d || 0 },
  // Total Avg Daily
  { id: "tavg_p", grp: "tavg", label: "T.Avg\n이전", w: 56, align: "num", tint: "t-total", gh: "gh-total", val: (r) => avgOrBlank(r.total_avg_prev), sortVal: (r) => r.total_avg_prev ?? -1 },
  { id: "tavg_r", grp: "tavg", label: "T.Avg\n실제", w: 56, align: "num", tint: "t-total", gh: "gh-total", bold: true, val: (r) => avgOrBlank(r.total_avg_real), sortVal: (r) => r.total_avg_real ?? -1 },
  { id: "tavg_c", grp: "tavg", label: "T.Avg\n현재", w: 56, align: "num", tint: "t-total", gh: "gh-total", bold: true, val: (r) => avgOrBlank(r.total_avg_curr), sortVal: (r) => r.total_avg_curr ?? -1 },
  // OOS (90D)
  { id: "oos_days", grp: "oos", label: "OOS\n기간",   w: 52, align: "num", tint: "t-oos", gh: "gh-oos", val: (r) => r.oos_days_90d ?? 0, sortVal: (r) => r.oos_days_90d ?? -1 },
  { id: "oos_lost", grp: "oos", label: "OOS\n손실수요", w: 68, align: "num", tint: "t-oos", gh: "gh-oos", val: (r) => r.oos_lost_demand_90d ?? "", sortVal: (r) => r.oos_lost_demand_90d ?? -1 },
  // Inbound / SOD
  { id: "inb_qty",  grp: "inb", label: "Inbound\nQty",       w: 52,  align: "num",  tint: "t-inb", gh: "gh-inb", val: (r) => {
    const v = r.total_inbound_qty || 0;
    return v > 0 ? { html: `<span class="inb-pos">+${v}</span>` } : { html: `<span class="lv-dim">0</span>` };
  }, sortVal: (r) => r.total_inbound_qty ?? 0 },
  { id: "inb_lst",  grp: "inb", label: "Containers\nList",   w: 152, align: "left", tint: "t-inb", gh: "gh-inb", val: (r) => compactContainerList(r.containers_list) },
  { id: "next_eta", grp: "inb", label: "Next\nETA",          w: 92,  align: "ctr",  tint: "t-inb", gh: "gh-inb", fontSize: 10, val: (r) => {
    const d = daysTo(r.next_eta);
    const color = d !== null && d < 0 ? "#C42020" : d !== null && d <= 14 ? "#9A5200" : "#1A4FC0";
    return { html: `<span style="font-family:inherit;font-size:inherit;color:${color};font-weight:${d !== null && d <= 14 ? 600 : 400}">${r.next_eta || "—"}</span>` };
  }, sortVal: (r) => r.next_eta ?? "" },
  { id: "sod",      grp: "inb", label: "S.O.D\n품절예상일", w: 82,  align: "ctr",  tint: "t-inb", gh: "gh-inb", val: (r, _i, u) => ({
    html: `<span class="${u === "crit" ? "sod-crit" : u === "warn" ? "sod-warn" : "sod-ok"}">${r.sod || "—"}</span>`,
  }), sortVal: (r) => r.sod ?? "" },
  // Floor mat sets: a master's component links and how its loose 1st / 2nd
  // Last of the base columns on purpose: the default freeze runs through
  // S.O.D., and these are some 2,000px wide together, so anywhere earlier
  // they would be frozen by default and leave no room to scroll. They freeze
  // and reorder exactly like any other column once a user moves them.
  // Row stock pairs up. Floor Mat only (CATEGORY_SCOPED_COLUMNS). The link
  // columns come from SKU Master; the rest from the pairing in
  // src/lib/planning/floor-mat-pairing.ts, read through floorMatMaster().
  { id: "fm_po12",        grp: "fmset", label: "1~2열\nPre-Order", w: 58,  align: "ctr",  tint: "t-fmset", gh: "gh-fmset", val: (r) => formatPreOrder(r.fm_set?.preOrder12) },
  { id: "fm_po3",         grp: "fmset", label: "3열\nPre-Order",   w: 58,  align: "left",  tint: "t-fmset", gh: "gh-fmset", val: (r) => {
    const set = r.fm_set;
    if (!set) return "";
    // One value per 3rd Row SKU, on the same line as that SKU.
    return set.thirdRows.length > 0 ? cellLines(set.thirdRows.map((row) => formatPreOrder(row.preOrder) || "—")) : formatPreOrder(set.preOrder3);
  } },
  { id: "fm_front",       grp: "fmset", label: "Front\n(1st Row)", w: 172, align: "left", tint: "t-fmset", gh: "gh-fmset", val: (r) => r.fm_set?.frontSku ?? "", sortVal: (r) => r.fm_set?.frontSku ?? "" },
  { id: "fm_front_stock", grp: "fmset", label: "1st Row\nStock",   w: 52,  align: "num",  tint: "t-fmset", gh: "gh-fmset", val: (r) => floorMatMaster(r.sku)?.frontStock ?? "", sortVal: (r) => floorMatMaster(r.sku)?.frontStock ?? -1 },
  { id: "fm_rear",        grp: "fmset", label: "Rear\n(2nd Row)",  w: 172, align: "left", tint: "t-fmset", gh: "gh-fmset", val: (r) => r.fm_set?.rearSku ?? "", sortVal: (r) => r.fm_set?.rearSku ?? "" },
  { id: "fm_rear_stock",  grp: "fmset", label: "2nd Row\nStock",   w: 52,  align: "num",  tint: "t-fmset", gh: "gh-fmset", val: (r) => floorMatMaster(r.sku)?.rearStock ?? "", sortVal: (r) => floorMatMaster(r.sku)?.rearStock ?? -1 },
  { id: "fm_third",       grp: "fmset", label: "3rd Row",          w: 172, align: "left", tint: "t-fmset", gh: "gh-fmset", val: (r) => cellLines(r.fm_set?.thirdRows.map((row) => row.sku) ?? []) },
  { id: "fm_third_stock", grp: "fmset", label: "3rd Row\nStock",   w: 52,  align: "left",  tint: "t-fmset", gh: "gh-fmset", val: (r) => cellLines((r.fm_set?.thirdRows ?? []).map((row) => String(floorMatTotalStock(row.sku) ?? "—"))) },
  { id: "fm_old",         grp: "fmset", label: "Old Set\nSKU",     w: 150, align: "left", tint: "t-fmset", gh: "gh-fmset", val: (r) => cellLines(r.fm_set?.oldSetSkus ?? []) },
  // The planning sheet's fixed columns for the FM02 and FM03 containers, side
  // by side on the master row so a mismatched pair is easy to spot. The same
  // figures as 1st Usable / 2nd Usable / Pairs After inside those two
  // container blocks; blank once the container is no longer incoming. Pairing
  // itself still runs for every container.
  { id: "fm02_1st",       grp: "fmset", label: "FM02\n1st",        w: 48,  align: "num",  tint: "t-fmset", gh: "gh-fmset", val: (r) => usableArrivalIn(r.sku, "FM02", "front") ?? "" },
  { id: "fm02_2nd",       grp: "fmset", label: "FM02\n2nd",        w: 48,  align: "num",  tint: "t-fmset", gh: "gh-fmset", val: (r) => usableArrivalIn(r.sku, "FM02", "rear") ?? "" },
  { id: "fm03_1st",       grp: "fmset", label: "FM03\n1st",        w: 48,  align: "num",  tint: "t-fmset", gh: "gh-fmset", val: (r) => usableArrivalIn(r.sku, "FM03", "front") ?? "" },
  { id: "fm03_2nd",       grp: "fmset", label: "FM03\n2nd",        w: 48,  align: "num",  tint: "t-fmset", gh: "gh-fmset", val: (r) => usableArrivalIn(r.sku, "FM03", "rear") ?? "" },
  { id: "fm_pairs",       grp: "fmset", label: "Current\nPairs",   w: 52,  align: "num",  tint: "t-fmset", gh: "gh-fmset", bold: true, val: (r) => pairingCell(r, (m) => m.pairs[0]), sortVal: (r) => floorMatMaster(r.sku)?.pairs[0] ?? -1 },
  { id: "fm_pairs_fm02",  grp: "fmset", label: "Pairs after\nFM02", w: 60, align: "num",  tint: "t-fmset", gh: "gh-fmset", val: (r) => pairsAfterContainer(r.sku, "FM02") ?? "", sortVal: (r) => pairsAfterContainer(r.sku, "FM02") ?? -1 },
  { id: "fm_pairs_fm03",  grp: "fmset", label: "Pairs after\nFM03", w: 60, align: "num",  tint: "t-fmset", gh: "gh-fmset", val: (r) => pairsAfterContainer(r.sku, "FM03") ?? "", sortVal: (r) => pairsAfterContainer(r.sku, "FM03") ?? -1 },
  { id: "fm_full_p",      grp: "fmset", label: "Full Sets\nPrimary", w: 56, align: "num", tint: "t-fmset", gh: "gh-fmset", val: (r) => floorMatMaster(r.sku)?.fullSets.primary || "" },
  { id: "fm_full_d",      grp: "fmset", label: "Full Sets\nDtrans",  w: 56, align: "num", tint: "t-fmset", gh: "gh-fmset", val: (r) => floorMatMaster(r.sku)?.fullSets.dtrans || "" },
  { id: "fm_full_e",      grp: "fmset", label: "Full Sets\nEast",    w: 56, align: "num", tint: "t-fmset", gh: "gh-fmset", val: (r) => floorMatMaster(r.sku)?.fullSets.east || "" },
  { id: "fm_split_p",     grp: "fmset", label: "Set Split\nPrimary", w: 112, align: "ctr", tint: "t-fmset", gh: "gh-fmset", val: (r) => splitCell(r, "primary") },
  { id: "fm_split_d",     grp: "fmset", label: "Set Split\nDtrans",  w: 112, align: "ctr", tint: "t-fmset", gh: "gh-fmset", val: (r) => splitCell(r, "dtrans") },
  { id: "fm_split_e",     grp: "fmset", label: "Set Split\nEast",    w: 112, align: "ctr", tint: "t-fmset", gh: "gh-fmset", val: (r) => splitCell(r, "east") },
  { id: "fm_front_need",  grp: "fmset", label: "Front units\nneeded", w: 64, align: "num", tint: "t-fmset", gh: "gh-fmset", val: (r) => floorMatMaster(r.sku)?.frontNeeded ?? "" },
  { id: "fm_rear_need",   grp: "fmset", label: "Rear units\nneeded",  w: 64, align: "num", tint: "t-fmset", gh: "gh-fmset", val: (r) => floorMatMaster(r.sku)?.rearNeeded ?? "" },
  { id: "fm_gap",         grp: "fmset", label: "Gap",              w: 40,  align: "num",  tint: "t-fmset", gh: "gh-fmset", val: (r) => floorMatMaster(r.sku)?.gap ?? "" },
  { id: "fm_lost_1",      grp: "fmset", label: "Lost\n1st",        w: 44,  align: "num",  tint: "t-fmset", gh: "gh-fmset", val: (r) => pairingCell(r, (m) => m.lostFront) },
  { id: "fm_lost_2",      grp: "fmset", label: "Lost\n2nd",        w: 44,  align: "num",  tint: "t-fmset", gh: "gh-fmset", val: (r) => pairingCell(r, (m) => m.lostRear) },
  { id: "fm_free_1",      grp: "fmset", label: "Free\n1st",        w: 44,  align: "num",  tint: "t-fmset", gh: "gh-fmset", val: (r) => pairingCell(r, (m) => m.freeFront) },
  { id: "fm_free_2",      grp: "fmset", label: "Free\n2nd",        w: 44,  align: "num",  tint: "t-fmset", gh: "gh-fmset", val: (r) => pairingCell(r, (m) => m.freeRear) },
];

// ── Column visibility / toolbar shared exports ───────────────────────────────

export const ALL_GROUP_KEYS: ColumnGroupKey[] = [
  "stock","wsales","esales","fbasales","wavg","eavg","fba","s30","tavg","oos","inb","fmset","con",
];

export const COMPACT_COLUMN_IDS = new Set<string>([
  "back","status","floor_mat_type","sku","west","east","total",
  "tavg_p","tavg_r","tavg_c","inb_qty","inb_lst","next_eta","sod",
]);

export const GROUP_BTN_LABELS: Record<string, string> = {
  wsales: "📈 West Sales",
  fmset:  "Floor Mat Sets",
  stock:  "Inventory",
  esales: "📈 East Sales",
  fbasales: "📈 FBA Sales",
  wavg:   "〜 W Avg",
  eavg:   "〜 E Avg",
  fba:    "FBA Avg",
  s30:    "🗓 30D Sales",
  tavg:   "〜 Total Avg",
  oos:    "OOS (90D)",
  inb:    "🚢 Inbound/SOD",
  con:    "📋 Container 컬럼",
};

/** Columns that only mean something for some categories, and are left out of
 *  the grid entirely for the rest.
 *
 *  Qty/Ctn is units per carton, and Car Cover is the only category that packs
 *  more than one (2 or 3); Seat Cover, Floor Mat, Accessories and SWC are all
 *  1, so everywhere else the column would be a stripe of ones. Read-only here
 *  — fc_products.case_qty is edited on the SKU Master page, which stays the
 *  one place it changes. */
export const FLOOR_MAT_COLUMN_IDS = [
  "fm_po12", "fm_po3", "fm_front", "fm_front_stock", "fm_rear", "fm_rear_stock", "fm_third", "fm_third_stock", "fm_old",
  "fm02_1st", "fm02_2nd", "fm03_1st", "fm03_2nd", "fm_pairs", "fm_pairs_fm02", "fm_pairs_fm03", "fm_full_p", "fm_full_d", "fm_full_e", "fm_split_p", "fm_split_d", "fm_split_e",
  "fm_front_need", "fm_rear_need", "fm_gap", "fm_lost_1", "fm_lost_2", "fm_free_1", "fm_free_2",
] as const;

/** East FBM Sales, FBA Sales, East Avg Daily and FBA Avg. Floor mats sell
 *  through West FBM only, so these are left off a Floor Mat only view (planning
 *  team, 2026-12-02) and the floor mat T.Avg does not count them. */
export const NON_FLOOR_MAT_COLUMN_IDS = [
  "e90", "e60", "e30", "e15", "e7", "epre",
  "f90", "f60", "f30", "f15", "f7", "fpre",
  "eavg_p", "eavg_r", "eavg_c",
  "fba_p", "fba_r", "fba_c",
] as const;

const NON_FLOOR_MAT_CATEGORIES: CategoryFilter[] = ["sc", "cc", "ac", "swc"];

const CATEGORY_SCOPED_COLUMNS: Record<string, CategoryFilter[]> = {
  ...Object.fromEntries(NON_FLOOR_MAT_COLUMN_IDS.map((id) => [id, NON_FLOOR_MAT_CATEGORIES])),
  qty_ctn: ["cc"],
  floor_mat_type: ["fm"],
  // Set links and pairing only exist for floor mats.
  ...Object.fromEntries(FLOOR_MAT_COLUMN_IDS.map((id) => [id, ["fm"] as CategoryFilter[]])),
  loose_on_hand: ["fm"],
};

/** The same idea for the sub-columns inside each container block. */
const CATEGORY_SCOPED_CON_SUBCOLS: Record<string, CategoryFilter[]> = {
  loose: ["fm"],
  fm_1st: ["fm"],
  fm_2nd: ["fm"],
  fm_after: ["fm"],
};

export function conSubColumnAppliesToCategories(subColumnId: string, categories: CategoryFilter[]): boolean {
  const scope = CATEGORY_SCOPED_CON_SUBCOLS[subColumnId];
  return !scope || scope.some((category) => categories.includes(category));
}

export function columnAppliesToCategories(columnId: string, categories: CategoryFilter[]): boolean {
  const scope = CATEGORY_SCOPED_COLUMNS[columnId];
  return !scope || scope.some((category) => categories.includes(category));
}

/** Whether a physical AG Grid column id is covered by one of the logical ids
 *  the selection state holds. A base column is its own id; a container cell is
 *  `<container>::<subColumn>`; `con:<subColumn>` stands for that sub-column
 *  across every container; `container:<name>` names a group, never a column. */
export function matchesAnyLogicalColumnId(columnId: string, logicalIds: Set<string>): boolean {
  for (const logicalId of logicalIds) {
    if (logicalId.includes("::")) {
      if (columnId === logicalId) return true;
    } else if (logicalId.startsWith("con:")) {
      if (columnId.endsWith(`::${logicalId.slice(4)}`)) return true;
    } else if (!logicalId.startsWith("container:") && columnId === logicalId) {
      return true;
    }
  }
  return false;
}

export const DEFAULT_FREEZE = "sod";
export const COLUMN_WIDTHS_STORAGE_KEY = "planning-dashboard-column-widths";
export const COLUMN_ORDER_STORAGE_KEY = "planning-dashboard-column-order";
export const COLUMN_COLORS_STORAGE_KEY = "planning-dashboard-column-colors";
export const CELL_COLORS_STORAGE_KEY = "planning-dashboard-cell-colors";
export const COLUMN_TEXT_FORMATS_STORAGE_KEY = "planning-dashboard-column-text-formats";
export const CELL_TEXT_FORMATS_STORAGE_KEY = "planning-dashboard-cell-text-formats";
export const COLUMN_FILTER_MENU_SIZE_STORAGE_KEY = "planning-dashboard-column-filter-menu-size";

export type ColumnFilterMenuSize = { width: number; height: number };
export const DEFAULT_COLUMN_FILTER_MENU_SIZE: ColumnFilterMenuSize = { width: 252, height: 470 };

export function normalizeColumnFilterMenuSize(value: unknown): ColumnFilterMenuSize {
  if (!value || typeof value !== "object" || Array.isArray(value)) return DEFAULT_COLUMN_FILTER_MENU_SIZE;
  const candidate = value as Record<string, unknown>;
  const width = typeof candidate.width === "number" && Number.isFinite(candidate.width)
    ? Math.round(candidate.width)
    : DEFAULT_COLUMN_FILTER_MENU_SIZE.width;
  const height = typeof candidate.height === "number" && Number.isFinite(candidate.height)
    ? Math.round(candidate.height)
    : DEFAULT_COLUMN_FILTER_MENU_SIZE.height;
  return {
    width: Math.max(200, Math.min(640, width)),
    height: Math.max(400, Math.min(900, height)),
  };
}

export function loadSavedColumnFilterMenuSize(): ColumnFilterMenuSize {
  if (typeof window === "undefined") return DEFAULT_COLUMN_FILTER_MENU_SIZE;
  try {
    return normalizeColumnFilterMenuSize(JSON.parse(window.localStorage.getItem(COLUMN_FILTER_MENU_SIZE_STORAGE_KEY) ?? "null"));
  } catch {
    return DEFAULT_COLUMN_FILTER_MENU_SIZE;
  }
}

export const ROW_HEIGHT_STORAGE_KEY = "planning-dashboard-row-height";

export const DEFAULT_ROW_HEIGHT = 28;
export const MIN_ROW_HEIGHT = 24;
export const MAX_ROW_HEIGHT = 160;

export function normalizeRowHeight(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_ROW_HEIGHT;
  return Math.max(MIN_ROW_HEIGHT, Math.min(MAX_ROW_HEIGHT, Math.round(value)));
}

export function loadSavedRowHeight(): number {
  if (typeof window === "undefined") return DEFAULT_ROW_HEIGHT;
  try {
    return normalizeRowHeight(JSON.parse(window.localStorage.getItem(ROW_HEIGHT_STORAGE_KEY) ?? "null"));
  } catch {
    return DEFAULT_ROW_HEIGHT;
  }
}

export const HEADER_HEIGHT_STORAGE_KEY = "planning-dashboard-header-height";

/** The column-header row — the one holding the individual column names, not
 *  the group row above it. Dragging its bottom edge is how a long header gets
 *  room to wrap instead of being cut off. The default matches the height the
 *  grid used before it was adjustable, so an untouched grid looks unchanged. */
export const DEFAULT_HEADER_HEIGHT = 45;
export const MIN_HEADER_HEIGHT = 32;
export const MAX_HEADER_HEIGHT = 240;

export function normalizeHeaderHeight(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_HEADER_HEIGHT;
  return Math.max(MIN_HEADER_HEIGHT, Math.min(MAX_HEADER_HEIGHT, Math.round(value)));
}

export function loadSavedHeaderHeight(): number {
  if (typeof window === "undefined") return DEFAULT_HEADER_HEIGHT;
  try {
    return normalizeHeaderHeight(JSON.parse(window.localStorage.getItem(HEADER_HEIGHT_STORAGE_KEY) ?? "null"));
  } catch {
    return DEFAULT_HEADER_HEIGHT;
  }
}

/** The sales statuses a row can carry. Not a new union — the row type already
 *  spells them all out, and the toolbar filter offers exactly those. */
export type SalesStatus = DemandRow["sales_status"];

export const SALES_STATUS_VALUES: SalesStatus[] = [
  "Original", "Custom", "Part", "SWC", "Hold", "Discontinued",
];

/**
 * What the status cell and its filter show for a row's value. The value "Hold"
 * stays as it is stored (saved filters and formulas hold it); on screen it is
 * Workbench's "On Hold".
 */
export function salesStatusCellLabel(status: string | null | undefined): string {
  return status === "Hold" ? "On Hold" : status || "";
}

export { FLOOR_MAT_TYPES };
export type { FloorMatType };

/** Where a row sits when `fc_products` has no category for it: the SKU string
 *  is the fallback, same order of checks the server's mirror clause uses. */
export function categoryCodeForRow(row: DemandRow): "SC" | "CC" | "FM" | "AC" | "SWC" {
  if (row.category_code) return row.category_code;
  const normalized = row.sku.toUpperCase();
  if (isSteeringWheelSku(normalized)) return "SWC";
  if (isCarCoverSku(normalized)) return "CC";
  if (normalized.startsWith("CA-FM-") || normalized.split("-").includes("FM")) return "FM";
  if (normalized.startsWith("CA-SC-") || normalized.startsWith("CL-SC-")) return "SC";
  return "AC";
}

// Base categories (sc/cc/fm/ac) checked in the multi-select — SWC is excluded since
// it's a cross-cutting status filter, not a category.
export function checkedBaseCategories(selected: CategoryFilter[]): ("sc" | "cc" | "fm" | "ac")[] {
  return selected.filter((c): c is "sc" | "cc" | "fm" | "ac" => c !== "swc");
}

/**
 * The three toolbar filters, as row predicates. An empty selection is no
 * constraint rather than "match nothing" — a filter nobody has touched must
 * not empty the grid, and it is what the toolbar's "All …" label says.
 *
 * Both grids ran byte-identical copies of the category rule; they share these
 * now, so the next change to a filter happens once.
 */
export function matchesCategorySelection(row: DemandRow, selected: CategoryFilter[]): boolean {
  if (selected.length === 0) return true;
  // A row matches if it belongs to a checked base category, OR if its status matches a checked
  // SWC chip (regardless of the row's own category) — the SWC chip pulls in rows from
  // outside the checked categories rather than narrowing the checked categories.
  if (checkedBaseCategories(selected).some((c) => c.toUpperCase() === categoryCodeForRow(row))) return true;
  if (selected.includes("swc") && row.sales_status === "SWC") return true;
  return false;
}

export function matchesSalesStatusSelection(row: DemandRow, selected: SalesStatus[]): boolean {
  if (selected.length === 0) return true;
  return selected.includes(row.sales_status);
}

/** Floor Mat Type is an independent SKU Master field. When several product
 * categories are open together, this narrows Floor Mat rows only; rows from
 * the other selected categories remain visible. */
export function matchesFloorMatTypeSelection(row: DemandRow, selected: FloorMatType[]): boolean {
  if (selected.length === 0 || categoryCodeForRow(row) !== "FM") return true;
  return row.floor_mat_type != null && selected.includes(row.floor_mat_type);
}

/** The choices that pick rows. "no_rs" only takes rows out, so on its own it
 *  is not a selection: the zero-sales rule still applies under it. */
export function urgencyBands(selected: UrgencyFilter[]): UrgencyFilter[] {
  return selected.filter((choice) => choice !== "no_rs");
}

export function matchesUrgencySelection(row: DemandRow, selected: UrgencyFilter[]): boolean {
  // An exclusion, so it narrows whatever else is ticked instead of adding to it.
  if (selected.includes("no_rs") && row.replacing_soon_days != null) return false;
  const bands = urgencyBands(selected);
  if (bands.length === 0) return true;
  const urgency = urgStatus(row);
  return bands.some((choice) => (
    // "bo" and "rs" are not urgency bands but facts about the row, which is
    // why they read the row directly instead of going through urgStatus.
    // "rs" is a Replacing Soon registration: the `Nd` mark next to the SKU.
    choice === "bo" ? (row.back ?? 0) < 0
      : choice === "rs" ? row.replacing_soon_days != null
        : urgency === choice
  ));
}

const baseColumnGroups = ["fix", ...ALL_GROUP_KEYS].map(group =>
  new Set(ALL_COLS.filter(column => column.grp === group).map(column => column.id)),
);

/** A layout first saved while columns were hidden has no slots for them.
 * Keep every saved position relative to its neighbours. Add missing columns
 * at the end of their group, or after the preceding group if none were saved. */
export function completeBaseColumnOrder(order: ColumnOrder): ColumnOrder {
  if (!order.length) return order; // An empty layout uses the grid's default order.
  const saved = new Set(order);
  const result = [...order];
  let insertAt = 0;
  for (const group of baseColumnGroups) {
    const last = result.findLastIndex(id => group.has(id));
    if (last >= 0) insertAt = last + 1;
    const missing = [...group].filter(id => !saved.has(id));
    result.splice(insertAt, 0, ...missing);
    insertAt += missing.length;
  }
  return result;
}

/**
 * The saved order after a drag. AG Grid reports displayed columns only, so
 * the ones it left out (hidden, or not applicable to the category on screen,
 * like the floor mat columns outside Floor Mat) have to be put back.
 *
 * Each goes back right after the column it followed before. They used to be
 * appended at the very end, past the container columns: dragging anything
 * while they were not on screen sent them to the far right of the grid the
 * next time they were shown.
 */
export function mergeMovedColumnOrder(current: ColumnOrder, movedOrder: ColumnOrder): ColumnOrder {
  const moved = new Set(movedOrder);
  const leading: string[] = [];
  const following = new Map<string, string[]>();
  let anchor: string | null = null;
  for (const id of current) {
    if (moved.has(id)) {
      anchor = id;
      continue;
    }
    if (anchor === null) leading.push(id);
    else following.set(anchor, [...(following.get(anchor) ?? []), id]);
  }
  return [...leading, ...movedOrder.flatMap((id) => [id, ...(following.get(id) ?? [])])];
}

export function sameColumnOrder(a: ColumnOrder, b: ColumnOrder): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

/**
 * The half of a view-state blob an undo step needs to remember. Recording the
 * whole blob per step would put every cell colour on a hundred-deep stack; a
 * step only ever restores the keys it changed.
 */
export function viewStateSubset(
  blob: Record<string, unknown>,
  keys: string[],
): Record<string, unknown> {
  const subset: Record<string, unknown> = {};
  for (const key of keys) subset[key] = blob[key];
  return subset;
}

export const DASHBOARD_FILTERS_STORAGE_KEY = "planning-dashboard-filters";

/** What the dashboard narrows the grid by, kept across a reload — losing a
 *  set of filters to a refresh means rebuilding them by hand.
 *
 *  The search box is deliberately not here: it is typed to find one thing,
 *  not to set up a view, and a search restored days later reads as rows gone
 *  missing. The category group is not here either — it rides the URL, so a
 *  shared link opens on what the sender was looking at. */
export interface DashboardFiltersState {
  columnFilters: Map<string, ColumnFilter>;
  /** Empty means every status, not none. */
  salesStatusFilter: SalesStatus[];
  /** Empty means every Floor Mat Type. Applies to Floor Mat rows only. */
  floorMatTypeFilter: FloorMatType[];
  /** Empty means every urgency, not none. */
  urgencyFilter: UrgencyFilter[];
  skuPartFilters: SkuPartFiltersByCategory;
  /** Stored alongside the filters because it is remembered for the same
   *  reason, but it is not one of them: the toolbar's filter reset leaves the
   *  sort alone, and an ordering does not count towards its badge. */
  sort: GridSort | null;
}

const URGENCY_FILTER_VALUES = new Set<UrgencyFilter>(["crit", "warn", "bo", "over", "rs", "no_rs"]);
const SALES_STATUS_SET = new Set<string>(SALES_STATUS_VALUES);
const FLOOR_MAT_TYPE_SET = new Set<string>(FLOOR_MAT_TYPES);

/** What the single-choice "All Types" select used to store, and the status
 *  each of its values stood for. Saved preferences outlive the widget, so a
 *  stored scalar is read as the one-status selection it always meant. */
const LEGACY_PRODUCT_FILTER: Record<string, SalesStatus[]> = {
  all: [],
  orig: ["Original"],
  cust: ["Custom"],
  part: ["Part"],
};

function parseSalesStatusFilter(value: unknown): SalesStatus[] {
  if (typeof value === "string") return LEGACY_PRODUCT_FILTER[value] ?? [];
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is SalesStatus => typeof entry === "string" && SALES_STATUS_SET.has(entry));
}

function parseFloorMatTypeFilter(value: unknown): FloorMatType[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is FloorMatType => typeof entry === "string" && FLOOR_MAT_TYPE_SET.has(entry));
}

/** Reads `?status=`, which may name more than one band. A link from the home
 *  dashboard's cards still carries a single value and still works. */
export function parseUrgencyParam(value: string | null): UrgencyFilter[] {
  if (!value) return [];
  const bands = value
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .filter((token): token is UrgencyFilter => URGENCY_FILTER_VALUES.has(token as UrgencyFilter));
  return [...new Set(bands)];
}

function parseUrgencyFilter(value: unknown): UrgencyFilter[] {
  // The single-choice select stored one value or null.
  if (typeof value === "string") {
    return URGENCY_FILTER_VALUES.has(value as UrgencyFilter) ? [value as UrgencyFilter] : [];
  }
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is UrgencyFilter => typeof entry === "string" && URGENCY_FILTER_VALUES.has(entry as UrgencyFilter));
}

export function serializeDashboardFilters(filters: DashboardFiltersState): Record<string, unknown> {
  return {
    columnFilters: serializeColumnFilters(filters.columnFilters),
    salesStatusFilter: filters.salesStatusFilter,
    floorMatTypeFilter: filters.floorMatTypeFilter,
    urgencyFilter: filters.urgencyFilter,
    skuPartFilters: filters.skuPartFilters,
    sort: filters.sort,
  };
}

const BASE_CATEGORIES: BaseCategoryFilter[] = ["sc", "cc", "fm", "ac"];

function readSkuPartFilterGroup(value: unknown): SkuPartFilters | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const filters = emptySkuPartFilters();
  let any = false;
  for (const [key, values] of Object.entries(value as Record<string, unknown>)) {
    if (!(key in filters)) continue;
    if (Array.isArray(values) && values.every((entry) => typeof entry === "string")) {
      filters[key as SkuPartFilterKey] = values as string[];
      if (values.length) any = true;
    }
  }
  return any ? filters : null;
}

/**
 * Reads stored SKU part filters, in either shape.
 *
 * They used to be one flat set applied to every row. Such a blob names no
 * category, so it goes to the first category whose key set accounts for every
 * key that carries values, in `sc, cc, fm, ac` order — Seat Cover and
 * Accessories share a vocabulary, so nothing could tell those two apart, and
 * `sc` is both the earlier and the dashboard's default. A blob no category can
 * account for is dropped rather than guessed: restoring it onto the wrong one
 * would silently empty that category, which is the bug this shape replaced.
 */
function parseSkuPartFilters(value: unknown): SkuPartFiltersByCategory {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const candidate = value as Record<string, unknown>;

  const byCategory: SkuPartFiltersByCategory = {};
  let sawCategoryKey = false;
  for (const category of BASE_CATEGORIES) {
    if (!(category in candidate)) continue;
    sawCategoryKey = true;
    const group = readSkuPartFilterGroup(candidate[category]);
    if (group) byCategory[category] = group;
  }
  if (sawCategoryKey) return byCategory;

  const flat = readSkuPartFilterGroup(candidate);
  if (!flat) return {};
  const usedKeys = (Object.keys(flat) as SkuPartFilterKey[]).filter((key) => flat[key].length > 0);
  const owners = BASE_CATEGORIES.filter((category) => {
    const keys = new Set(skuFilterKeysForProduct(category));
    return usedKeys.every((key) => keys.has(key));
  });
  return owners.length > 0 ? { [owners[0]]: flat } : {};
}

export function normalizeDashboardFilters(value: unknown): DashboardFiltersState {
  const empty: DashboardFiltersState = {
    columnFilters: new Map(),
    salesStatusFilter: [],
    floorMatTypeFilter: [],
    urgencyFilter: [],
    skuPartFilters: {},
    sort: null,
  };
  if (!value || typeof value !== "object" || Array.isArray(value)) return empty;
  const candidate = value as Record<string, unknown>;

  const skuPartFilters = parseSkuPartFilters(candidate.skuPartFilters);

  return {
    columnFilters: parseColumnFilters(candidate.columnFilters),
    // `productFilter` is the key the single-choice select wrote; anything
    // saved before this became a multi-select still comes back through it.
    salesStatusFilter: parseSalesStatusFilter(candidate.salesStatusFilter ?? candidate.productFilter),
    floorMatTypeFilter: parseFloorMatTypeFilter(candidate.floorMatTypeFilter),
    urgencyFilter: parseUrgencyFilter(candidate.urgencyFilter),
    skuPartFilters,
    sort: normalizeGridSort(candidate.sort),
  };
}

export function loadSavedDashboardFilters(): DashboardFiltersState {
  if (typeof window === "undefined") return normalizeDashboardFilters(null);
  try {
    return normalizeDashboardFilters(JSON.parse(window.localStorage.getItem(DASHBOARD_FILTERS_STORAGE_KEY) ?? "null"));
  } catch {
    return normalizeDashboardFilters(null);
  }
}

export const ROW_HEIGHTS_STORAGE_KEY = "planning-dashboard-row-heights";

/** Per-row height overrides, keyed by master SKU. Only rows the user has
 *  actually dragged appear here; everything else follows the grid-wide height,
 *  the same way Sheets keeps a default row height plus the rows you resized. */
export type RowHeights = Record<string, number>;

export function normalizeRowHeights(value: unknown): RowHeights {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([sku, height]) => sku.length > 0 && sku.length <= 200 && typeof height === "number" && Number.isFinite(height))
      .map(([sku, height]) => [sku, normalizeRowHeight(height)]),
  );
}

export function loadSavedRowHeights(): RowHeights {
  if (typeof window === "undefined") return {};
  try {
    return normalizeRowHeights(JSON.parse(window.localStorage.getItem(ROW_HEIGHTS_STORAGE_KEY) ?? "null"));
  } catch {
    return {};
  }
}

/** Columns that spread over several lines once the rows are taller than
 *  DEFAULT_ROW_HEIGHT. These are the left-aligned text columns, the only ones
 *  whose value is clipped to a single line today — extra row height would
 *  otherwise just add empty space above and below the same truncated string. */
export const WRAPPING_ROW_COLUMN_IDS = [
  "cont_info", "sku", "inb_lst", "workflow_note", "workflow_note_2", "workflow_note_3",
  // Floor mat cells that list one value per 3rd Row SKU / old set SKU. The
  // Pre-Order and stock ones are left-aligned so each line sits beside its SKU.
  "fm_po3", "fm_third", "fm_third_stock", "fm_old",
] as const;

export type ResizableColumnId = "row_num" | "cont_info" | "sku" | "inb_lst";
export type ColumnWidths = Record<string, number>;
export type ColumnOrder = string[];
export type ColumnVisibility = Record<string, boolean>;
export type ColumnColorSettings = Record<string, { cell?: string; header?: string }>;
export type CellColorSettings = Record<string, string>;

/** Cell keys are `<sku>::<physical column id>`. An explicit cell fill normally
 * overrides its column fill, but applying a fill to an entire column means
 * those overrides must be removed so every row follows the new column color. */
export function cellColorOverridesForColumns(
  colors: CellColorSettings,
  columnIds: readonly string[],
): Array<[string, string]> {
  const selected = new Set(columnIds);
  return Object.entries(colors).filter(([key]) => {
    const separator = key.indexOf("::");
    return separator >= 0 && selected.has(key.slice(separator + 2));
  });
}

export function clearCellColorOverridesForColumns(
  colors: CellColorSettings,
  columnIds: readonly string[],
): CellColorSettings {
  const overrides = cellColorOverridesForColumns(colors, columnIds);
  if (!overrides.length) return colors;
  const next = { ...colors };
  for (const [key] of overrides) delete next[key];
  return next;
}
export type TextFormatSettings = { fontSize?: number; bold?: boolean; color?: string };
export type ColumnTextFormatSettings = Record<string, { cell?: TextFormatSettings; header?: TextFormatSettings }>;
export type CellTextFormatSettings = Record<string, TextFormatSettings>;
export type SkuPartFilterKey = "formula" | "fabric" | "seat" | "no" | "size" | "color" | "tone" | "type" | "prefix" | "productCode" | "surface" | "material" | "vehiclePosition" | "make" | "model";
export type SkuParts = Record<SkuPartFilterKey, string>;
export type SkuPartFilters = Record<SkuPartFilterKey, string[]>;
/**
 * SKU part filters, kept per product category.
 *
 * They have to be: the keys mean different things per category — `no` is a
 * Seat Cover's size, `fabric` is a Car Cover's — and the option lists are
 * harvested from one category's rows. Held flat and applied to every row, a
 * Seat Cover "Size 15" matched `no: ""` on every Car Cover row and wiped the
 * whole category out of the grid.
 */
export type SkuPartFiltersByCategory = Partial<Record<BaseCategoryFilter, SkuPartFilters>>;

export type EditMenuAvailability = {
  canUndo: boolean;
  canRedo: boolean;
  canCut: boolean;
  canCopy: boolean;
  canPaste: boolean;
  canDelete: boolean;
};
/** Exposed by the AG Grid variant so a toolbar Edit menu owned by the parent
 *  dashboard can drive Undo/Redo/Cut/Copy/Paste/Delete without reaching into
 *  the grid's internal selection/history refs. */
export type EditMenuActions = {
  undo: () => void;
  redo: () => void;
  cut: () => void;
  copy: () => void;
  paste: () => void;
  deleteSelection: () => void;
  getAvailability: () => EditMenuAvailability;
  /** Drops every column-header filter at once, as one undoable step. The
   *  toolbar's own filters are the dashboard's to reset. */
  clearColumnFilters: () => void;
};

/** A fresh, unshared set of empty filters. Returned by call rather than held
 *  as a module constant: the values are arrays, and the old shared object was
 *  handed out by reference to every consumer. */
export function emptySkuPartFilters(): SkuPartFilters {
  return {
    formula: [], fabric: [], seat: [], no: [], size: [], color: [], tone: [], type: [],
    prefix: [], productCode: [], surface: [], material: [], vehiclePosition: [], make: [], model: [],
  };
}

export const EMPTY_SKU_PART_FILTERS: SkuPartFilters = {
  formula: [],
  fabric: [],
  seat: [],
  no: [],
  size: [],
  color: [],
  tone: [],
  type: [],
  prefix: [],
  productCode: [],
  surface: [],
  material: [],
  vehiclePosition: [],
  make: [],
  model: [],
};

export const EMPTY_SKU_PARTS: SkuParts = {
  formula: "",
  fabric: "",
  seat: "",
  no: "",
  size: "",
  color: "",
  tone: "",
  type: "",
  prefix: "",
  productCode: "",
  surface: "",
  material: "",
  vehiclePosition: "",
  make: "",
  model: "",
};

export const RESIZABLE_COLUMN_LIMITS: Record<ResizableColumnId, { min: number; max: number }> = {
  row_num:   { min: 36, max: 90  },
  cont_info: { min: 90, max: 320 },
  sku:       { min: 160, max: 420 },
  inb_lst:   { min: 120, max: 420 },
};

export function isResizableColumnId(value: string): value is ResizableColumnId {
  return value in RESIZABLE_COLUMN_LIMITS;
}

export function clampColumnWidth(columnId: ResizableColumnId, width: number): number {
  const { min, max } = RESIZABLE_COLUMN_LIMITS[columnId];
  return Math.min(max, Math.max(min, width));
}

export function loadSavedColumnWidths(): ColumnWidths {
  if (typeof window === "undefined") return {};
  try {
    const stored = JSON.parse(window.localStorage.getItem(COLUMN_WIDTHS_STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(stored)
        .filter(([key, value]) => key.length > 0 && key.length <= 200 && typeof value === "number" && Number.isFinite(value))
        .map(([key, value]) => [
          key,
          isResizableColumnId(key)
            ? clampColumnWidth(key, value as number)
            : Math.min(1000, Math.max(24, value as number)),
        ])
    ) as ColumnWidths;
  } catch {
    return {};
  }
}

export function isValidHexColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);
}

export function loadSavedColumnColors(): ColumnColorSettings {
  if (typeof window === "undefined") return {};
  try {
    const stored = JSON.parse(window.localStorage.getItem(COLUMN_COLORS_STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(stored)
        .map(([key, value]) => {
          if (!value || typeof value !== "object" || Array.isArray(value)) return null;
          const entry = value as Record<string, unknown>;
          const next = {
            ...(isValidHexColor(entry.cell) ? { cell: entry.cell } : {}),
            ...(isValidHexColor(entry.header) ? { header: entry.header } : {}),
          };
          return next.cell || next.header ? [key, next] : null;
        })
        .filter((entry): entry is [string, { cell?: string; header?: string }] => entry !== null),
    );
  } catch {
    return {};
  }
}

export function loadSavedColumnOrder(): ColumnOrder {
  if (typeof window === "undefined") return [];
  try {
    const stored = JSON.parse(window.localStorage.getItem(COLUMN_ORDER_STORAGE_KEY) ?? "[]") as unknown;
    if (!Array.isArray(stored)) return [];
    return ensureAdditionalNotesInColumnOrder(Array.from(new Set(
      stored.filter((value): value is string => typeof value === "string" && value.length > 0 && value.length <= 300),
    )).slice(0, 5000));
  } catch {
    return [];
  }
}

export function ensureAdditionalNotesInColumnOrder(order: ColumnOrder): ColumnOrder {
  if (!order.length) return order;
  const next = [...order];
  // A saved order from before Floor Mat Type existed should show the new
  // identity column beside Sales Status, not append it at the far right.
  if (next.includes("status") && !next.includes("floor_mat_type")) {
    next.splice(next.indexOf("status") + 1, 0, "floor_mat_type");
  }
  // Same for Fixed Size, which sits after Floor Mat Type.
  if (next.includes("floor_mat_type") && !next.includes("fixed_size")) {
    next.splice(next.indexOf("floor_mat_type") + 1, 0, "fixed_size");
  }
  if (next.includes("workflow_note")) {
    let insertAt = next.indexOf("workflow_note") + 1;
    for (const columnId of ["workflow_note_2", "workflow_note_3"]) {
      const existingIndex = next.indexOf(columnId);
      if (existingIndex >= 0) {
        insertAt = Math.max(insertAt, existingIndex + 1);
        continue;
      }
      next.splice(insertAt, 0, columnId);
      insertAt += 1;
    }
  }
  const eastAnchor = Math.max(...["e90", "e60", "e30", "e15", "e7", "epre"].map((id) => next.indexOf(id)));
  if (eastAnchor >= 0) {
    let insertAt = eastAnchor + 1;
    for (const columnId of ["f90", "f60", "f30", "f15", "f7", "fpre"]) {
      const existingIndex = next.indexOf(columnId);
      if (existingIndex >= 0) {
        insertAt = Math.max(insertAt, existingIndex + 1);
        continue;
      }
      next.splice(insertAt, 0, columnId);
      insertAt += 1;
    }
  }
  // Warehouses added after the order was saved (Dream Trans, Linkone) would
  // otherwise land at the far right of the grid and in a second "Inventory"
  // run at the bottom of the column picker. Slot them after the last of the
  // original four warehouse columns instead.
  const warehouseAnchor = Math.max(...["fullerton", "canary", "ttm", "ttm_jeff"].map((id) => next.indexOf(id)));
  if (warehouseAnchor >= 0) {
    let insertAt = warehouseAnchor + 1;
    for (const columnId of ["dream_trans", "linkone"]) {
      const existingIndex = next.indexOf(columnId);
      if (existingIndex >= 0) {
        insertAt = Math.max(insertAt, existingIndex + 1);
        continue;
      }
      next.splice(insertAt, 0, columnId);
      insertAt += 1;
    }
  }
  // Floor mat set columns go after the last base column of an order saved
  // before they existed (in practice right after S.O.D.), where the default
  // freeze does not reach them; Loose Sets On Hand goes right before Total
  // Stock.
  const baseColumnIds = new Set(ALL_COLS.map((column) => column.id));
  const floorMatColumnIds = new Set<string>(FLOOR_MAT_COLUMN_IDS);
  let lastBaseIndex = -1;
  next.forEach((id, index) => {
    if (baseColumnIds.has(id) && !floorMatColumnIds.has(id)) lastBaseIndex = index;
  });
  if (lastBaseIndex >= 0) {
    // A set column added later (the fixed FM02 / FM03 ones) joins the set
    // columns the order already has, wherever the user moved them: right after
    // the one that precedes it in the canonical list, or before the first one
    // that follows it. Only an order with none of them gets the block after
    // the last base column.
    let previous: string | null = null;
    for (const columnId of FLOOR_MAT_COLUMN_IDS) {
      if (!next.includes(columnId)) {
        if (previous !== null) {
          next.splice(next.indexOf(previous) + 1, 0, columnId);
        } else {
          const following = FLOOR_MAT_COLUMN_IDS.find((id) => next.includes(id));
          const baseIndex = next.findLastIndex((id) => baseColumnIds.has(id) && !floorMatColumnIds.has(id));
          next.splice(following ? next.indexOf(following) : baseIndex + 1, 0, columnId);
        }
      }
      previous = columnId;
    }
  }
  if (!next.includes("loose_on_hand") && next.includes("total")) {
    next.splice(next.indexOf("total"), 0, "loose_on_hand");
  }
  return next;
}

/**
 * Where the freeze goes when columns are hidden. If the freeze column itself
 * is still shown, nothing changes. Otherwise the frozen block just loses that
 * column: the freeze moves to the nearest shown column before it in the
 * display order (or, with none before, the nearest after).
 *
 * It used to jump to the last shown column of ALL_COLS, which has nothing to
 * do with where the user had put the freeze: hiding the freeze column
 * re-froze the grid through an unrelated column far to the right.
 */
export function freezeColumnAfterHiding(
  freezeUntil: string,
  columnOrder: readonly string[],
  isShown: (columnId: string) => boolean,
): string {
  if (isShown(freezeUntil)) return freezeUntil;
  const baseColumnIds = ALL_COLS.map((column) => column.id);
  const baseColumnIdSet = new Set(baseColumnIds);
  const ordered = columnOrder.filter((id) => baseColumnIdSet.has(id));
  const orderedSet = new Set(ordered);
  // Columns a saved order does not mention yet sit after the ones it does.
  const sequence = [...ordered, ...baseColumnIds.filter((id) => !orderedSet.has(id))];
  const index = sequence.indexOf(freezeUntil);
  if (index < 0) return freezeUntil;
  for (let i = index - 1; i >= 0; i -= 1) if (isShown(sequence[i])) return sequence[i];
  for (let i = index + 1; i < sequence.length; i += 1) if (isShown(sequence[i])) return sequence[i];
  return freezeUntil;
}

function normalizeTextFormat(value: unknown): TextFormatSettings | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entry = value as Record<string, unknown>;
  const normalized: TextFormatSettings = {
    ...(typeof entry.fontSize === "number" && Number.isFinite(entry.fontSize)
      ? { fontSize: Math.min(48, Math.max(6, Math.round(entry.fontSize))) }
      : {}),
    ...(typeof entry.bold === "boolean" ? { bold: entry.bold } : {}),
    ...(isValidHexColor(entry.color) ? { color: entry.color.toUpperCase() } : {}),
  };
  return Object.keys(normalized).length ? normalized : null;
}

export function loadSavedColumnTextFormats(): ColumnTextFormatSettings {
  if (typeof window === "undefined") return {};
  try {
    const stored = JSON.parse(window.localStorage.getItem(COLUMN_TEXT_FORMATS_STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(stored)
        .map(([key, value]) => {
          if (!value || typeof value !== "object" || Array.isArray(value)) return null;
          const entry = value as Record<string, unknown>;
          const cell = normalizeTextFormat(entry.cell);
          const header = normalizeTextFormat(entry.header);
          return cell || header ? [key, { ...(cell ? { cell } : {}), ...(header ? { header } : {}) }] : null;
        })
        .filter((entry): entry is [string, { cell?: TextFormatSettings; header?: TextFormatSettings }] => entry !== null),
    );
  } catch {
    return {};
  }
}

export function loadSavedCellTextFormats(): CellTextFormatSettings {
  if (typeof window === "undefined") return {};
  try {
    const stored = JSON.parse(window.localStorage.getItem(CELL_TEXT_FORMATS_STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(stored)
        .map(([key, value]) => {
          const format = normalizeTextFormat(value);
          return format ? [key, format] : null;
        })
        .filter((entry): entry is [string, TextFormatSettings] => entry !== null),
    );
  } catch {
    return {};
  }
}

function normalizeSkuNumber(value: string | undefined) {
  if (!value) return "";
  return /^\d+$/.test(value) ? String(Number.parseInt(value, 10)) : value;
}

/** Which category's SKU filters apply to a row. Mirrors the dashboard's own
 *  inference so a row and its filter agree on where it belongs; SWC rides with
 *  Car Cover, which is the vocabulary its SKUs are built from. */
export function baseCategoryForRow(
  row: Pick<DemandRow, "sku" | "category_code">,
): BaseCategoryFilter | null {
  const code = row.category_code ?? inferCategoryCodeFromSku(row.sku);
  if (code === "SC") return "sc";
  if (code === "CC" || code === "SWC") return "cc";
  if (code === "FM") return "fm";
  if (code === "AC") return "ac";
  return null;
}

function inferCategoryCodeFromSku(sku: string): "SC" | "CC" | "FM" | "AC" | "SWC" | null {
  const normalized = String(sku ?? "").trim().toUpperCase();
  if (!normalized) return null;
  if (isSteeringWheelSku(normalized)) return "SWC";
  if (isCarCoverSku(normalized)) return "CC";
  const parts = normalized.split("-");
  if (parts[1] === "SC") return "SC";
  if (parts[1] === "FM" || parts.includes("FM")) return "FM";
  return null;
}

export function skuFilterKeysForProduct(product: "sc" | "cc" | "fm" | "ac"): SkuPartFilterKey[] {
  if (product === "cc") return ["formula", "fabric", "size", "color", "type"];
  if (product === "fm") return ["prefix", "productCode", "surface", "material", "vehiclePosition", "make", "model"];
  return ["seat", "no", "color", "tone"];
}

export function skuPartsForRow(row: Pick<DemandRow, "sku" | "seat" | "no" | "color" | "tone" | "category_code">): SkuParts {
  const parts = String(row.sku ?? "").trim().toUpperCase().split("-");
  // A car cover in either SKU format: the fabric sits before the line in the
  // unified one, so the parts are read by name rather than by position.
  const carCover = carCoverSegments(String(row.sku ?? ""));
  if (carCover) {
    const at = (index: number | null) => (index === null ? "" : carCover.parts[index] ?? "");
    return {
      ...EMPTY_SKU_PARTS,
      formula: at(carCover.line),
      fabric: normalizeSkuNumber(at(carCover.fabric)),
      size: at(carCover.size),
      color: at(carCover.color),
      type: at(carCover.style),
    };
  }
  const unified = parseUnifiedSku(String(row.sku ?? ""));
  // A steering wheel cover in the unified format (CA-SW-13-AG-38-BK-1TO) shows
  // under the car cover filters, as CA-SWC-… rows do below.
  if (unified?.product === "SW") {
    return {
      ...EMPTY_SKU_PARTS,
      formula: unified.identifier1,
      fabric: normalizeSkuNumber(unified.material),
      size: unified.identifier2,
      color: unified.color,
      type: unified.style,
    };
  }
  // A floor mat in the unified format: CA-FM-80-FS-13726-BK-1TO, or the 3rd
  // row CA-FM-80-S3-BM-X705-BK-1TO whose second identifier is make-model. It
  // has no surface segment any more.
  if (unified?.product === "FM") {
    const [first, ...rest] = unified.identifier2.split("-");
    return {
      ...EMPTY_SKU_PARTS,
      prefix: "CA",
      productCode: "FM",
      material: normalizeSkuNumber(unified.material),
      vehiclePosition: unified.identifier1,
      make: rest.length > 0 ? first : "",
      model: rest.length > 0 ? rest.join("-") : first,
    };
  }
  if (row.category_code === "CC" || row.category_code === "SWC" || parts[0] === "CC") {
    if (/^\d+$/.test(parts[1] ?? "")) {
      return {
        ...EMPTY_SKU_PARTS,
        fabric: normalizeSkuNumber(parts[1]),
        size: parts[2] ?? "",
        color: parts[3] ?? "",
        type: parts[4] ?? "",
      };
    }
    return {
      ...EMPTY_SKU_PARTS,
      formula: parts[1] ?? "",
      fabric: normalizeSkuNumber(parts[2]),
      size: parts[3] ?? "",
      color: parts[4] ?? "",
      type: parts[5] ?? "",
    };
  }
  if ((parts[0] === "CA" || parts[0] === "CL") && parts[1] === "SC" && parts.length >= 6) {
    for (let index = parts.length - 4; index >= 2; index -= 1) {
      const [seat, no, color, tone] = parts.slice(index, index + 4);
      if ((seat === "F" || seat === "B" || seat === "R" || seat === "E") && /^\d+$/.test(no ?? "") && color && tone) {
        return { ...EMPTY_SKU_PARTS, seat, no: normalizeSkuNumber(no), color, tone };
      }
    }
    // No position/size quadruple in the SKU. Fall through to the row's own
    // seat/no/color/tone rather than returning all blanks: ~360 Seat Cover
    // SKUs do not match the pattern, and a blank part can never satisfy a
    // filter, so they vanished the moment any SKU filter was set.
  }
  if ((parts[0] === "CA" || parts[0] === "CL") && parts[1] === "FM" && parts.length >= 4) {
    return {
      ...EMPTY_SKU_PARTS,
      prefix: parts[0] ?? "",
      productCode: parts[1] ?? "",
      surface: parts[2] ?? "",
      material: normalizeSkuNumber(parts[3]),
      vehiclePosition: parts[4] ?? "",
      make: parts[5] ?? "",
      model: parts.slice(6).join("-"),
    };
  }

  const rowParts: SkuParts = {
    ...EMPTY_SKU_PARTS,
    seat: String(row.seat ?? "").trim().toUpperCase(),
    no: row.no === null || row.no === undefined || row.no === 0 ? "" : String(row.no).trim().toUpperCase(),
    color: String(row.color ?? "").trim().toUpperCase(),
    tone: String(row.tone ?? "").trim().toUpperCase(),
  };
  if (rowParts.seat || rowParts.no || rowParts.color || rowParts.tone) return rowParts;

  return EMPTY_SKU_PARTS;
}

/**
 * Whether a row survives the SKU part filters.
 *
 * Only the filters belonging to the row's own category are applied. A Car
 * Cover row is not asked to satisfy a Seat Cover's "Size", which it has no
 * value for and could never match.
 */
export function skuMatchesPartFilters(
  row: Pick<DemandRow, "sku" | "seat" | "no" | "color" | "tone" | "category_code">,
  filtersByCategory: SkuPartFiltersByCategory,
): boolean {
  const category = baseCategoryForRow(row);
  const filters = category ? filtersByCategory[category] : undefined;
  if (!filters) return true;

  const parts = skuPartsForRow(row);
  return (Object.keys(filters) as SkuPartFilterKey[]).every((key) => {
    const filterValues = filters[key];
    return !filterValues.length || filterValues.includes(parts[key]);
  });
}

/** Whether anything is actually being filtered, across every category. */
export function hasAnySkuPartFilter(filtersByCategory: SkuPartFiltersByCategory): boolean {
  return Object.values(filtersByCategory).some(
    (filters) => filters && Object.values(filters).some((values) => values.length > 0),
  );
}

export function loadSavedCellColors(): CellColorSettings {
  if (typeof window === "undefined") return {};
  try {
    const stored = JSON.parse(window.localStorage.getItem(CELL_COLORS_STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(stored).filter((entry): entry is [string, string] => isValidHexColor(entry[1])),
    );
  } catch {
    return {};
  }
}

// ─────────────────────────────────────────────────────────────────────────────

// ── Con. Qty / Rem. Qty split (Floor Mat) ────────────────────────────────────
//
// A container item's quantity is new production plus the remaining / mistake
// stock allocated to it (remaining stock is used first, automatically). For
// Floor Mat rows the two are shown apart, as on the planning sheet: Con. Qty is
// new production only and the container's Rem. Qty is the remaining stock used
// in that container. The two add up to the item quantity, so CBM, Avail Qty and
// everything downstream are unchanged. Other categories keep the single total
// in Con. Qty and the unallocated remaining stock in Rem. Qty.
// (Planning team request, confirmed 2026-11-17: Floor Mat only.)

export function splitsRemainingFromConQty(row: Pick<DemandRow, "sku" | "category_code">): boolean {
  return baseCategoryForRow(row) === "fm";
}

type ConQtyParts = { inbound_qty?: number | null; allocated_remaining_qty?: number | null };

/**
 * What a Con. Qty cell reads, as text: the quantity, a 0 when one was typed in
 * and kept (planning team, 2026-12-17), or nothing. "" and "0" are different
 * entries: Delete leaves the first, typing 0 the second. The typed 0 is a
 * marker that a quantity was taken out; the cell holds nothing either way.
 */
/** Con. Qty as a column filter reads it: an empty cell is a blank (null), a
 *  typed 0 is 0. They are separate entries in the filter's list. */
export function conQtyFilterValue(shownQty: number, zeroMark: boolean | null | undefined): number | null {
  if (shownQty > 0) return shownQty;
  return zeroMark ? 0 : null;
}

export function conQtyCellText(shownQty: number, zeroMark: boolean | null | undefined): string {
  if (shownQty > 0) return String(shownQty);
  return zeroMark ? "0" : "";
}

/** The number the Con. Qty cell shows and takes: new production for Floor Mat, the item total otherwise. */
export function conQtyShown(row: Pick<DemandRow, "sku" | "category_code">, cell: ConQtyParts | undefined): number {
  const total = cell?.inbound_qty ?? 0;
  return splitsRemainingFromConQty(row) ? Math.max(0, total - (cell?.allocated_remaining_qty ?? 0)) : total;
}

/** The item total behind a number entered in Con. Qty: for Floor Mat, the remaining stock already used here stays. */
export function conQtyTotalFor(
  row: Pick<DemandRow, "sku" | "category_code">,
  enteredQty: number,
  allocatedRemainingQty: number,
): number {
  return splitsRemainingFromConQty(row) ? enteredQty + Math.max(0, allocatedRemainingQty) : enteredQty;
}

/**
 * The number a container's Rem. Qty cell shows. Floor Mat: the remaining stock
 * used in that container, and nothing under Base (unused remaining stock is on
 * the Available Stock Management page). Otherwise: the SKU's unused remaining
 * and mistake stock, the same in every container.
 */
export function remQtyShown(
  row: Pick<DemandRow, "sku" | "category_code" | "remaining" | "mistake">,
  cell: ConQtyParts | undefined,
  isBaseline: boolean,
): number {
  if (splitsRemainingFromConQty(row)) return isBaseline ? 0 : Math.max(0, cell?.allocated_remaining_qty ?? 0);
  return (row.remaining ?? 0) + (row.mistake ?? 0);
}

export const CON_SUBCOLS: ConSubColDef[] = [
  { id: "ccbm",  label: "CBM",          w: 58, align: "num", tint: "t-cn",      val: (cd, _c, row) => {
    const qty = cd.inbound_qty ?? 0;
    const cbmUnit = row?.cbm_per_unit ?? 0;
    return qty && cbmUnit ? (Math.round(qty * cbmUnit * 100) / 100).toFixed(2) : "";
  } },
  { id: "inb_qty", label: "Con.\nQty",   w: 48, align: "num", tint: "t-cn", val: (cd, _c, row) => {
    // A typed 0 is shown where the cell would otherwise be blank.
    const typedZero = cd.zero_mark ? 0 : "";
    if (cd.inbound_qty === null || cd.inbound_qty === undefined) return typedZero;
    // Floor Mat with nothing newly produced: blank, the quantity is under Rem. Qty.
    if (row && splitsRemainingFromConQty(row)) return conQtyShown(row, cd) || typedZero;
    return cd.inbound_qty;
  } },
  { id: "remaining", label: "Rem. Qty",    w: 54, align: "num", tint: "t-cn",      val: (cd, container, row) => {
    const total = remQtyShown(row, cd, container.status === "baseline");
    return total > 0 ? total : "";
  } },
  // Floor mat only (CATEGORY_SCOPED_CON_SUBCOLS). On a master row: the sets its
  // components arriving in this container make possible, which Avail Qty
  // includes. On a component row with an order here: the masters those units
  // pair into.
  { id: "loose",    label: "Loose Sets\nOrdered", w: 76, align: "num", tint: "t-cn", val: (_cd, container, row) => {
    if (container.status === "baseline") return "";
    const sets = looseSetsOrdered(row.sku, container.name);
    if (sets > 0) return sets;
    return componentPairingLines(row.sku, container.name).join(", ");
  } },
  // Component units arriving here that can pair, after the component's own backorder.
  { id: "fm_1st",   label: "1st\nUsable",  w: 48, align: "num", tint: "t-cn", val: (_cd, container, row) => usableArrival(row.sku, container.name, "front") ?? "" },
  { id: "fm_2nd",   label: "2nd\nUsable",  w: 48, align: "num", tint: "t-cn", val: (_cd, container, row) => usableArrival(row.sku, container.name, "rear") ?? "" },
  // Cumulative pairs once this container has arrived; under Base, the current pairs.
  { id: "fm_after", label: "Pairs\nAfter", w: 48, align: "num", tint: "t-cn", val: (_cd, container, row) => pairsAfter(row.sku, container.name, container.status === "baseline") ?? "" },
  { id: "oo",        label: "Open\nOrders", w: 44, align: "num", tint: "t-cn",      val: (cd) => Math.round(cd.open_orders || 0) },
  { id: "avail", label: "Avail\nQty",   w: 44, align: "num", tint: "t-cn",      val: (cd) => cd.avail_qty !== null && cd.avail_qty !== undefined ? Math.round(cd.avail_qty) : "" },
  { id: "est",   label: "Est.\nSales",  w: 44, align: "num", tint: "t-cn",      val: (cd) => Math.round(cd.est_sales ?? 0) || 0 },
  { id: "cbo",   label: "Back\nOrder",  w: 44, align: "num", tint: "t-cn",      val: (cd) => {
    const v = Math.round(cd.backorder || 0);
    return v ? { html: `<span class="bo-pos">${v}</span>` } : { html: `<span class="lv-dim">0</span>` };
  }},
  { id: "carry", label: "Carry\nover",  w: 52, align: "num", tint: "t-cn", val: (cd) => cd.carryover !== null && cd.carryover !== undefined ? Math.round(cd.carryover) : "" },
  { id: "life",  label: "Inv.\nLife",   w: 42, align: "num", tint: "t-cn-life", val: (cd) => {
    const v = cd.inv_life;
    if (v === null || v === undefined) return "";
    return { html: `<span class="${lifeCls(v)}">${Math.round(v)}</span>` };
  }},
  { id: "esod",  label: "EST.\nSOD",    w: 92, align: "ctr", tint: "t-cn-sod", fontSize: 10, val: (cd) => {
    if (!cd.est_sod) return "";
    const d = daysTo(cd.est_sod);
    const cls = d !== null && d <= 30 ? "sod-crit" : d !== null && d <= 60 ? "sod-warn" : "sod-ok";
    return { html: `<span class="${cls}">${cd.est_sod}</span>` };
  }},
  { id: "psod",  label: "Plan\nSOD",    w: 92, align: "ctr", tint: "t-cn-sod", fontSize: 10, val: (cd) => cd.plan_sod ? { html: `<span style="color:#9A9790">${cd.plan_sod}</span>` } : "" },
];
