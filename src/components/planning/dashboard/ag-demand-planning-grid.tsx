"use client";

import { workbenchStatusWord } from "@/lib/planning/workbench-container-status";
import { isCarCoverSku, isSteeringWheelSku } from "@/lib/planning/sku-format";
import { memo, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { toast } from "sonner";
import { warnIfNotInWorkbench } from "@/features/planning/workbench-container-note";
import { AgGridProvider, AgGridReact, type CustomCellEditorProps } from "ag-grid-react";
import { ArrowUpDown, CalendarDays, ChartColumn, ChevronLeft, ChevronRight, ClipboardPaste, Pin, PinOff, Copy, ExternalLink, Scissors, Search } from "lucide-react";
import {
  AllCommunityModule,
  themeQuartz,
  type ColDef as AgColDef,
  type ColGroupDef,
  type CellClickedEvent,
  type CellClassParams,
  type CellMouseDownEvent,
  type CellMouseOverEvent,
  type ColumnResizedEvent,
  type GridApi,
  type ICellRendererParams,
  type ITooltipParams,
  type IHeaderGroupParams,
  type IHeaderParams,
} from "ag-grid-community";
import {
  ALL_COLS,
  DEFAULT_COLUMN_FILTER_MENU_SIZE,
  DEFAULT_ROW_HEIGHT,
  DEFAULT_HEADER_HEIGHT,
  defaultContainerHeaderPalette,
  COLUMN_WIDTHS_STORAGE_KEY,
  CON_SUBCOLS,
  conQtyCellText,
  conQtyFilterValue,
  conQtyShown,
  conQtyTotalFor,
  remQtyShown,
  splitsRemainingFromConQty,
  GROUP_LABELS,
  TINT_COLORS,
  getPlanningAnchor,
  WRAPPING_ROW_COLUMN_IDS,
  columnAppliesToCategories,
  conSubColumnAppliesToCategories,
  matchesAnyLogicalColumnId,
  matchesSalesStatusSelection,
  matchesFloorMatTypeSelection,
  matchesUrgencySelection,
  urgencyBands,
  normalizeColumnFilterMenuSize,
  normalizeHeaderHeight,
  normalizeRowHeight,
  type RowHeights,
  skuMatchesPartFilters,
  urgStatus,
} from "./columns";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import {
  inventoryLifeDays,
  sheetBaselineBackorderQty,
  sheetContainerBackorderQty,
  sheetContainerEstimatedSales,
} from "@/lib/planning/forecast-calculations";
import {
  TARGET_TIER_GROUPS,
  isAutoOrderSalesStatus,
  targetTierGroupForRow,
  type TargetTierGroup,
} from "@/lib/planning/auto-order-groups";
import { accumulatesBackorder } from "@/lib/planning/floor-mat-sets";
import {
  buildFloorMatView,
  countFloorMatComponentUses,
  isSharedFloorMatComponent,
  looseSetsOrdered,
  looseSetsOrderedIsSplit,
  setFloorMatComponentUses,
  setFloorMatView,
  type FloorMatView,
} from "@/lib/planning/floor-mat-dashboard";
import { addSheetDays } from "@/lib/planning/date-utils";
import { seasonalFactorForEta, type SeasonalFactors } from "@/lib/planning/seasonal-factors";
import {
  compareSortValues,
  createSalesGroupComparator,
  type SalesGroupSortOrder,
} from "@/lib/planning/sales-group-sort";
import type { GridSort } from "@/lib/planning/grid-sort";
import {
  DEFAULT_SALES_WINDOW_WEIGHTS,
  labelWithSalesWindowWeight,
} from "@/lib/planning/sales-window-weights";
import {
  findOptimalBaseTarget,
  generateOrders,
  getTier,
  type SkuOrderInput,
} from "@/lib/planning/order-optimizer";
import {
  ORDER_MULTIPLE_CHOICES,
  SKU_ORDER_ROUNDING,
  orderUnitsFor,
  planTargetOrders,
  type OrderRounding,
  type TargetOrderCandidate,
  type TargetShortfallReason,
} from "@/lib/planning/target-order-plan";
import {
  MAX_TARGET_DAYS,
  formatSalesThreshold,
  lowestTierIndex,
  salesTargetForAverage,
  tierIndexForAverage,
  type ResolvedSalesTarget,
  type SalesTargetTier,
  type SavedTargetPlan,
  type TargetTierSettings,
} from "@/lib/planning/auto-order-targets";
import { useAutoOrderTargets } from "./use-auto-order-targets";
import type { CellContent, ColumnFilterMenuSize, EditMenuActions, EditMenuAvailability, TextFormatSettings } from "./columns";
import { findSheetDownBoundary } from "./sheet-navigation";
import type { DemandPlanningGridProps, PlanningFormatHistoryChange, PlanningViewStatePatch } from "./demand-planning-grid";
import type { CategoryFilter, ContainerMeta, ContainerRowData, DemandRow } from "@/types/demand-planning";
import { apiPath, withBasePath } from "@/lib/api-path";
import { useI18n } from "@/lib/i18n/i18n-provider";
import { filterRowsKeepingDecisions } from "@/lib/planning/filter-decisions";
import {
  applyColumnFilters, BLANK_TOKEN, columnFilterEquals, distinctColumnValuesExcluding, distinctColumnColorsExcluding,
  migrateLegacyValueFilters, CONDITION_OPERATORS,
  type ColumnFilter, type ConditionFilter, type DistinctColor, type DistinctValue,
} from "@/lib/planning/column-filter";
import { conditionalFormatForCell } from "@/lib/planning/conditional-formatting";
import { containerCellData, readFormatSource } from "./conditional-format-values";
import { containerCbmTotals } from "./container-cbm-totals";
import { FormulaBar, type FormulaBarHandle } from "./formula-bar";
import { collectFormulaCellReferences, displayFormulaAddresses, resolveFormulaAddresses, shiftFormulaRows } from "@/lib/planning/formula-addresses";
import { formulaBaseValue, isFormulaBaseField } from "@/lib/planning/custom-formula-fields";
import { applyMinTotalAvgCurr } from "@/lib/planning/min-sales";
import { salesHoldFill, salesHoldTitle } from "@/lib/planning/sales-hold";
import { cellReference, createFormulaEvaluator, fillDownFormulas, isFormulaId, formulaForCell, materializeDefaultFormulas, type FormulaConfig, type FormulaId, type FormulaValue } from "@/lib/planning/custom-formulas";
import { keepContainerColumnsTogether } from "@/lib/planning/container-column-order";
import { CHANGED_ADS_FILL, changedAdsFill } from "@/lib/planning/display-colors";

const modules = [AllCommunityModule];
const MIN_SCROLLABLE_CENTER_WIDTH = 240;
const DEMAND_PLANNING_MUTATION_HEADER = { "X-Planning-Permission-Context": "demand-planning" };
const planningTheme = themeQuartz.withParams({
  backgroundColor: "#fff",
  borderColor: "#D8D6CE",
  browserColorScheme: "light",
  fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
  fontSize: 11,
  foregroundColor: "#000000",
  headerBackgroundColor: "#2A2825",
  headerFontSize: 10,
  headerTextColor: "rgba(255,255,255,.82)",
  oddRowBackgroundColor: "#FAFAF7",
  rowBorder: { color: "#D8D6CE" },
  columnBorder: { color: "#D8D6CE" },
  selectedRowBackgroundColor: "#DCEAFF",
  spacing: 4,
});

// 2px dark grey on the left edge of every container block. Kept as a named
// constant so it is visibly not the same thing as CON_QTY_RAIL below.
const CONTAINER_BLOCK_RAIL = "2px solid #5A5750";

// AG Grid can ignore a change of scroll source until the current gesture ends.
// Replay only a missed movement, letting AG update headers and virtual columns
// itself. Writing to the scrollbar during a drag can interrupt the native thumb.
function watchHorizontalScroll(host: HTMLElement, api: GridApi<DemandRow>) {
  const body = host.querySelector<HTMLElement>(".ag-center-cols-viewport");
  const bar = host.querySelector<HTMLElement>(".ag-body-horizontal-scroll-viewport");
  const header = host.querySelector<HTMLElement>(".ag-header-viewport");
  if (!body || !bar || !header) return;

  let retry: number | undefined;
  const check = (event: Event) => {
    if (!event.isTrusted) return;
    window.clearTimeout(retry);
    if (Math.abs(body.scrollLeft - bar.scrollLeft) < 1) return;
    // Wait past AG Grid's 150 ms source lock. An ignored scroll does not
    // itself trigger bodyScrollEnd, so listen to the native viewports.
    retry = window.setTimeout(() => {
      if (Math.abs(body.scrollLeft - bar.scrollLeft) < 1) return;
      const source = body.scrollLeft === header.scrollLeft ? bar : body;
      source.dispatchEvent(new Event("scroll"));
    }, 170);
  };
  bar.addEventListener("scroll", check);
  body.addEventListener("scroll", check);
  api.addEventListener("gridPreDestroyed", () => {
    window.clearTimeout(retry);
    bar.removeEventListener("scroll", check);
    body.removeEventListener("scroll", check);
  });
}

// Con. Qty is the one container column a planner types into, and it sits in a
// block of eleven columns that all share the t-cn tint and the theme's 1px
// column border — so nothing marked out the cell you are meant to edit. It
// gets a thin blue rail on both sides, a tint a step darker than the rest of
// the block, and a bold value.
//
// Blue and 1px, deliberately unlike CONTAINER_BLOCK_RAIL: a 2px dark grey rail
// here read as another block boundary, which is the opposite of what it is for.
// The colour belongs to the same family as the editable-qty text (#1A4FC0) and
// the native grid's dashed editable affordance (#90B8E0), so it says "you can
// type in this column" rather than "a section starts here".
//
// Handled here rather than in CON_SUBCOLS because that list is shared with the
// native grid, which is deliberately unchanged.
const EMPTY_COLUMN_FILTERS: Map<string, ColumnFilter> = new Map();

const CON_QTY_COLUMN_ID = "inb_qty";
const CON_QTY_TINT = "#CFE8F7";
const CON_QTY_RAIL = "1px solid #5B8FC9";
// Loose Sets Ordered when some of the sets gained in that container are split
// between warehouses and need consolidating before they can ship.
const LOOSE_SPLIT_FILL = "#FED7AA";
// Front / Rear / 3rd Row SKU that more than one floor mat set uses.
const SHARED_COMPONENT_FILL = "#FEF9C3";
const SELECTED_CELL_FILL = "#DBEAFE";

type QtyOverride = {
  inbound_qty: number | null;
  avail_qty: number | null;
  cbm: number | null;
  cbm_unit?: number | null;
  item_id?: number;
  allocated_remaining_qty?: number | null;
  /** The cell shows a typed 0. Unset: as loaded. See conQtyCellText. */
  zero_mark?: boolean;
  /** Cleared by an automatic order calculation: Save removes the stored item. */
  clear_on_save?: boolean;
};

type ChainDerived = {
  open_orders: number | null;
  avail_qty: number | null;
  est_sales: number | null;
  backorder: number | null;
  carryover: number | null;
  inv_life: number | null;
  est_sod: string | null;
  plan_sod: string | null;
};

type ContainerColumnTotals = Partial<Record<"ccbm" | "inb_qty" | "remaining" | "mistake" | "oo" | "avail" | "carry", number>>;

type ContainerTotalColumn = {
  id: string;
  columnId: string;
  width: number;
  total?: number;
};

/** A hidden run's restore arrow, anchored to a real neighboring column's
 *  header rather than a column of its own — see `HideGapRestoreMarker`. */
type HideGapRestoreInfo = { hiddenLabels: string[]; onRestore: () => void };

/** A column's single active sort: either the usual value-based A-Z/Z-A, or a
 *  Sheets-style "Sort by color" — a one-off partition (rows whose cell in
 *  this column matches `color` first, everything else after, each half
 *  keeping its prior relative order) rather than a persistent value order. */
/** The ways to read the two sales types apart, in menu order: both blocks in
 *  the same direction first, then the mirrored ones. Each label reads as the
 *  resulting layout: the block named first sits on top. */
const SALES_GROUP_SORT_CHOICES: { order: SalesGroupSortOrder; ko: string; en: string }[] = [
  { order: { first: "Original", originalDir: "asc", customDir: "asc" }, ko: "Original ↑ · Custom ↑", en: "Original ↑ · Custom ↑" },
  { order: { first: "Original", originalDir: "desc", customDir: "desc" }, ko: "Original ↓ · Custom ↓", en: "Original ↓ · Custom ↓" },
  { order: { first: "Custom", originalDir: "asc", customDir: "asc" }, ko: "Custom ↑ · Original ↑", en: "Custom ↑ · Original ↑" },
  { order: { first: "Custom", originalDir: "desc", customDir: "desc" }, ko: "Custom ↓ · Original ↓", en: "Custom ↓ · Original ↓" },
  { order: { first: "Original", originalDir: "asc", customDir: "desc" }, ko: "Original ↑ · Custom ↓", en: "Original ↑ · Custom ↓" },
  { order: { first: "Original", originalDir: "desc", customDir: "asc" }, ko: "Original ↓ · Custom ↑", en: "Original ↓ · Custom ↑" },
  { order: { first: "Custom", originalDir: "desc", customDir: "asc" }, ko: "Custom ↑ · Original ↓", en: "Custom ↑ · Original ↓" },
  { order: { first: "Custom", originalDir: "asc", customDir: "desc" }, ko: "Custom ↓ · Original ↑", en: "Custom ↓ · Original ↑" },
];

function sameSalesGroupOrder(a: SalesGroupSortOrder | null, b: SalesGroupSortOrder): boolean {
  return a !== null && a.first === b.first && a.originalDir === b.originalDir && a.customDir === b.customDir;
}

type SelectedAgCell = { rowId: string; columnId: string; label: string };
type DragCellAnchor = { rowIndex: number; columnId: string };
type EditableCellTarget =
  | { kind: "tavg"; row: DemandRow; columnId: string }
  | { kind: "note"; row: DemandRow; slot: 1 | 2 | 3 }
  | { kind: "qty"; row: DemandRow; container: ContainerMeta; raw: ContainerRowData };
type SheetHistoryChange = {
  rowId: string;
  columnId: string;
  before: string;
  after: string;
};
type SheetViewHistoryChange =
  | { kind: "filter"; key: string; before: ColumnFilter | null; after: ColumnFilter | null }
  | { kind: "columnVisibility"; baseColumnIds: string[]; physicalColumnIds: string[] }
  /** Everything the dashboard owns: column order, widths, heights, sort, the
   *  toolbar filters. One kind rather than one per setting — the alternative
   *  was a callback prop per kind, which is why this list stayed at two for
   *  so long. Carries only the keys that changed, in both directions. */
  | { kind: "viewState"; before: PlanningViewStatePatch; after: PlanningViewStatePatch };
type SheetHistoryEntry = {
  valueChanges: SheetHistoryChange[];
  formatChanges: PlanningFormatHistoryChange[];
  viewChanges: SheetViewHistoryChange[];
};
type SheetClipboardFormat = { background: string | null; textColor: string | null };
type SheetClipboardFormula = { formula: string; sourceSku: string };
type SheetClipboardPayload = {
  text: string;
  formats: Array<Array<SheetClipboardFormat | null>>;
  formulas: Array<Array<SheetClipboardFormula | null>>;
};
type SelectionModifiers = { toggle: boolean; range: boolean; replace?: boolean };
type CapacityMode = "fit" | "unlimited";
type TargetOrder = { row: DemandRow; qty: number; cbmUnit: number };
/** A SKU the calculation leaves below its target, and why. */
type TargetShortfall = {
  sku: string;
  reason: TargetShortfallReason | "no_cbm";
  avgDaily: number;
  /** NaN for a SKU in the back-orders-only range. */
  targetDays: number;
  /** Inventory life after the planned quantity; null when it cannot be worked out. */
  plannedDays: number | null;
  qty: number;
};
/** One calculated SKU: its inventory life at the container before and after the order. */
type TargetSkuResult = {
  sku: string;
  avgDaily: number;
  /** NaN for a SKU in the back-orders-only range. */
  targetDays: number;
  /** Inv. Life at this container without a quantity of its own; null when the SKU has no daily rate. */
  daysBefore: number | null;
  /** Inv. Life at this container with the calculated quantity, as the grid will show it. */
  daysAfter: number | null;
  qty: number;
};
/** Which SKUs a target calculation plans, and how it rounds them. */
type TargetOrderOptions = {
  rounding?: OrderRounding;
  /** Plan these SKUs alone; every other SKU's quantity in the container stays. */
  onlySkus?: ReadonlySet<string> | null;
};
type TargetOrderPreview = {
  orders: TargetOrder[];
  /** Every SKU the calculation planned, in display order. */
  results: TargetSkuResult[];
  /** Candidate SKUs that already hold a quantity in this container but get none from this calculation. */
  clears: DemandRow[];
  /** Candidate SKUs whose existing quantity in this container is replaced (re-planned or cleared). */
  replacedSkuCount: number;
  skuCount: number;
  totalQty: number;
  /** Container total after applying: the new orders plus fixedCbm. */
  totalCbm: number;
  capacityCbm: number;
  /** CBM already in the container on SKUs this calculation does not plan; it stays and counts first. */
  fixedCbm: number;
  excessCbm: number;
  /** What the target days call for before any CBM cap (equals the totals in "unlimited" mode); CBM includes fixedCbm. */
  requiredSkuCount: number;
  requiredQty: number;
  requiredCbm: number;
  /** Share of the target days the Fit result covers (1 = full target). */
  targetScale: number;
  /** Replacing Soon SKUs among the candidates: fixed at their own target days. */
  replacingSoon: { skuCount: number; orderedSkuCount: number; qty: number; cbm: number; commonTargetDays: number | null };
  /** SKUs in a genuine-back-orders-only sales range. */
  backordersOnly: { skuCount: number; orderedSkuCount: number; qty: number };
  /** SKUs left below their target, with the reason. */
  shortfalls: TargetShortfall[];
};

function emptyTargetOrderPreview(capacityCbm = 0): TargetOrderPreview {
  return {
    orders: [], results: [], clears: [], replacedSkuCount: 0, skuCount: 0, totalQty: 0, totalCbm: 0, capacityCbm, fixedCbm: 0,
    excessCbm: 0, requiredSkuCount: 0, requiredQty: 0, requiredCbm: 0, targetScale: 1,
    replacingSoon: { skuCount: 0, orderedSkuCount: 0, qty: 0, cbm: 0, commonTargetDays: null },
    backordersOnly: { skuCount: 0, orderedSkuCount: 0, qty: 0 },
    shortfalls: [],
  };
}

type ArrowKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

function isArrowKey(key: string): key is ArrowKey {
  return key === "ArrowUp" || key === "ArrowDown" || key === "ArrowLeft" || key === "ArrowRight";
}

// The editor and the sheet follow the same displayed order, including read-only cells.
function adjacentGridCell(
  api: GridApi<DemandRow>,
  rowIndex: number,
  columnId: string,
  direction: ArrowKey,
) {
  if (direction === "ArrowUp" || direction === "ArrowDown") {
    const next = rowIndex + (direction === "ArrowUp" ? -1 : 1);
    return next >= 0 && next < api.getDisplayedRowCount() ? { rowIndex: next, columnId } : null;
  }
  const columns = api.getAllDisplayedColumns();
  const index = columns.findIndex(column => column.getColId() === columnId);
  const next = columns[index + (direction === "ArrowLeft" ? -1 : 1)];
  return index >= 0 && next ? { rowIndex, columnId: next.getColId() } : null;
}

type QtyEditorRegistration = {
  kind: "qty" | "tavg" | "note";
  open: (replacementValue?: string) => void;
  close: () => void;
};
const qtyEditorRegistry = new Map<string, QtyEditorRegistration>();
let activeQtyEditorKey: string | null = null;
const MAX_SHEET_HISTORY = 100;

function qtyEditorKey(rowId: string, columnId: string) {
  return `${rowId}\u0000${columnId}`;
}

function workNoteSlotForColumnId(columnId: string): 1 | 2 | 3 | null {
  if (columnId === "workflow_note") return 1;
  if (columnId === "workflow_note_2") return 2;
  if (columnId === "workflow_note_3") return 3;
  return null;
}

// The groups, and which rows are ordered automatically at all, live in
// src/lib/planning/auto-order-groups.ts; the target days by sales range in
// src/lib/planning/auto-order-targets.ts.

function targetTierGroupLabel(group: TargetTierGroup, pick: (ko: string, en: string) => string): string {
  switch (group) {
    case "sc_original": return pick("시트커버 · Original", "Seat Cover · Original");
    case "sc_custom": return pick("시트커버 · Custom", "Seat Cover · Custom");
    case "cc_03": return pick("카커버 · 03", "Car Cover · 03");
    case "cc_15": return pick("카커버 · 15", "Car Cover · 15");
    case "fm_set": return pick("플로어매트 · 1+2 Set", "Floor Mat · 1+2 Set");
    case "fm_third": return pick("플로어매트 · 3rd Row", "Floor Mat · 3rd Row");
    default: return pick("기타", "Other");
  }
}

function readableTextColor(backgroundColor: string) {
  const match = backgroundColor.match(/^#([0-9a-fA-F]{6})$/);
  if (!match) return "#fff";
  const hex = match[1];
  const red = Number.parseInt(hex.slice(0, 2), 16);
  const green = Number.parseInt(hex.slice(2, 4), 16);
  const blue = Number.parseInt(hex.slice(4, 6), 16);
  const luminance = (red * 299 + green * 587 + blue * 114) / 1000;
  return luminance > 150 ? "#1A1917" : "#fff";
}

function headerStyleForColor(backgroundColor: string | undefined, textFormat?: TextFormatSettings) {
  if (!backgroundColor && !textFormat) return undefined;
  return {
    ...(backgroundColor ? { backgroundColor, color: readableTextColor(backgroundColor) } : {}),
    ...(textFormat?.fontSize ? { fontSize: textFormat.fontSize } : {}),
    ...(textFormat?.bold !== undefined ? { fontWeight: textFormat.bold ? 700 : 400 } : {}),
    ...(textFormat?.color ? { color: textFormat.color } : {}),
  };
}

/** Every header's right-click menu identifies its column by one of these keys:
 *  a base column's own id, or `<containerName>::<subColumnId>` for a
 *  container sub-column — matching the `colId` AG Grid already uses for that
 *  cell, so it composes with `qtyOverrides`/`cellColorKey` without a second
 *  id scheme. */
type ColumnMenuKey =
  | { kind: "base"; id: string }
  | { kind: "con"; container: string; sub: string };

function parseColumnMenuKey(key: string): ColumnMenuKey {
  const sep = key.indexOf("::");
  return sep === -1
    ? { kind: "base", id: key }
    : { kind: "con", container: key.slice(0, sep), sub: key.slice(sep + 2) };
}

/** The key `columnVis` (owned by the parent dashboard) already uses to hide a
 *  column: a base column's own id, or `con:<subColumnId>` for a container
 *  sub-column. Hiding a sub-column this way hides it on every container at
 *  once — the existing convention, reused rather than replaced, since Sort
 *  and Filter are the only menu items that need a specific container. */
function hideKeyForColumnMenuKey(key: string): string {
  const parsed = parseColumnMenuKey(key);
  return parsed.kind === "base" ? parsed.id : `con:${parsed.sub}`;
}

/** Raw, comparable value for a base column: `sortVal` when the column
 *  defines one, otherwise its own display value. Every base column without a
 *  `sortVal` prints a plain string or number already (never markup) — see
 *  `columns.ts`, where the two never disagree. */
function baseColumnValue(colId: string, row: DemandRow): unknown {
  const column = ALL_COLS.find((c) => c.id === colId);
  if (!column) return null;
  if (column.sortVal) return column.sortVal(row) ?? null;
  const value = column.val(row, 0, urgStatus(row));
  return typeof value === "object" && value !== null ? null : value;
}

const MENU_ITEM_STYLE: CSSProperties = {
  display: "block", width: "100%", padding: "7px 14px", textAlign: "left",
  fontSize: 12, fontWeight: 600, color: "#1A1917", background: "transparent",
  border: "none", cursor: "pointer",
};

function GridConditionFields({
  condition, onChange,
}: { condition: ConditionFilter | null; onChange: (next: ConditionFilter | null) => void }) {
  const { pick } = useI18n();
  const meta = condition ? CONDITION_OPERATORS.find((o) => o.operator === condition.operator) : undefined;
  const selectStyle: CSSProperties = {
    width: "100%", height: 28, boxSizing: "border-box", padding: "0 6px", fontSize: 12,
    border: "1px solid #E2E8F0", borderRadius: 4, outline: "none",
    marginBottom: meta && meta.inputs > 0 ? 4 : 0,
  };
  const inputStyle: CSSProperties = {
    flex: 1, height: 26, boxSizing: "border-box", padding: "0 6px", fontSize: 12,
    border: "1px solid #E2E8F0", borderRadius: 4, outline: "none",
  };
  return (
    <div style={{ marginBottom: 6 }}>
      <select
        value={condition?.operator ?? "none"}
        onChange={(e) => {
          const next = e.target.value;
          if (next === "none") { onChange(null); return; }
          onChange({ operator: next as ConditionFilter["operator"], value: "", value2: "" });
        }}
        style={selectStyle}
      >
        <option value="none">{pick("없음", "None")}</option>
        {CONDITION_OPERATORS.filter((o) => o.group === 1).map((o) => (
          <option key={o.operator} value={o.operator}>{pick(o.label[0], o.label[1])}</option>
        ))}
        <optgroup label={pick("텍스트", "Text")}>
          {CONDITION_OPERATORS.filter((o) => o.group === 2).map((o) => (
            <option key={o.operator} value={o.operator}>{pick(o.label[0], o.label[1])}</option>
          ))}
        </optgroup>
        <optgroup label={pick("숫자", "Number")}>
          {CONDITION_OPERATORS.filter((o) => o.group === 3).map((o) => (
            <option key={o.operator} value={o.operator}>{pick(o.label[0], o.label[1])}</option>
          ))}
        </optgroup>
      </select>
      {meta && meta.inputs > 0 && (
        meta.inputs === 2 ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <input
              type={meta.inputType}
              value={condition?.value ?? ""}
              onChange={(e) => onChange({ ...(condition as ConditionFilter), value: e.target.value })}
              placeholder={pick("값 또는 수식", "Value or formula")}
              style={{ ...inputStyle, flex: "none", width: "100%" }}
            />
            <span style={{ fontSize: 11, color: "#64748B", fontWeight: 600 }}>{pick("그리고", "and")}</span>
            <input
              type={meta.inputType}
              value={condition?.value2 ?? ""}
              onChange={(e) => onChange({ ...(condition as ConditionFilter), value2: e.target.value })}
              placeholder={pick("값 또는 수식", "Value or formula")}
              style={{ ...inputStyle, flex: "none", width: "100%" }}
            />
          </div>
        ) : (
          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <input
              type={meta.inputType}
              value={condition?.value ?? ""}
              onChange={(e) => onChange({ ...(condition as ConditionFilter), value: e.target.value })}
              placeholder={pick("값", "Value")}
              style={inputStyle}
            />
          </div>
        )
      )}
    </div>
  );
}

function MenuItem({
  children, onClick, disabled, danger, trailing,
}: { children: ReactNode; onClick?: () => void; disabled?: boolean; danger?: boolean; trailing?: ReactNode }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      style={{
        ...MENU_ITEM_STYLE,
        display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8,
        color: disabled ? "#B8B5AE" : danger ? "#C42020" : "#1A1917",
        cursor: disabled ? "default" : "pointer",
      }}
      onMouseEnter={(e) => { if (!disabled) (e.currentTarget as HTMLButtonElement).style.background = "#F8FAFC"; }}
      onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = "transparent"; }}
    >
      <span>{children}</span>
      {trailing && <span style={{ color: "#94A3B8", flexShrink: 0 }}>{trailing}</span>}
    </button>
  );
}

/** The right-click column menu: Sort A→Z, Sort Z→A, Filter, Hide column.
 *  A plain positioned popup, like the single-column "Con. Qty" menu this
 *  generalizes, rather than a Radix menu — the rest of this file's floating
 *  UI (dialogs aside) already uses this pattern, and a Radix dropdown's own
 *  focus/portal handling would be one more thing to reconcile with AG Grid's
 *  own DOM. Filter has no hover flyout for the same reason: clicking it
 *  swaps the panel to a checkbox list with a back arrow instead. */
function GridGroupMenu({
  x, y, label, kind, canHide, onHide, onClose,
}: {
  x: number;
  y: number;
  label: string;
  kind: "columns" | "container";
  canHide: boolean;
  onHide: () => void;
  onClose: () => void;
}) {
  const { pick } = useI18n();
  return (
    <>
      <div
        style={{ position: "fixed", inset: 0, zIndex: 999 }}
        onClick={onClose}
        onContextMenu={(event) => { event.preventDefault(); onClose(); }}
      />
      <div
        style={{
          position: "fixed", top: y, left: x, zIndex: 1000, background: "#fff",
          border: "1px solid #E2E8F0", borderRadius: 6, boxShadow: "0 4px 16px rgba(15,23,42,.16)",
          minWidth: 200, overflow: "hidden",
        }}
      >
        <div style={{ padding: "6px 10px 4px", fontSize: 11, fontWeight: 700, color: "#94A3B8", textTransform: "uppercase", letterSpacing: "0.06em", borderBottom: "1px solid #F1F5F9" }}>
          {label}
        </div>
        <MenuItem disabled={!canHide} onClick={() => { onHide(); onClose(); }}>
          {kind === "container"
            ? pick("컨테이너 숨기기", "Hide container")
            : pick("그룹 열 숨기기", "Hide group columns")}
        </MenuItem>
      </div>
    </>
  );
}

function FilterSectionFooter({
  onCancel,
  onApply,
  onResetSize,
}: {
  onCancel: () => void;
  onApply: () => void;
  onResetSize?: () => void;
}) {
  const { pick } = useI18n();
  return (
    <div style={{ display: "flex", flexShrink: 0, justifyContent: "flex-end", gap: 6, paddingTop: 6, borderTop: "1px solid #F1F5F9", marginTop: "auto" }}>
      {onResetSize && (
        <button
          type="button"
          onClick={onResetSize}
          style={{ ...MENU_ITEM_STYLE, marginRight: "auto", width: "auto", padding: "5px 10px", fontSize: 12, color: "#64748B" }}
        >
          {pick("크기 초기화", "Reset size")}
        </button>
      )}
      <button type="button" onClick={onCancel} style={{ ...MENU_ITEM_STYLE, width: "auto", padding: "5px 10px", fontSize: 12 }}>{pick("취소", "Cancel")}</button>
      <button
        type="button"
        onClick={onApply}
        style={{ ...MENU_ITEM_STYLE, width: "auto", padding: "5px 10px", fontSize: 12, fontWeight: 700, color: "#1A4FC0" }}
      >
        {pick("적용", "Apply")}
      </button>
    </div>
  );
}

const GOOGLE_PALETTE_COLOR_NAMES = (() => {
  const names = new Map<string, readonly [string, string]>();
  const grayColors = ["#000000", "#434343", "#666666", "#999999", "#B7B7B7", "#CCCCCC", "#D9D9D9", "#EFEFEF", "#F3F3F3", "#FFFFFF"];
  const grayNames: Array<readonly [string, string]> = [
    ["검정", "black"], ["어두운 회색 4", "dark gray 4"], ["어두운 회색 3", "dark gray 3"],
    ["어두운 회색 2", "dark gray 2"], ["어두운 회색 1", "dark gray 1"], ["회색", "gray"],
    ["밝은 회색 1", "light gray 1"], ["밝은 회색 2", "light gray 2"], ["밝은 회색 3", "light gray 3"], ["흰색", "white"],
  ];
  grayColors.forEach((color, index) => names.set(color, grayNames[index]));

  const families: Array<readonly [string, string]> = [
    ["적갈색", "red berry"], ["빨강", "red"], ["주황", "orange"], ["노랑", "yellow"], ["초록", "green"],
    ["청록", "cyan"], ["연한 파랑", "cornflower blue"], ["파랑", "blue"], ["보라", "purple"], ["마젠타", "magenta"],
  ];
  const baseColors = ["#980000", "#FF0000", "#FF9900", "#FFFF00", "#00FF00", "#00FFFF", "#4A86E8", "#0000FF", "#9900FF", "#FF00FF"];
  baseColors.forEach((color, index) => names.set(color, families[index]));
  const shadeRows: Array<readonly ["light" | "dark", number, readonly string[]]> = [
    ["light", 3, ["#E6B8AF", "#F4CCCC", "#FCE5CD", "#FFF2CC", "#D9EAD3", "#D0E0E3", "#C9DAF8", "#CFE2F3", "#D9D2E9", "#EAD1DC"]],
    ["light", 2, ["#DD7E6B", "#EA9999", "#F9CB9C", "#FFE599", "#B6D7A8", "#A2C4C9", "#A4C2F4", "#9FC5E8", "#B4A7D6", "#D5A6BD"]],
    ["light", 1, ["#CC4125", "#E06666", "#F6B26B", "#FFD966", "#93C47D", "#76A5AF", "#6D9EEB", "#6FA8DC", "#8E7CC3", "#C27BA0"]],
    ["dark", 1, ["#A61C00", "#CC0000", "#E69138", "#F1C232", "#6AA84F", "#45818E", "#3C78D8", "#3D85C6", "#674EA7", "#A64D79"]],
    ["dark", 2, ["#85200C", "#990000", "#B45F06", "#BF9000", "#38761D", "#134F5C", "#1155CC", "#0B5394", "#351C75", "#741B47"]],
    ["dark", 3, ["#5B0F00", "#660000", "#783F04", "#7F6000", "#274E13", "#0C343D", "#1C4587", "#073763", "#20124D", "#4C1130"]],
  ];
  for (const [shade, level, colors] of shadeRows) {
    colors.forEach((color, index) => {
      const [koFamily, enFamily] = families[index];
      names.set(color, [
        `${shade === "light" ? "밝은" : "어두운"} ${koFamily} ${level}`,
        `${shade} ${enFamily} ${level}`,
      ]);
    });
  }
  return names;
})();

function colorDisplayName(color: string, pick: (ko: string, en: string) => string) {
  const normalized = color.trim().toUpperCase();
  if (normalized === CHANGED_ADS_FILL) return pick("변경된 ADS", "Changed ADS");
  const paletteName = GOOGLE_PALETTE_COLOR_NAMES.get(normalized);
  if (paletteName) return pick(...paletteName);

  const hex = normalized.match(/^#([0-9A-F]{6})$/)?.[1];
  if (!hex) return pick("사용자 지정 색상", "custom color");
  const [r, g, b] = [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  const saturation = max === min ? 0 : (max - min) / (1 - Math.abs(2 * lightness - 1));
  if (saturation < 0.12) {
    if (lightness < 0.15) return pick("검정", "black");
    if (lightness < 0.4) return pick("어두운 회색", "dark gray");
    if (lightness > 0.9) return pick("흰색", "white");
    if (lightness > 0.7) return pick("밝은 회색", "light gray");
    return pick("회색", "gray");
  }
  const delta = max - min;
  const hue = (((max === r ? (g - b) / delta : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4) * 60) + 360) % 360;
  const family = hue < 15 || hue >= 345 ? ["빨강", "red"]
    : hue < 45 ? ["주황", "orange"]
      : hue < 70 ? ["노랑", "yellow"]
        : hue < 165 ? ["초록", "green"]
          : hue < 195 ? ["청록", "cyan"]
            : hue < 255 ? ["파랑", "blue"]
              : hue < 290 ? ["보라", "purple"]
                : ["마젠타", "magenta"];
  if (lightness > 0.72) return pick(`밝은 ${family[0]}`, `light ${family[1]}`);
  if (lightness < 0.35) return pick(`어두운 ${family[0]}`, `dark ${family[1]}`);
  return pick(family[0], family[1]);
}

/** Third-level palette shared by the Fill Color and Text Color menus. */
function GridColorList({
  colors, selected, onPick, openLeft,
}: {
  colors: DistinctColor[];
  selected: string | null;
  onPick: (color: string) => void;
  openLeft: boolean;
}) {
  const { pick } = useI18n();
  return (
    <div
      role="menu"
      style={{
        position: "absolute", left: openLeft ? undefined : "100%", right: openLeft ? "100%" : undefined, top: -6, zIndex: 1001,
        width: 220, padding: 6, background: "#fff", border: "1px solid #E2E8F0",
        borderRadius: 6, boxShadow: "0 4px 16px rgba(15,23,42,.16)",
      }}
    >
      <div style={{ maxHeight: 220, overflow: "auto" }}>
        {colors.map(({ color, count }) => (
          <button
            key={color}
            type="button"
            onClick={() => onPick(color)}
            style={{
              display: "flex", alignItems: "center", gap: 8, width: "100%", padding: "5px 8px",
              border: "none", background: selected === color ? "#EFF6FF" : "transparent",
              cursor: "pointer", fontSize: 12, textAlign: "left",
            }}
            onMouseEnter={(e) => { if (selected !== color) (e.currentTarget as HTMLButtonElement).style.background = "#F8FAFC"; }}
            onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = selected === color ? "#EFF6FF" : "transparent"; }}
          >
            <span style={{ width: 14, height: 14, borderRadius: 3, border: "1px solid rgba(0,0,0,.15)", background: color, flexShrink: 0 }} />
            <span style={{ flex: 1, color: "#1A1917" }}>{colorDisplayName(color, pick)}</span>
            <span style={{ color: "#94A3B8", fontVariantNumeric: "tabular-nums" }}>{count}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Google Sheets-style second-level color menu. Filter includes None; Sort
 *  does not. Fill/Text entries are disabled when that color type is absent. */
function GridColorTypeMenu({
  mode, fillColors, textColors, selectedType, selectedColor, onNone, onPick, openLeft,
}: {
  mode: "sort" | "filter";
  fillColors: DistinctColor[];
  textColors: DistinctColor[];
  selectedType: "fill" | "text" | null;
  selectedColor: string | null;
  onNone?: () => void;
  onPick: (type: "fill" | "text", color: string) => void;
  openLeft: boolean;
}) {
  const { pick } = useI18n();
  const [colorTypeMenu, setColorTypeMenu] = useState<"fill" | "text" | null>(null);

  const colorTypeRow = (type: "fill" | "text", label: string, colors: DistinctColor[]) => {
    const enabled = colors.length > 0;
    return (
      <div
        style={{ position: "relative" }}
        onMouseEnter={() => setColorTypeMenu(enabled ? type : null)}
        onMouseLeave={() => setColorTypeMenu(null)}
        onFocusCapture={() => setColorTypeMenu(enabled ? type : null)}
      >
        <MenuItem disabled={!enabled} onClick={() => enabled && setColorTypeMenu(type)} trailing="▶">
          {label}
        </MenuItem>
        {colorTypeMenu === type && enabled && (
          <GridColorList
            colors={colors}
            selected={selectedType === type ? selectedColor : null}
            onPick={(color) => onPick(type, color)}
            openLeft={openLeft}
          />
        )}
      </div>
    );
  };

  return (
    <div
      role="menu"
      style={{
        position: "absolute", left: openLeft ? undefined : "100%", right: openLeft ? "100%" : undefined, top: -6, zIndex: 1001,
        width: 196, padding: 6, background: "#fff", border: "1px solid #E2E8F0",
        borderRadius: 6, boxShadow: "0 4px 16px rgba(15,23,42,.16)",
      }}
    >
      {mode === "filter" && (
        <>
          <MenuItem onClick={onNone ?? (() => {})}>
            {selectedType === null ? "✓ " : ""}{pick("없음", "None")}
          </MenuItem>
          <div style={{ borderTop: "1px solid #F1F5F9", margin: "4px 0" }} />
        </>
      )}
      {colorTypeRow("fill", pick("채우기 색상", "Fill Color"), fillColors)}
      {colorTypeRow("text", pick("텍스트 색상", "Text Color"), textColors)}
    </div>
  );
}

/** Right-click Cut/Copy/Paste for a Con. Qty cell (or the current multi-cell
 *  selection) — the same spreadsheet-style shortcuts already on Ctrl+X/C/V,
 *  just exposed as a visible menu. Cut is disabled when nothing in the
 *  selection is actually clearable (see performCut). */
function ClipboardContextMenu({
  x, y, canCut, canPaste, onCut, onCopy, onPaste, onClose,
}: {
  x: number;
  y: number;
  canCut: boolean;
  canPaste: boolean;
  onCut: () => void;
  onCopy: () => void;
  onPaste: () => void;
  onClose: () => void;
}) {
  const { pick } = useI18n();
  return (
    <>
      <div
        style={{ position: "fixed", inset: 0, zIndex: 999 }}
        onClick={onClose}
        onContextMenu={(event) => { event.preventDefault(); onClose(); }}
      />
      <div
        style={{
          position: "fixed", top: y, left: x, zIndex: 1000, background: "#fff",
          border: "1px solid #E2E8F0", borderRadius: 6, boxShadow: "0 4px 16px rgba(15,23,42,.16)",
          minWidth: 180, overflow: "hidden", padding: "4px 0",
        }}
      >
        <MenuItem disabled={!canCut} onClick={() => { onCut(); onClose(); }}>
          <span style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", gap: 16 }}>
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}><Scissors size={14} aria-hidden="true" />{pick("잘라내기", "Cut")}</span>
            <span style={{ fontSize: 11, color: "#94A3B8" }}>Ctrl+X</span>
          </span>
        </MenuItem>
        <MenuItem onClick={() => { onCopy(); onClose(); }}>
          <span style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", gap: 16 }}>
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}><Copy size={14} aria-hidden="true" />{pick("복사", "Copy")}</span>
            <span style={{ fontSize: 11, color: "#94A3B8" }}>Ctrl+C</span>
          </span>
        </MenuItem>
        <MenuItem disabled={!canPaste} onClick={() => { onPaste(); onClose(); }}>
          <span style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", gap: 16 }}>
            <span style={{ display: "flex", alignItems: "center", gap: 8 }}><ClipboardPaste size={14} aria-hidden="true" />{pick("붙여넣기", "Paste")}</span>
            <span style={{ fontSize: 11, color: "#94A3B8" }}>Ctrl+V</span>
          </span>
        </MenuItem>
      </div>
    </>
  );
}

/** The right-click column menu: Hide column first for quick access, followed
 *  by sorting and filtering actions. */
function GridColumnMenu({
  x, y, label, sortDir, onSortAsc, onSortDesc, activeColorSort, onSortByColor,
  pinned, onTogglePin,
  activeSalesGroupSort, onSortBySalesGroup,
  canHide, onHide, committed, getValues, getFillColors, getTextColors, onOpenColumnData, onApplyFilter, onClose,
  size, onSizeChange,
}: {
  x: number;
  y: number;
  label: string;
  sortDir: "asc" | "desc" | null;
  pinned: boolean;
  onTogglePin?: () => void;
  onSortAsc: () => void;
  onSortDesc: () => void;
  activeColorSort: { type: "fill" | "text"; color: string } | null;
  onSortByColor: (type: "fill" | "text", color: string) => void;
  activeSalesGroupSort: SalesGroupSortOrder | null;
  onSortBySalesGroup: (order: SalesGroupSortOrder) => void;
  canHide: boolean;
  onHide: () => void;
  committed: ColumnFilter | null;
  getValues: () => DistinctValue[];
  getFillColors: () => DistinctColor[];
  getTextColors: () => DistinctColor[];
  /** Fires when a data-dependent section/view opens (values, filter-by-color,
   *  sort-by-color), so the caller can populate the value/color lists for
   *  this specific column before either is called. */
  onOpenColumnData: () => void;
  onApplyFilter: (next: ColumnFilter | null) => void;
  onClose: () => void;
  size: ColumnFilterMenuSize;
  onSizeChange?: (next: ColumnFilterMenuSize) => void;
}) {
  const { pick } = useI18n();
  const [colorMenu, setColorMenu] = useState<"sortColor" | "filterColor" | null>(null);
  const [salesGroupMenuOpen, setSalesGroupMenuOpen] = useState(false);
  // "Filter by values" starts expanded by default — only a committed
  // condition filter overrides that to expand "Filter by condition" instead.
  const [filterSection, setFilterSection] = useState<"condition" | "values" | null>(
    committed?.mode === "condition" ? "condition" : "values",
  );
  const [condition, setCondition] = useState<ConditionFilter | null>(
    committed?.mode === "condition" ? committed.condition : null,
  );
  const values = useMemo(() => (filterSection === "values" ? getValues() : []), [filterSection, getValues]);
  const fillColors = useMemo(() => (colorMenu !== null ? getFillColors() : []), [colorMenu, getFillColors]);
  const textColors = useMemo(() => (colorMenu !== null ? getTextColors() : []), [colorMenu, getTextColors]);
  // `staged` is what stays CHECKED, i.e. visible. The committed filter stores
  // the complement (what is hidden), so seeding inverts it against the list.
  const [staged, setStaged] = useState<Set<string>>(() => new Set<string>());
  const [search, setSearch] = useState("");
  const [menuSize, setMenuSize] = useState(() => normalizeColumnFilterMenuSize(size));
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  /** Which way the checkbox list itself reads. Separate from the column's own
   *  A→Z / Z→A above, which reorders grid rows — this only reorders the list
   *  you are picking from, so a value near the end of a long column is one
   *  click away instead of a scroll away. `values` already arrives ascending
   *  from `distinctColumnValues`, so descending is that order reversed. */
  const [valueSort, setValueSort] = useState<"asc" | "desc">("asc");
  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    const matched = values.filter((v) => v.label.toLowerCase().includes(term));
    if (valueSort === "asc") return matched;
    // Z→A reverses the values, and the blank entry stays on top either way.
    const blanks = matched.filter((v) => v.value === BLANK_TOKEN);
    return [...blanks, ...matched.filter((v) => v.value !== BLANK_TOKEN).reverse()];
  }, [values, search, valueSort]);

  useEffect(() => () => resizeCleanupRef.current?.(), []);

  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    resizeCleanupRef.current?.();
    const startX = event.clientX;
    const startY = event.clientY;
    const startSize = menuSize;
    let latestSize = startSize;
    const onMove = (moveEvent: PointerEvent) => {
      latestSize = normalizeColumnFilterMenuSize({
        width: startSize.width + moveEvent.clientX - startX,
        height: startSize.height + moveEvent.clientY - startY,
      });
      setMenuSize(latestSize);
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      resizeCleanupRef.current = null;
    };
    const onUp = () => {
      cleanup();
      onSizeChange?.(latestSize);
    };
    resizeCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const menuLeft = typeof window === "undefined" ? x : Math.max(8, Math.min(x, window.innerWidth - menuSize.width - 8));
  const menuTop = typeof window === "undefined" ? y : Math.max(8, Math.min(y, window.innerHeight - menuSize.height - 8));
  const openColorMenusLeft = typeof window !== "undefined"
    && menuLeft + menuSize.width + 416 > window.innerWidth - 8
    && menuLeft >= 416;

  // `values` only becomes available a render after the section opens —
  // `getValues` is answered by the parent, which needs to learn which column
  // is open first. Seeded once per visit, from whatever became available,
  // rather than at the click that opened it.
  const seededValues = useRef(false);
  useEffect(() => {
    if (filterSection !== "values") { seededValues.current = false; return; }
    if (seededValues.current || values.length === 0) return;
    setStaged(new Set(
      committed?.mode === "values"
        ? values.map((v) => v.value).filter((value) => (
          committed.legacyKept ? committed.legacyKept.has(value) : !committed.hidden.has(value)
        ))
        : values.map((v) => v.value),
    ));
    seededValues.current = true;
  }, [filterSection, values, committed]);

  // "Filter by values" starts expanded (see `filterSection`'s initial value
  // above), not just when explicitly clicked open — so the parent needs to
  // learn this column is open on that initial render too, not only on a
  // later click.
  useEffect(() => {
    if (filterSection === "values") onOpenColumnData();
  }, [filterSection, onOpenColumnData]);

  const toggleFilterSection = (section: "condition" | "values") => {
    setFilterSection((current) => (current === section ? null : section));
  };

  const openColorMenu = (next: "sortColor" | "filterColor") => {
    onOpenColumnData();
    setColorMenu(next);
  };

  return (
    <>
      <div
        style={{ position: "fixed", inset: 0, zIndex: 999 }}
        onClick={onClose}
        onContextMenu={(e) => { e.preventDefault(); onClose(); }}
      />
      <div
        style={{
          position: "fixed", top: menuTop, left: menuLeft, zIndex: 1000, background: "#fff",
          border: "1px solid #E2E8F0", borderRadius: 6, boxShadow: "0 4px 16px rgba(15,23,42,.16)",
          width: menuSize.width, height: menuSize.height, minWidth: 200, minHeight: 400,
          // Stays visible so the colour and sales-type submenus can hang off
          // the side; the scrolling happens on the value list itself.
          overflow: "visible",
          display: "flex", flexDirection: "column",
        }}
      >
        <div style={{ flexShrink: 0, padding: "6px 10px 4px", fontSize: 11, fontWeight: 700, color: "#94A3B8", textTransform: "uppercase", letterSpacing: "0.06em", borderBottom: "1px solid #F1F5F9" }}>
          {label}
        </div>
        <div style={{ boxSizing: "border-box", display: "flex", flexDirection: "column", flex: 1, minHeight: 0, overflow: "visible", padding: 6, width: "100%" }}>
            {onTogglePin && (
              <MenuItem onClick={() => { onTogglePin(); onClose(); }} trailing={pinned ? <PinOff size={14} /> : <Pin size={14} />}>
                {pinned ? pick("참조 열 고정 해제", "Unpin reference column") : pick("참조 열로 고정", "Pin as reference column")}
              </MenuItem>
            )}
            <MenuItem disabled={!canHide} onClick={() => { onHide(); onClose(); }}>
              {pick("열 숨기기", "Hide column")}
            </MenuItem>
            <div style={{ borderTop: "1px solid #F1F5F9", margin: "4px 0" }} />
            <MenuItem onClick={() => { onSortAsc(); onClose(); }}>
              {sortDir === "asc" ? "✓ " : ""}{pick("오름차순 정렬 (A→Z)", "Sort A → Z")}
            </MenuItem>
            <MenuItem onClick={() => { onSortDesc(); onClose(); }}>
              {sortDir === "desc" ? "✓ " : ""}{pick("내림차순 정렬 (Z→A)", "Sort Z → A")}
            </MenuItem>
            <div
              style={{ position: "relative" }}
              onMouseEnter={() => setSalesGroupMenuOpen(true)}
              onMouseLeave={() => setSalesGroupMenuOpen(false)}
              onFocusCapture={() => setSalesGroupMenuOpen(true)}
            >
              <MenuItem onClick={() => setSalesGroupMenuOpen((open) => !open)} trailing="▶">
                {activeSalesGroupSort ? "✓ " : ""}{pick("판매 구분별 정렬", "Sort by sales type")}
              </MenuItem>
              {salesGroupMenuOpen && (
                <div
                  style={{
                    position: "absolute", top: 0, [openColorMenusLeft ? "right" : "left"]: "100%",
                    zIndex: 1001, minWidth: 190, padding: 4,
                    background: "#fff", border: "1px solid #E2E8F0", borderRadius: 6,
                    boxShadow: "0 4px 16px rgba(15,23,42,.16)",
                  }}
                >
                  {SALES_GROUP_SORT_CHOICES.map((choice) => (
                    <MenuItem
                      key={`${choice.order.first}-${choice.order.originalDir}-${choice.order.customDir}`}
                      onClick={() => { onSortBySalesGroup(choice.order); onClose(); }}
                    >
                      {sameSalesGroupOrder(activeSalesGroupSort, choice.order) ? "✓ " : ""}{pick(choice.ko, choice.en)}
                    </MenuItem>
                  ))}
                </div>
              )}
            </div>
            <div
              style={{ position: "relative" }}
              onMouseEnter={() => openColorMenu("sortColor")}
              onMouseLeave={() => setColorMenu(null)}
              onFocusCapture={() => openColorMenu("sortColor")}
            >
              <MenuItem onClick={() => openColorMenu("sortColor")} trailing="▶">
                {pick("색상별 정렬", "Sort by color")}
              </MenuItem>
              {colorMenu === "sortColor" && (
                <GridColorTypeMenu
                  mode="sort"
                  fillColors={fillColors}
                  textColors={textColors}
                  selectedType={activeColorSort?.type ?? null}
                  selectedColor={activeColorSort?.color ?? null}
                  onPick={(type, color) => { onSortByColor(type, color); onClose(); }}
                  openLeft={openColorMenusLeft}
                />
              )}
            </div>
            <div style={{ borderTop: "1px solid #F1F5F9", margin: "4px 0" }} />
            <div
              style={{ position: "relative" }}
              onMouseEnter={() => openColorMenu("filterColor")}
              onMouseLeave={() => setColorMenu(null)}
              onFocusCapture={() => openColorMenu("filterColor")}
            >
              <MenuItem onClick={() => openColorMenu("filterColor")} trailing="▶">
                {pick("색상별 필터", "Filter by color")}
              </MenuItem>
              {colorMenu === "filterColor" && (
                <GridColorTypeMenu
                  mode="filter"
                  fillColors={fillColors}
                  textColors={textColors}
                  selectedType={committed?.mode === "color" ? committed.colorType ?? "fill" : null}
                  selectedColor={committed?.mode === "color" ? [...committed.colors][0] ?? null : null}
                  onNone={() => { onApplyFilter(null); onClose(); }}
                  openLeft={openColorMenusLeft}
                  onPick={(type, color) => {
                    onApplyFilter({ mode: "color", colorType: type, colors: new Set([color]) });
                    onClose();
                  }}
                />
              )}
            </div>
            <MenuItem onClick={() => toggleFilterSection("condition")} trailing={filterSection === "condition" ? "▾" : "▸"}>
              {pick("조건별 필터", "Filter by condition")}
            </MenuItem>
            {filterSection === "condition" && (
              <div style={{ padding: "0 8px" }}>
                <GridConditionFields condition={condition} onChange={setCondition} />
              </div>
            )}
            <MenuItem onClick={() => toggleFilterSection("values")} trailing={filterSection === "values" ? "▾" : "▸"}>
              {pick("값별 필터", "Filter by values")}
            </MenuItem>
            {filterSection === "values" && (
              <div style={{ display: "flex", flex: 1, flexDirection: "column", minHeight: 0, padding: "0 8px" }}>
                <div style={{ flexShrink: 0, display: "flex", justifyContent: "space-between", alignItems: "center", padding: "2px 4px 6px", fontSize: 11, color: "#64748B" }}>
                  <span>
                    <button type="button" onClick={() => setStaged(new Set(shown.map((v) => v.value)))} style={{ background: "none", border: "none", cursor: "pointer", color: "#64748B", padding: 0 }}>{pick("모두 선택", "Select all")} {shown.length}</button>
                    {" - "}
                    <button type="button" onClick={() => setStaged(new Set())} style={{ background: "none", border: "none", cursor: "pointer", color: "#64748B", padding: 0 }}>{pick("모두 지우기", "Clear")}</button>
                  </span>
                  <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <button
                      type="button"
                      onClick={() => setValueSort((current) => (current === "asc" ? "desc" : "asc"))}
                      title={pick("목록 정렬 순서 바꾸기", "Reverse the list order")}
                      style={{ display: "flex", alignItems: "center", gap: 2, background: "none", border: "none", cursor: "pointer", color: "#64748B", padding: 0, fontSize: 11 }}
                    >
                      {valueSort === "asc" ? "A→Z" : "Z→A"}
                      <ArrowUpDown size={11} strokeWidth={2} />
                    </button>
                    <span>{pick("표시 중", "Displaying")} {shown.length}</span>
                  </span>
                </div>
                <div style={{ flexShrink: 0, position: "relative", marginBottom: 4 }}>
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={pick("값 검색…", "Search values…")}
                    style={{ width: "100%", height: 28, boxSizing: "border-box", padding: "0 28px 0 8px", fontSize: 12, border: "1px solid #E2E8F0", borderRadius: 4, outline: "none" }}
                  />
                  <Search size={13} strokeWidth={2} style={{ position: "absolute", right: 8, top: "50%", transform: "translateY(-50%)", color: "#94A3B8", pointerEvents: "none" }} />
                </div>
                <div
                  style={{
                    // Takes whatever is left after the menu items, the search
                    // box and the footer, rather than a height derived from
                    // how much the window was resized by. That arithmetic
                    // assumed a fixed amount of chrome above it, so anything
                    // taller than the guess — a column label long enough to
                    // wrap, most often — pushed the list over the footer, and
                    // the value rows and their counts were drawn on top of
                    // Reset size / Cancel / Apply. The explicit minHeight is
                    // what lets a flex child shrink below its content at all,
                    // held at one row so the list never disappears entirely.
                    flex: 1,
                    minHeight: 24,
                    overflowY: "auto",
                  }}
                >
                  {shown.map((v) => (
                    <label key={v.value} style={{ boxSizing: "border-box", display: "flex", alignItems: "center", gap: 6, height: 24, padding: "3px 4px", fontSize: 12, cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={staged.has(v.value)}
                        onChange={(e) => setStaged((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) next.add(v.value); else next.delete(v.value);
                          return next;
                        })}
                      />
                      <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{v.label || pick("(공백)", "(blank)")}</span>
                      <span style={{ color: "#94A3B8", fontVariantNumeric: "tabular-nums" }}>{v.count}</span>
                    </label>
                  ))}
                  {shown.length === 0 && (
                    <p style={{ padding: "6px 4px", fontSize: 11, color: "#94A3B8" }}>{pick("일치하는 값 없음", "No matching values")}</p>
                  )}
                </div>
              </div>
            )}
            <FilterSectionFooter
              onCancel={onClose}
              onResetSize={() => {
                const defaultSize = { ...DEFAULT_COLUMN_FILTER_MENU_SIZE };
                setMenuSize(defaultSize);
                onSizeChange?.(defaultSize);
              }}
              onApply={() => {
                if (filterSection === "condition") {
                  onApplyFilter(condition === null ? null : { mode: "condition", condition });
                } else if (filterSection === "values") {
                  const hidden = new Set(values.map((v) => v.value).filter((value) => !staged.has(value)));
                  onApplyFilter(hidden.size === 0 ? null : { mode: "values", hidden });
                }
                onClose();
              }}
            />
            <div
              aria-label={pick("필터 창 크기 조절", "Resize filter window")}
              title={pick("드래그하여 필터 창 크기 조절", "Drag to resize filter window")}
              onPointerDown={startResize}
              style={{
                position: "absolute", right: 1, bottom: 1, zIndex: 4,
                width: 16, height: 16, cursor: "nwse-resize", touchAction: "none",
                background: "linear-gradient(135deg, transparent 48%, #94A3B8 49%, #94A3B8 57%, transparent 58%, transparent 68%, #64748B 69%, #64748B 77%, transparent 78%)",
              }}
            />
          </div>
      </div>
    </>
  );
}

function selectedCellsBetween(
  event: CellClickedEvent<DemandRow> | CellMouseDownEvent<DemandRow> | CellMouseOverEvent<DemandRow>,
  anchor: DragCellAnchor,
): SelectedAgCell[] {
  return selectedCellsBetweenPosition(event.api, event.rowIndex, event.column.getColId(), anchor);
}

function selectedCellsBetweenPosition(
  api: GridApi<DemandRow>,
  rowIndex: number | null,
  columnId: string,
  anchor: DragCellAnchor,
): SelectedAgCell[] {
  if (rowIndex === null) return [];
  const columns = api.getAllDisplayedColumns();
  const anchorColumnIndex = columns.findIndex((column) => column.getColId() === anchor.columnId);
  const currentColumnIndex = columns.findIndex((column) => column.getColId() === columnId);
  if (anchorColumnIndex < 0 || currentColumnIndex < 0) return [];

  const startRowIndex = Math.min(anchor.rowIndex, rowIndex);
  const endRowIndex = Math.max(anchor.rowIndex, rowIndex);
  const startColumnIndex = Math.min(anchorColumnIndex, currentColumnIndex);
  const endColumnIndex = Math.max(anchorColumnIndex, currentColumnIndex);
  const selected = new Map<string, SelectedAgCell>();

  for (let rowIndex = startRowIndex; rowIndex <= endRowIndex; rowIndex += 1) {
    const rowNode = api.getDisplayedRowAtIndex(rowIndex);
    const row = rowNode?.data;
    if (!row) continue;
    for (let columnIndex = startColumnIndex; columnIndex <= endColumnIndex; columnIndex += 1) {
      const column = columns[columnIndex];
      const columnId = column.getColId();
      const key = `${row.sku}::${columnId}`;
      if (selected.has(key)) continue;
      selected.set(key, {
        rowId: row.sku,
        columnId,
        label: `${row.sku} / ${column.getColDef().headerName ?? columnId}`,
      });
    }
  }

  return Array.from(selected.values());
}

function cellColorKey(rowId: string | undefined, columnId: string) {
  return rowId ? `${rowId}::${columnId}` : "";
}

/** Outer border for a multi-cell selection. The selected fill is applied by
 *  each cellStyle so the whole range reads as one highlighted blue area. */
function selectionEdgeStyle(
  api: GridApi<DemandRow>,
  rowIndex: number | null,
  rowId: string | undefined,
  columnId: string,
  selectedKeys: Set<string>,
): CSSProperties {
  if (rowIndex === null || !rowId) return {};
  const columns = api.getAllDisplayedColumns();
  const columnIndex = columns.findIndex((column) => column.getColId() === columnId);
  const leftColumnId = columnIndex > 0 ? columns[columnIndex - 1].getColId() : null;
  const rightColumnId = columnIndex >= 0 && columnIndex < columns.length - 1 ? columns[columnIndex + 1].getColId() : null;
  const aboveRowId = api.getDisplayedRowAtIndex(rowIndex - 1)?.data?.sku;
  const belowRowId = api.getDisplayedRowAtIndex(rowIndex + 1)?.data?.sku;

  const hasAbove = Boolean(aboveRowId && selectedKeys.has(cellColorKey(aboveRowId, columnId)));
  const hasBelow = Boolean(belowRowId && selectedKeys.has(cellColorKey(belowRowId, columnId)));
  const hasLeft = Boolean(leftColumnId && selectedKeys.has(cellColorKey(rowId, leftColumnId)));
  const hasRight = Boolean(rightColumnId && selectedKeys.has(cellColorKey(rowId, rightColumnId)));

  // Real `border*` properties, not box-shadow: the grid theme's columnBorder
  // draws an opaque border-right (and a same-width, transparent border-top/
  // -bottom) directly on every `.ag-cell` via its CSS class. An inset
  // box-shadow paints underneath a border on the same element, so on the
  // right/bottom edges the theme's own border silently covered it — the
  // selection's right/bottom edge never showed, which is why a multi-column
  // drag looked like it bled into whichever column came next. An inline
  // `border` of the same property always wins over that CSS-class border.
  // No position/zIndex here: AG Grid positions every cell with an inline
  // `position: absolute; left: ...px`, and a cellStyle-returned `position`
  // value is merged onto that same inline style, clobbering "absolute" with
  // "relative". Once that happens, the cell's own `left` is reinterpreted as
  // an offset from its normal-flow position instead of an absolute
  // coordinate, and it renders shifted far to the right of where it belongs.
  // A plain `border` doesn't need a stacking-context trick to show, so this
  // was always unnecessary.
  const SELECTED_BORDER = "1px solid #2563EB";
  return {
    ...(hasAbove ? {} : { borderTop: SELECTED_BORDER }),
    ...(hasBelow ? {} : { borderBottom: SELECTED_BORDER }),
    ...(hasLeft ? {} : { borderLeft: SELECTED_BORDER }),
    ...(hasRight ? {} : { borderRight: SELECTED_BORDER }),
  };
}

const FORMULA_REFERENCE_COLORS = ["#1A73E8", "#E8710A", "#A142F4", "#188038", "#D93025", "#007B83"] as const;

function formulaReferenceEdgeStyle(index: number | undefined): CSSProperties {
  if (index === undefined) return {};
  const color = FORMULA_REFERENCE_COLORS[index % FORMULA_REFERENCE_COLORS.length];
  // AG Grid positions every cell absolutely. Overriding that with `relative`
  // moves the referenced cell out of the grid's calculated column position and
  // makes it overlap its neighbours. The cell is already positioned, so a
  // z-index is sufficient to keep the inset reference outline visible.
  return { boxShadow: `inset 0 0 0 2px ${color}`, zIndex: 3 };
}

function cssEscapeAttr(value: string): string {
  return value.replace(/["\\]/g, "\\$&");
}

function containerColumnWidth(column: { id: string; w: number }) {
  if (column.id === "ccbm") return 48;
  if (column.id === "inb_qty") return 42;
  if (column.id === "remaining") return 42;
  return column.w;
}

// Pins affect display only. Saving the displayed order after dragging another
// column would move the pinned container to the front of the plan on unpin.
function unpinnedColumnOrder(api: GridApi<DemandRow>) {
  if (!api.getDisplayedLeftColumns().some(column => column.getColId().includes("::"))) {
    return api.getAllDisplayedColumns().map(column => column.getColId());
  }
  return api.getAllGridColumns().filter(column => column.isVisible()).map(column => column.getColId());
}

function baseColumnWidth(column: { id: string; w: number }) {
  if (column.id === "eavg_p" || column.id === "eavg_r" || column.id === "eavg_c") return 50;
  if (column.id === "tavg_p" || column.id === "tavg_r" || column.id === "tavg_c") return 50;
  return column.w;
}

function categoryCodeForRow(row: DemandRow): "SC" | "CC" | "FM" | "AC" | "SWC" {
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
function checkedBaseCategories(selected: CategoryFilter[]): ("sc" | "cc" | "fm" | "ac")[] {
  return selected.filter((c): c is "sc" | "cc" | "fm" | "ac" => c !== "swc");
}

// A row matches if it belongs to a checked base category, OR if its status matches a checked
// SWC chip (regardless of the row's own category) — the SWC chip pulls in rows from
// outside the checked categories rather than narrowing the checked categories.
function matchesCategorySelection(row: DemandRow, selected: CategoryFilter[]): boolean {
  if (checkedBaseCategories(selected).some((c) => c.toUpperCase() === categoryCodeForRow(row))) return true;
  if (selected.includes("swc") && row.sales_status === "SWC") return true;
  return false;
}

function computeContainerChain(
  row: DemandRow,
  containers: ContainerMeta[],
  overrides: Map<string, QtyOverride>,
  seasonalFactors: SeasonalFactors,
): Map<string, ChainDerived> {
  const result = new Map<string, ChainDerived>();
  // The server already sums this (and is the only side that can, once the
  // per-warehouse figures are blank on a historical view).
  const effectiveTotal = row.total_stock ?? 0;
  const availableQty = effectiveTotal + (row.back ?? 0);
  const dailyRate = row.total_avg_curr ?? 0;
  let previousCarryover = Math.max(0, availableQty);
  let previousBackorder = sheetBaselineBackorderQty(
    row.sku, availableQty, row.total_30d ?? 0, Math.max(0, -(row.back ?? 0)),
  );
  let previousSod = row.sod;
  // Seed from the baseline column the server built, which already sits on the
  // As of date; falling back to the anchor only when there is no Base column.
  const baselineContainer = containers.find((c) => c.status === "baseline");
  let previousEta = baselineContainer?.eta ?? getPlanningAnchor();
  const baseline = containers[0];
  const baselineInventoryLife = inventoryLifeDays(
    previousCarryover,
    dailyRate,
    seasonalFactorForEta(baseline?.eta ?? getPlanningAnchor(), seasonalFactors),
  );
  const baselinePlanSod = baselineInventoryLife === null
    ? null
    : addSheetDays(baseline?.eta ?? getPlanningAnchor(), baselineInventoryLife);

  if (baseline) {
    result.set(baseline.name, {
      open_orders: 0,
      avail_qty: availableQty,
      est_sales: 0,
      backorder: previousBackorder,
      carryover: previousCarryover,
      inv_life: baselineInventoryLife,
      est_sod: row.sod,
      plan_sod: baselinePlanSod,
    });
  }

  for (const container of containers.slice(1)) {
    const key = `${row.sku}::${container.name}`;
    const raw = row.containers?.[container.name];
    // An override of 0 is stored as `inbound_qty: null`, so it must win over
    // the server value outright: `override?.inbound_qty ?? raw?.inbound_qty`
    // let a cleared cell fall back to the DB qty, and Avail / Carry Over /
    // Inv. Life kept the old number until the page was reloaded.
    const override = overrides.get(key);
    const ownQty = override !== undefined ? override.inbound_qty ?? 0 : raw?.inbound_qty ?? 0;
    // A floor mat master also gains the sets its 1st / 2nd Row components
    // arriving in this container make possible (Loose Sets Ordered). They
    // count as inflow exactly like the master's own Con. Qty. Zero for every
    // other row. Sets from stock on hand are already in total_stock.
    const qty = ownQty + looseSetsOrdered(row.sku, container.name);
    const eta = container.eta ?? getPlanningAnchor();
    const openOrders = previousCarryover > 0 ? 0 : (previousBackorder > qty ? -qty : -previousBackorder);
    const available = previousCarryover > 0 ? previousCarryover + qty : qty - previousBackorder;
    const days = Math.round((new Date(eta).getTime() - new Date(previousEta).getTime()) / 86400000);
    const seasonalFactor = seasonalFactorForEta(eta, seasonalFactors);
    const estimatedSales = sheetContainerEstimatedSales(
      row.sku, days, dailyRate, seasonalFactor, available, qty,
    );
    const backorder = sheetContainerBackorderQty(
      row.sku, row.total_30d ?? 0, estimatedSales, available, accumulatesBackorder(row.floor_mat_type),
    );
    const carryover = backorder >= 1 ? 0 : Math.max(0, available - estimatedSales);
    const inventoryLife = inventoryLifeDays(carryover, dailyRate, seasonalFactor);
    const sodFromContainer = inventoryLife !== null
      ? addSheetDays(eta, inventoryLife)
      : null;
    const estimatedSod = (!qty || carryover === 0)
      ? previousSod
      : sodFromContainer === null
        ? null
        : (previousSod && previousSod > sodFromContainer ? previousSod : sodFromContainer);

    result.set(container.name, {
      open_orders: openOrders,
      avail_qty: available,
      est_sales: estimatedSales,
      backorder,
      carryover,
      inv_life: inventoryLife,
      est_sod: estimatedSod,
      plan_sod: sodFromContainer,
    });
    previousCarryover = carryover;
    previousBackorder = backorder;
    previousSod = estimatedSod;
    previousEta = eta;
  }
  return result;
}

function renderCellValue(value: CellContent | undefined) {
  if (value === null || value === undefined) return null;
  if (typeof value === "object" && "html" in value) {
    return <span className="planning-rendered-cell-value" dangerouslySetInnerHTML={{ __html: value.html }} />;
  }
  return <span className="planning-rendered-cell-value">{String(value)}</span>;
}

/**
 * The quantity and the remaining stock used in a container cell, with an
 * on-screen edit applied. An override carries the edited quantity but not
 * always the allocation (the ones seeded from the loaded plan had none), so
 * the allocation falls back to the stored cell; reading it from the override
 * alone made the container totals, filter, sort and copy count remaining stock
 * as new production (FM14841 in FM04: cell blank / 12, header total 12 / 0).
 */
function conQtyParts(
  raw: { inbound_qty?: number | null; allocated_remaining_qty?: number | null } | undefined,
  override: QtyOverride | undefined,
): { inbound_qty: number | null; allocated_remaining_qty: number | null } {
  return {
    inbound_qty: override !== undefined ? override.inbound_qty : raw?.inbound_qty ?? null,
    allocated_remaining_qty: override?.allocated_remaining_qty !== undefined
      ? override.allocated_remaining_qty
      : raw?.allocated_remaining_qty ?? null,
  };
}

function exportCellValue(value: unknown): string | number | boolean {
  if (value === null || value === undefined) return "";
  if (typeof value === "object" && value !== null && "html" in value) {
    const element = document.createElement("span");
    element.innerHTML = String((value as { html: unknown }).html);
    return element.textContent ?? "";
  }
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
    ? value
    : String(value);
}

function excelDateSerial(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.floor(value);
  const match = String(value ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 86400000 + 25569;
}

type FormulaReference = { sku: string; field: string };
type FormulaReferenceDirection = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";
const FORMULA_REFERENCE_KEYS: readonly string[] = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
type ActiveFormulaEditor = {
  insertReference: (target: FormulaReference) => boolean;
  changeText: (text: string) => void;
};
let activeFormulaEditor: ActiveFormulaEditor | null = null;

type FormulaCellEditorProps = CustomCellEditorProps<DemandRow, CellContent> & {
  formulaFor: (sku: string) => string;
  pendingKey: () => string | null;
  clearPendingKey: () => void;
  columnId: string;
  moveReference: (from: FormulaReference, direction: FormulaReferenceDirection) => FormulaReference | null;
  onReferenceChange: (target: FormulaReference | null) => void;
  addressFor: (sku: string, field: string) => string | null;
  onDraftChange: (sku: string, field: string, text: string) => void;
};

// A formula cell edits the SKU's expression, not the result it shows. A double
// click or F2 keeps the text with the caret at the end; a typed character
// replaces it, as in a spreadsheet. While a formula is being typed, the arrow
// keys insert a reference to the neighbouring cell, and a further arrow moves
// that reference in place, as in Google Sheets.
function FormulaCellEditor({ data, formulaFor, pendingKey, clearPendingKey, columnId, moveReference, onReferenceChange, onValueChange: reportValue, onDraftChange, addressFor, onKeyDown }: FormulaCellEditorProps) {
  const onValueChange = useCallback((value: string) => {
    reportValue(value);
    if (data) onDraftChange(data.sku, columnId, value);
  }, [reportValue, data, onDraftChange, columnId]);
  const [typedKey] = useState(() => pendingKey());
  const [initialText] = useState(() => typedKey ?? (data ? formulaFor(data.sku) : ""));
  const [text, setText] = useState(initialText);
  const input = useRef<HTMLInputElement>(null);
  // The last reference inserted by an arrow key, and where it sits in the text.
  const lastReference = useRef<{ start: number; end: number; target: FormulaReference } | null>(null);
  const pendingCaret = useRef<number | null>(null);
  useEffect(() => {
    // Report the expression once, so the grid reads it as the edited value.
    onValueChange(initialText);
    clearPendingKey();
    input.current?.focus();
    if (typedKey) input.current?.setSelectionRange(typedKey.length, typedKey.length);
    else input.current?.select();
    // Runs once on open; re-running would reset what the user has typed.
    // Closing the editor clears the reference highlight.
    return () => onReferenceChange(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (pendingCaret.current === null) return;
    input.current?.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = null;
  });

  const handleReferenceArrow = (element: HTMLInputElement, direction: FormulaReferenceDirection): boolean => {
    if (!data || !text.trimStart().startsWith("=")) return false;
    const previous = lastReference.current;
    const continuing = previous !== null && element.selectionStart === previous.end && element.selectionEnd === previous.end;
    const origin = continuing ? previous.target : { sku: data.sku, field: columnId };
    const target = moveReference(origin, direction);
    if (!target) return true;
    const reference = addressFor(target.sku, target.field) ?? cellReference(target.sku, target.field);
    const start = continuing ? previous.start : element.selectionStart ?? text.length;
    const end = continuing ? previous.end : element.selectionEnd ?? text.length;
    const next = text.slice(0, start) + reference + text.slice(end);
    setText(next);
    onValueChange(next);
    lastReference.current = { start, end: start + reference.length, target };
    pendingCaret.current = start + reference.length;
    onReferenceChange(target);
    return true;
  };

  const insertClickedReference = useCallback((target: FormulaReference): boolean => {
    const element = input.current;
    if (!data || !element || !element.value.trimStart().startsWith("=")) return false;
    const reference = addressFor(target.sku, target.field) ?? cellReference(target.sku, target.field);
    const start = element.selectionStart ?? element.value.length;
    const end = element.selectionEnd ?? element.value.length;
    const next = element.value.slice(0, start) + reference + element.value.slice(end);
    setText(next);
    onValueChange(next);
    lastReference.current = { start, end: start + reference.length, target };
    onReferenceChange(target);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(start + reference.length, start + reference.length);
    });
    return true;
  }, [data, onReferenceChange, onValueChange, addressFor]);

  useEffect(() => {
    const registration: ActiveFormulaEditor = { insertReference: insertClickedReference, changeText: (value) => { setText(value); onValueChange(value); } };
    activeFormulaEditor = registration;
    return () => {
      if (activeFormulaEditor === registration) activeFormulaEditor = null;
    };
  }, [insertClickedReference, onValueChange]);

  return <input
    ref={input}
    aria-label="Formula"
    value={text}
    onChange={(event) => {
      lastReference.current = null;
      setText(event.target.value);
      onValueChange(event.target.value);
    }}
    onKeyDown={(event) => {
      if (FORMULA_REFERENCE_KEYS.includes(event.key) && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        if (handleReferenceArrow(event.currentTarget, event.key as FormulaReferenceDirection)) {
          event.preventDefault();
          return;
        }
      }
      // Enter and Escape must reach the grid, which commits or cancels the edit.
      onKeyDown(event.nativeEvent);
    }}
    className="h-full w-full min-w-0 bg-white px-2 font-mono text-sm text-foreground outline-none"
  />;
}

function CellRenderer({ value }: ICellRendererParams<DemandRow, CellContent>) {
  return renderCellValue(value);
}

/** The `#` column's cell: the row number, and the grab strip for that row's
 *  height, sitting astride its bottom border — the spreadsheet gesture, where
 *  the boundary you drag belongs to the row above it.
 *
 *  As in Sheets, dragging the boundary of a row that is part of the current
 *  selection resizes every selected row to the same height; dragging one
 *  outside the selection resizes only that row. `getResizeTargets` decides.
 *
 *  Resizing goes straight through AG (`node.setRowHeight` +
 *  `api.onRowHeightChanged`), the API meant for exactly this: the rows follow
 *  the pointer without a React state change per frame. The final height is
 *  handed to the dashboard once, on release, to be persisted. */
function RowHeightHandleCellRenderer({
  value,
  node,
  api,
  fallbackRowHeight,
  getResizeTargets,
  onResizeStart,
  onResizeEnd,
  onCommit,
  resizeLabel,
}: ICellRendererParams<DemandRow, CellContent> & {
  fallbackRowHeight: () => number;
  getResizeTargets: (sku: string) => string[];
  onResizeStart: () => void;
  onResizeEnd: () => void;
  onCommit: (skus: string[], height: number) => void;
  resizeLabel: string;
}) {
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  const startResize = (event: React.PointerEvent<HTMLSpanElement>) => {
    const sku = node.data?.sku;
    if (!sku) return;
    event.preventDefault();
    event.stopPropagation();
    cleanupRef.current?.();
    const targets = getResizeTargets(sku);
    const startY = event.clientY;
    const startHeight = node.rowHeight ?? fallbackRowHeight();
    let latestHeight = startHeight;
    const onMove = (moveEvent: PointerEvent) => {
      latestHeight = normalizeRowHeight(startHeight + moveEvent.clientY - startY);
      for (const target of targets) {
        const targetNode = target === sku ? node : api.getRowNode(target);
        targetNode?.setRowHeight(latestHeight);
      }
      api.onRowHeightChanged();
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      // The pointer spends the drag over other cells, so the cursor and the
      // no-select guard have to live on the document, not on this one span.
      document.body.style.removeProperty("cursor");
      document.body.style.removeProperty("user-select");
      onResizeEnd();
      cleanupRef.current = null;
    };
    const onUp = () => {
      cleanup();
      onCommit(targets, latestHeight);
    };
    cleanupRef.current = cleanup;
    onResizeStart();
    document.body.style.cursor = "ns-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <span className="planning-row-resize-cell">
      {renderCellValue(value)}
      <span
        role="separator"
        aria-label={resizeLabel}
        title={resizeLabel}
        className="planning-row-resize-handle"
        onPointerDown={startResize}
      />
    </span>
  );
}

async function copyText(value: string) {
  if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      // Fall back for browsers that expose the API but deny clipboard writes.
    }
  }

  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand("copy");
  textarea.remove();
  if (!copied) throw new Error("Unable to copy text");
}

function CopyableCellRenderer({
  value,
  node,
  copyValue,
  label,
  badge,
  skuPlanningSku,
  memo: initialMemo,
  onMemoSave,
}: ICellRendererParams<DemandRow, CellContent> & {
  copyValue: string;
  label: string;
  badge?: string;
  skuPlanningSku?: string;
  memo?: string | null;
  onMemoSave?: (memo: string) => Promise<void>;
}) {
  const { pick } = useI18n();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [noteDraft, setNoteDraft] = useState(initialMemo ?? "");
  const [noteSaving, setNoteSaving] = useState(false);
  const [noteSaved, setNoteSaved] = useState(false);
  const [noteError, setNoteError] = useState(false);
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    if (!copyValue) return;

    try {
      await copyText(copyValue);
      setCopied(true);
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
      resetTimerRef.current = window.setTimeout(() => setCopied(false), 1200);
    } catch {
      setCopied(false);
    }
  };

  const handleNoteSave = async (overrideValue?: string) => {
    if (!onMemoSave) return;
    const valueToSave = overrideValue !== undefined ? overrideValue : noteDraft;
    if (overrideValue === undefined && valueToSave === (initialMemo ?? "")) return;
    setNoteSaving(true);
    setNoteError(false);
    try {
      await onMemoSave(valueToSave);
      setNoteSaved(true);
    } catch {
      setNoteSaved(false);
      setNoteError(true);
    } finally {
      setNoteSaving(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <button
          type="button"
          title={`View ${label}`}
          onClick={() => node.setSelected(true, true)}
          onContextMenu={(event) => {
            event.preventDefault();
            node.setSelected(true, true);
            setNoteDraft(initialMemo ?? "");
            setNoteSaved(false);
            setNoteError(false);
            setOpen(true);
          }}
          className="flex h-full w-full min-w-0 items-center text-left"
        >
          <span className="min-w-0 flex-1 truncate">{renderCellValue(value)}</span>
          {skuPlanningSku && initialMemo?.trim() ? (
            <span
              aria-label={pick("메모 있음", "Has note")}
              title={pick("메모 있음", "Has note")}
              className="ml-1 h-0 w-0 shrink-0 border-l-[6px] border-t-[6px] border-l-transparent border-t-amber-500"
            />
          ) : null}
          {badge && (
            <span style={{ fontSize: 9, fontWeight: 700, letterSpacing: "0.03em", padding: "1px 4px", borderRadius: 3, background: "#F59E0B", color: "#fff", flexShrink: 0, marginLeft: 4 }}>
              {badge}
            </span>
          )}
        </button>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        sideOffset={0}
        className="w-[min(720px,calc(100vw-32px))] p-0"
      >
        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <span className="text-sm font-semibold text-muted-foreground">{label}</span>
          <div className="flex items-center gap-2">
            {skuPlanningSku && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  window.open(
                    withBasePath(`/planning/sku-forecasts?sku=${encodeURIComponent(skuPlanningSku)}`),
                    "_blank",
                    "noopener,noreferrer",
                  );
                }}
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                {pick("SKU Planning에서 열기", "Open in SKU Planning")}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!copyValue}
              onClick={() => void handleCopy()}
            >
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
        </div>
        <div className="max-h-48 overflow-auto whitespace-pre-wrap break-all px-4 pb-4 text-base">
          {copyValue || "-"}
        </div>
        {onMemoSave && (
          <div className="border-t border-[#e2dfd8] px-4 py-3">
            <div className="mb-2 flex items-center justify-between gap-3">
              <span className="text-xs font-semibold text-muted-foreground">{pick("메모", "Note")}</span>
              <span className={`text-[11px] ${noteError ? "text-red-600" : noteSaved ? "text-emerald-600" : noteSaving ? "text-slate-400" : "text-muted-foreground"}`}>
                {noteSaving ? pick("저장 중...", "Saving...") : noteError ? pick("저장 실패", "Save failed") : noteSaved ? pick("저장됨", "Saved") : pick("공유 SKU 메모", "Shared SKU note")}
              </span>
            </div>
            <textarea
              value={noteDraft}
              onChange={(event) => {
                setNoteDraft(event.target.value);
                setNoteSaved(false);
                setNoteError(false);
              }}
              onBlur={() => void handleNoteSave()}
              placeholder={pick("이 SKU에 대한 메모를 입력하세요", "Add a note for this SKU")}
              className="min-h-[86px] w-full resize-y rounded-md border border-[#d8d6ce] px-3 py-2 text-sm leading-5 outline-none focus:border-[#1a5cdb] focus:ring-2 focus:ring-[#1a5cdb]/15 bg-white"
            />
            <div className="mt-2 flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={noteSaving || (!noteDraft && !initialMemo?.trim())}
                onClick={() => {
                  setNoteDraft("");
                  void handleNoteSave("");
                }}
              >
                {pick("삭제", "Clear")}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={noteSaving}
                onClick={() => void handleNoteSave()}
              >
                {pick("저장", "Save")}
              </Button>
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

// Master SKU cell: a plain click selects the cell and opens an existing note.
// Copy, navigation, and explicit note editing remain available from the
// right-click menu.
function SkuCellRenderer({
  value,
  node,
  sku,
  memo: initialMemo,
  onMemoSave,
  onCopySelection,
}: ICellRendererParams<DemandRow, CellContent> & {
  sku: string;
  memo?: string | null;
  onMemoSave?: (memo: string) => Promise<void>;
  onCopySelection?: () => Promise<void>;
}) {
  const { pick } = useI18n();
  const [noteDraft, setNoteDraft] = useState(initialMemo ?? "");
  const [noteSaving, setNoteSaving] = useState(false);
  const [noteSaved, setNoteSaved] = useState(false);
  const [noteError, setNoteError] = useState(false);
  const [memoOpen, setMemoOpen] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const memo = initialMemo?.trim() ?? "";

  const handleNoteSave = async (overrideValue?: string) => {
    if (!onMemoSave) return;
    const valueToSave = overrideValue !== undefined ? overrideValue : noteDraft;
    if (overrideValue === undefined && valueToSave === (initialMemo ?? "")) return;
    setNoteSaving(true);
    setNoteError(false);
    try {
      await onMemoSave(valueToSave);
      setNoteSaved(true);
    } catch {
      setNoteSaved(false);
      setNoteError(true);
    } finally {
      setNoteSaving(false);
    }
  };

  const openMemo = () => {
    setNoteDraft(initialMemo ?? "");
    setNoteSaved(false);
    setNoteError(false);
    setMemoOpen(true);
  };

  return (
    <>
      <Popover
        open={memoOpen}
        onOpenChange={(open) => {
          if (!open) {
            setMemoOpen(false);
          }
        }}
      >
        <PopoverAnchor asChild>
          <button
            type="button"
            title="Master SKU"
            onClick={() => {
              node.setSelected(true, true);
              if (memo) openMemo();
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              setCtxMenu({ x: event.clientX, y: event.clientY });
            }}
            className="flex h-full w-full min-w-0 items-center text-left"
          >
            <span className="min-w-0 flex-1 truncate">{renderCellValue(value)}</span>
            {initialMemo?.trim() ? (
              <span
                aria-label={pick("메모 있음", "Has note")}
                title={pick("메모 있음", "Has note")}
                className="ml-1 h-0 w-0 shrink-0 border-l-[6px] border-t-[6px] border-l-transparent border-t-amber-500"
              />
            ) : null}
          </button>
        </PopoverAnchor>
        {(memo || onMemoSave) && (
          <PopoverContent
            align="start"
            sideOffset={4}
            onCloseAutoFocus={(event) => event.preventDefault()}
            className="w-[min(420px,calc(100vw-32px))] p-4"
          >
            {onMemoSave ? (
              <>
                <div className="mb-2 flex items-center justify-between gap-3">
                  <span className="text-sm font-semibold text-[#1A1917]">{pick("메모", "Note")}</span>
                  <span className={`text-[11px] font-medium ${noteError ? "text-red-600" : noteSaved ? "text-emerald-600" : noteSaving ? "text-slate-400" : "text-[#1A5CDB]"}`}>
                    {noteSaving ? pick("저장 중...", "Saving...") : noteError ? pick("저장 실패", "Save failed") : noteSaved ? pick("저장됨", "Saved") : pick("공유 SKU 메모", "Shared SKU note")}
                  </span>
                </div>
                <textarea
                  autoFocus={memoOpen}
                  value={noteDraft}
                  onChange={(event) => {
                    setNoteDraft(event.target.value);
                    setNoteSaved(false);
                    setNoteError(false);
                  }}
                  onBlur={() => void handleNoteSave()}
                  placeholder={pick("이 SKU에 대한 메모를 입력하세요", "Add a note for this SKU")}
                  className="min-h-[86px] w-full resize-y rounded-md border border-[#d8d6ce] px-3 py-2 text-sm leading-5 outline-none focus:border-[#1a5cdb] focus:ring-2 focus:ring-[#1a5cdb]/15 bg-white"
                />
                <div className="mt-2 flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={noteSaving || (!noteDraft && !initialMemo?.trim())}
                    onClick={() => {
                      setNoteDraft("");
                      void handleNoteSave("");
                    }}
                  >
                    {pick("삭제", "Clear")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={noteSaving}
                    onClick={() => void handleNoteSave()}
                  >
                    {pick("저장", "Save")}
                  </Button>
                </div>
              </>
            ) : (
              <div>
                <div className="mb-2 flex items-center justify-between gap-3">
                  <span className="text-sm font-semibold text-[#1A1917]">{pick("메모", "Note")}</span>
                  <span className="truncate text-[11px] font-medium text-[#1A5CDB]">{sku}</span>
                </div>
                <div className="max-h-48 overflow-auto whitespace-pre-wrap break-words text-sm leading-5 text-[#3F3D38]">
                  {memo}
                </div>
              </div>
            )}
          </PopoverContent>
        )}
      </Popover>

      {ctxMenu && createPortal(
        <>
          <div
            style={{ position: "fixed", inset: 0, zIndex: 9999 }}
            onClick={() => setCtxMenu(null)}
            onContextMenu={(event) => { event.preventDefault(); setCtxMenu(null); }}
          />
          <div
            style={{
              position: "fixed", top: ctxMenu.y, left: ctxMenu.x, zIndex: 10000, background: "#fff",
              border: "1px solid #E2E8F0", borderRadius: 6, boxShadow: "0 4px 16px rgba(15,23,42,.16)",
              minWidth: 200, overflow: "hidden",
            }}
          >
            <MenuItem
              disabled={!sku}
              onClick={() => {
                void (onCopySelection ? onCopySelection() : copyText(sku)).catch(() => {});
                setCtxMenu(null);
              }}
            >
              {pick("SKU 복사", "Copy SKU")}
            </MenuItem>
            <MenuItem disabled={!sku} onClick={() => {
              window.open(
                withBasePath(`/planning/sku-forecasts?sku=${encodeURIComponent(sku)}`),
                "_blank",
                "noopener,noreferrer",
              );
              setCtxMenu(null);
            }}>
              {pick("SKU Planning에서 열기", "Open in SKU Planning")}
            </MenuItem>
            {onMemoSave && (
              <MenuItem onClick={() => { setCtxMenu(null); openMemo(); }}>
                {pick("메모", "Note")}
              </MenuItem>
            )}
          </div>
        </>,
        document.body,
      )}
    </>
  );
}

function QtyCellRenderer({
  value,
  node,
  api,
  column,
  onSave,
  onRequestEdit,
  onSelectCell,
  onContextMenuRequest,
}: ICellRendererParams<DemandRow, CellContent> & {
  /** `typedZero`: a 0 was typed, as opposed to the cell being emptied. */
  onSave: (qty: number, typedZero: boolean) => Promise<boolean>;
  onRequestEdit: () => boolean;
  onSelectCell: (rowIndex: number, columnId: string) => void;
  onContextMenuRequest: (rowIndex: number, columnId: string, x: number, y: number, preserveSelection: boolean) => void;
}) {
  const displayValue = value === null || value === undefined || value === "" ? "" : String(value);
  const [editing, setEditing] = useState(false);
  const [inputValue, setInputValue] = useState(displayValue);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const skipNextBlurCommitRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const rowId = node.data?.sku ?? "";
  const columnId = column?.getColId() ?? "";

  useEffect(() => {
    if (!editing && !savingRef.current) setInputValue(displayValue);
  }, [displayValue, editing]);

  useEffect(() => {
    if (!rowId || !columnId) return;
    const key = qtyEditorKey(rowId, columnId);
    const beginEditing = (replacementValue?: string) => {
      if (activeQtyEditorKey !== key) qtyEditorRegistry.get(activeQtyEditorKey ?? "")?.close();
      activeQtyEditorKey = key;
      skipNextBlurCommitRef.current = false;
      node.setSelected(true, true);
      // The input has to be on screen and focused before the next key arrives.
      // Opened by a typed digit, this runs in a window key listener, where a
      // state update waits for a later render: with the page busy, the second
      // digit and the Enter came before the input existed and went nowhere
      // (the listener stands back while an editor is open), so "25" was saved
      // as 2 or not at all (planning team, 2026-12-29).
      flushSync(() => {
        setInputValue(replacementValue ?? displayValue);
        setEditing(true);
      });
      const input = inputRef.current;
      if (input && document.activeElement !== input) {
        input.focus({ preventScroll: true });
        input.setSelectionRange(input.value.length, input.value.length);
      }
    };
    const closeEditing = () => {
      if (activeQtyEditorKey === key) activeQtyEditorKey = null;
      setEditing(false);
    };
    const registration: QtyEditorRegistration = { kind: "qty", open: beginEditing, close: closeEditing };
    qtyEditorRegistry.set(key, registration);
    return () => {
      if (qtyEditorRegistry.get(key) === registration) qtyEditorRegistry.delete(key);
      if (activeQtyEditorKey === key) activeQtyEditorKey = null;
    };
  }, [columnId, displayValue, node, rowId]);

  useEffect(() => {
    if (!editing) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    const end = input.value.length;
    input.setSelectionRange(end, end);
  }, [editing]);

  function commit(direction?: ArrowKey) {
    if (savingRef.current) return;
    qtyEditorRegistry.get(qtyEditorKey(rowId, columnId))?.close();
    const nextQty = inputValue.trim() === "" ? 0 : Number.parseInt(inputValue, 10);
    if (!Number.isFinite(nextQty) || nextQty < 0) {
      setInputValue(displayValue);
      return;
    }
    const next = direction && node.rowIndex !== null
      ? adjacentGridCell(api, node.rowIndex, columnId, direction)
      : null;
    // An emptied cell and a typed 0 are different entries: the 0 stays on show.
    const typedZero = nextQty === 0 && inputValue.trim() !== "";
    const nextText = nextQty === 0 && !typedZero ? "" : String(nextQty);
    // Queue against the current tab before moving, without waiting for the request.
    if (nextText !== displayValue) void save(nextQty, typedZero);
    if (next) onSelectCell(next.rowIndex, next.columnId);
  }

  async function save(nextQty: number, typedZero: boolean) {
    savingRef.current = true;
    setSaving(true);
    try {
      if (!(await onSave(nextQty, typedZero))) setInputValue(displayValue);
    } catch {
      setInputValue(displayValue);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  if (editing) {
    return (
      <div className="h-full w-full overflow-hidden">
        <input
          ref={inputRef}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          aria-label="Edit Con. Qty"
          value={inputValue}
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => setInputValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              skipNextBlurCommitRef.current = true;
              setInputValue(displayValue);
              qtyEditorRegistry.get(qtyEditorKey(rowId, columnId))?.close();
              return;
            }
            const modified = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
            if (event.key === "Enter" || (isArrowKey(event.key) && !modified)) {
              event.preventDefault();
              event.stopPropagation();
              skipNextBlurCommitRef.current = true;
              commit(event.key === "Enter" ? "ArrowDown" : event.key);
            }
          }}
          onBlur={() => {
            if (skipNextBlurCommitRef.current) {
              skipNextBlurCommitRef.current = false;
              return;
            }
            commit();
          }}
          className="planning-inline-cell-editor h-full w-full rounded-none border-0 bg-white px-1 text-center font-mono text-[11px] font-bold text-[#1A4FC0] outline-none"
        />
      </div>
    );
  }

  return (
    <button
      type="button"
      disabled={saving}
      title="Double-click or press F2 to edit quantity"
      onClick={(event) => {
        if (event.detail < 2) return;
        event.preventDefault();
        event.stopPropagation();
        if (!onRequestEdit()) return;
        const registration = qtyEditorRegistry.get(qtyEditorKey(rowId, columnId));
        if (registration) registration.open();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (node.rowIndex === null) return;
        onContextMenuRequest(
          node.rowIndex,
          columnId,
          event.clientX,
          event.clientY,
          event.ctrlKey || event.metaKey || event.shiftKey,
        );
      }}
      className="h-full w-full appearance-none border-0 bg-transparent px-1 text-center font-mono text-[11px] font-bold text-[#1A4FC0] shadow-none outline-none focus:shadow-none focus:outline-none focus-visible:shadow-none focus-visible:outline-none"
    >
      {saving ? "..." : displayValue}
    </button>
  );
}


const totalAvgField = (columnId: string) => columnId === "tavg_p" ? "total_avg_prev" as const : columnId === "tavg_r" ? "total_avg_real" as const : "total_avg_curr" as const;
const isTotalAvgColumn = (columnId: string) => ["tavg_p", "tavg_r", "tavg_c"].includes(columnId);

/** Fill for a T.Avg current cell showing the Min Sales floor instead of the calculated value. */
const MIN_SALES_APPLIED_FILL = "#fde68a";

function minSalesAppliedTitle(row: DemandRow, pick: (ko: string, en: string) => string): string {
  const calculated = row.total_avg_curr_auto ?? 0;
  const minimum = row.total_avg_curr_min ?? row.total_avg_curr;
  return pick(
    `최소값 적용: 계산값 ${calculated} → 최소 ${minimum} (Min Sales 페이지에서 등록)`,
    `Minimum applied: calculated ${calculated} → min ${minimum} (registered on the Min Sales page)`,
  );
}

function TotalAvgCurrentCellRenderer({
  value,
  data,
  node,
  column,
  onSave,
  onRequestEdit,
  onSelectCell,
}: ICellRendererParams<DemandRow, CellContent> & {
  onSave: (value: number | null) => Promise<boolean>;
  onRequestEdit: () => boolean;
  onSelectCell: (rowIndex: number, columnId: string) => void;
}) {
  const { pick } = useI18n();
  const displayValue = value === null || value === undefined || value === "" ? "" : String(value);
  const field = totalAvgField(column?.getColId() ?? "");
  const override = data?.[`${field}_override`] ?? null;
  const autoValue = data?.[`${field}_auto`] ?? data?.[field] ?? 0;
  const editValue = override === null ? displayValue : String(override);
  const openedByTypingRef = useRef(false);
  const [editing, setEditing] = useState(false);
  const [inputValue, setInputValue] = useState(editValue);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const skipNextBlurCommitRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const rowId = node.data?.sku ?? "";
  const columnId = column?.getColId() ?? "";

  useEffect(() => {
    if (!editing && !savingRef.current) setInputValue(editValue);
  }, [editValue, editing]);

  useEffect(() => {
    if (!rowId || !columnId) return;
    const key = qtyEditorKey(rowId, columnId);
    const open = (replacementValue?: string) => {
      if (activeQtyEditorKey !== key) qtyEditorRegistry.get(activeQtyEditorKey ?? "")?.close();
      activeQtyEditorKey = key;
      openedByTypingRef.current = replacementValue !== undefined;
      // On screen and focused before the next key arrives: see QtyCellRenderer.
      flushSync(() => {
        setInputValue(replacementValue ?? editValue);
        setEditing(true);
      });
    };
    const close = () => {
      if (activeQtyEditorKey === key) activeQtyEditorKey = null;
      setEditing(false);
    };
    const registration: QtyEditorRegistration = { kind: "tavg", open, close };
    qtyEditorRegistry.set(key, registration);
    return () => {
      if (qtyEditorRegistry.get(key) === registration) qtyEditorRegistry.delete(key);
      if (activeQtyEditorKey === key) activeQtyEditorKey = null;
    };
  }, [columnId, editValue, rowId]);

  useEffect(() => {
    if (!editing || !inputRef.current) return;
    inputRef.current.focus();
    // Opened by a typed character, that character is the start of the entry:
    // selected, the next key replaced it, so "12" was entered as 2. F2 and a
    // double-click open on the current value, selected to be typed over.
    if (openedByTypingRef.current) {
      const end = inputRef.current.value.length;
      inputRef.current.setSelectionRange(end, end);
    } else {
      inputRef.current.select();
    }
  }, [editing]);

  async function commit() {
    if (savingRef.current) return;
    const trimmed = inputValue.trim();
    const parsedValue = trimmed === "" ? null : Number(trimmed.replace(/,/g, ""));
    if (parsedValue !== null && (!Number.isFinite(parsedValue) || parsedValue < 0)) {
      setInputValue(editValue);
      if (activeQtyEditorKey === qtyEditorKey(rowId, columnId)) activeQtyEditorKey = null;
      setEditing(false);
      return;
    }
    const nextValue = parsedValue === null ? null : Math.round(parsedValue * 10_000) / 10_000;
    if (nextValue === override || (override === null && nextValue === data?.[field])) {
      if (activeQtyEditorKey === qtyEditorKey(rowId, columnId)) activeQtyEditorKey = null;
      setEditing(false);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const saved = await onSave(nextValue);
      if (!saved) setInputValue(editValue);
    } catch {
      setInputValue(editValue);
    } finally {
      savingRef.current = false;
      setSaving(false);
      if (activeQtyEditorKey === qtyEditorKey(rowId, columnId)) activeQtyEditorKey = null;
      setEditing(false);
    }
  }

  if (editing) {
    return (
      <div className="h-full w-full overflow-hidden">
        <input
          ref={inputRef}
          autoFocus
          type="text"
          inputMode="decimal"
          value={inputValue}
          aria-label="Edit T. Avg current"
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => setInputValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setInputValue(editValue);
              if (activeQtyEditorKey === qtyEditorKey(rowId, columnId)) activeQtyEditorKey = null;
              setEditing(false);
              return;
            }
            if (event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
              skipNextBlurCommitRef.current = true;
              if (activeQtyEditorKey === qtyEditorKey(rowId, columnId)) activeQtyEditorKey = null;
              setEditing(false);
              if (node.rowIndex !== null) onSelectCell(node.rowIndex + 1, columnId);
              window.setTimeout(() => void commit(), 0);
            }
          }}
          onBlur={() => {
            if (skipNextBlurCommitRef.current) {
              skipNextBlurCommitRef.current = false;
              return;
            }
            void commit();
          }}
          className="planning-inline-cell-editor h-full w-full rounded-none border-0 bg-transparent px-0.5 text-center font-mono text-[10px] font-bold outline-none"
        />
      </div>
    );
  }

  return (
    <button
      type="button"
      disabled={saving}
      title={override !== null
        ? `Manual value (auto: ${autoValue}). Clear the cell to restore auto.`
        : field === "total_avg_curr" && data?.total_avg_curr_min_applied
          ? `${minSalesAppliedTitle(data, pick)}
Double-click or press F2 to set a manual value.`
        : field === "total_avg_curr" && salesHoldTitle(data, pick)
          ? `${salesHoldTitle(data, pick)}
Double-click or press F2 to set a manual value.`
          : "Double-click or press F2 to set a manual T. Avg current value"}
      onClick={(event) => {
        if (event.detail < 2) return;
        event.preventDefault();
        event.stopPropagation();
        if (!onRequestEdit()) return;
        qtyEditorRegistry.get(qtyEditorKey(rowId, columnId))?.open();
      }}
      className="h-full w-full appearance-none border-0 bg-transparent px-0.5 text-center font-mono text-[10px] font-bold shadow-none outline-none"
    >
      {saving ? "..." : displayValue}
    </button>
  );
}

function WorkNoteCellRenderer({
  value,
  node,
  column,
  onSave,
  onRequestEdit,
  onSelectCell,
}: ICellRendererParams<DemandRow, CellContent> & {
  onSave: (note: string) => Promise<boolean>;
  onRequestEdit: () => boolean;
  onSelectCell: (rowIndex: number, columnId: string) => void;
}) {
  const displayValue = value === null || value === undefined ? "" : String(value);
  const [editing, setEditing] = useState(false);
  const [inputValue, setInputValue] = useState(displayValue);
  const skipNextBlurCommitRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const rowId = node.data?.sku ?? "";
  const columnId = column?.getColId() ?? "";

  useEffect(() => {
    if (!editing) setInputValue(displayValue);
  }, [displayValue, editing]);

  useEffect(() => {
    if (!rowId || !columnId) return;
    const key = qtyEditorKey(rowId, columnId);
    const open = (replacementValue?: string) => {
      if (activeQtyEditorKey !== key) qtyEditorRegistry.get(activeQtyEditorKey ?? "")?.close();
      activeQtyEditorKey = key;
      // On screen and focused before the next key arrives: see QtyCellRenderer.
      flushSync(() => {
        setInputValue(replacementValue ?? displayValue);
        setEditing(true);
      });
    };
    const close = () => {
      if (activeQtyEditorKey === key) activeQtyEditorKey = null;
      setEditing(false);
    };
    const registration: QtyEditorRegistration = { kind: "note", open, close };
    qtyEditorRegistry.set(key, registration);
    return () => {
      if (qtyEditorRegistry.get(key) === registration) qtyEditorRegistry.delete(key);
      if (activeQtyEditorKey === key) activeQtyEditorKey = null;
    };
  }, [columnId, displayValue, rowId]);

  useEffect(() => {
    if (!editing || !inputRef.current) return;
    inputRef.current.focus();
    const end = inputRef.current.value.length;
    inputRef.current.setSelectionRange(end, end);
  }, [editing]);

  function commit() {
    const nextNote = inputValue.trim().replace(/\s*[\r\n]+\s*/g, " ");
    if (activeQtyEditorKey === qtyEditorKey(rowId, columnId)) activeQtyEditorKey = null;
    setEditing(false);
    if (nextNote === displayValue) {
      return;
    }

    // Paint the edited value immediately. The parent persists it in the
    // background and restores the last confirmed value only if saving fails.
    setInputValue(nextNote);
    void onSave(nextNote).then((saved) => {
      if (!saved) setInputValue(displayValue);
    }).catch(() => setInputValue(displayValue));
  }

  if (editing) {
    return (
      <div className="h-full w-full overflow-hidden">
        <input
          ref={inputRef}
          autoFocus
          type="text"
          maxLength={200}
          aria-label="Edit Note"
          value={inputValue}
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => setInputValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setInputValue(displayValue);
              if (activeQtyEditorKey === qtyEditorKey(rowId, columnId)) activeQtyEditorKey = null;
              setEditing(false);
              return;
            }
            // Plain Enter saves, matching every other single-line editor in
            // this grid. Shift+Enter inserts a line break instead — left
            // alone here so the textarea's own default behavior handles it.
            if (event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
              skipNextBlurCommitRef.current = true;
              if (activeQtyEditorKey === qtyEditorKey(rowId, columnId)) activeQtyEditorKey = null;
              setEditing(false);
              if (node.rowIndex !== null) onSelectCell(node.rowIndex + 1, columnId);
              window.setTimeout(commit, 0);
            }
          }}
          onBlur={() => {
            if (skipNextBlurCommitRef.current) {
              skipNextBlurCommitRef.current = false;
              return;
            }
            commit();
          }}
          // Anchored to the row's own top edge rather than vertically
          // centered: centering a box this much taller than a 28px row means
          // roughly half of it sits above the row, which — for a row near
          // the top of the grid — lands behind the sticky header, hiding
          // exactly the first lines typed. Growing only downward keeps the
          // typed text visible regardless of which row is being edited.
          className="planning-inline-cell-editor h-full w-full rounded-none border-0 bg-white px-1 text-center text-[11px] outline-none"
        />
      </div>
    );
  }

  return (
    <button
      type="button"
      title={inputValue || "Double-click or press F2 to edit Note"}
      onClick={(event) => {
        if (event.detail < 2) return;
        event.preventDefault();
        event.stopPropagation();
        if (!onRequestEdit()) return;
        qtyEditorRegistry.get(qtyEditorKey(rowId, columnId))?.open();
      }}
      className="h-full w-full appearance-none truncate border-0 bg-transparent px-1 text-center shadow-none outline-none focus:shadow-none focus:outline-none focus-visible:shadow-none focus-visible:outline-none"
      style={{ color: "inherit", fontFamily: "inherit", fontSize: "inherit", fontWeight: "inherit" }}
    >
      {inputValue}
    </button>
  );
}

type HeaderEditorAnchor = { left: number; top: number; width: number; height: number };

function WideHeaderNameEditor({
  name,
  anchor,
  onSave,
  onCancel,
}: {
  name: string;
  anchor: HeaderEditorAnchor;
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(name);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const editorWidth = Math.min(
    Math.max(anchor.width, Math.min(480, Math.max(160, window.innerWidth - 16)), draft.length * 14 + 48),
    Math.min(1200, Math.max(160, window.innerWidth - 16)),
  );
  const editorLeft = Math.min(
    Math.max(8, anchor.left + anchor.width / 2 - editorWidth / 2),
    Math.max(8, window.innerWidth - editorWidth - 8),
  );
  const editorTop = Math.max(8, anchor.top + anchor.height / 2 - 21);

  return createPortal(
    <input
      ref={inputRef}
      value={draft}
      maxLength={80}
      aria-label={`Rename ${name} header`}
      title="Enter to save, Escape to cancel. Leave blank to restore the default name."
      onChange={(event) => setDraft(event.target.value)}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onBlur={() => onSave(draft)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") onSave(draft);
        if (event.key === "Escape") onCancel();
      }}
      className="fixed h-[42px] rounded-lg border-2 border-blue-500 bg-white px-4 text-left text-sm font-semibold text-slate-900 shadow-2xl outline-none ring-4 ring-blue-500/20"
      style={{ left: editorLeft, top: editorTop, width: editorWidth, zIndex: 10000 }}
    />,
    document.body,
  );
}

function FormulaGroupHeader(params: IHeaderGroupParams) {
  const [, refresh] = useState(0);
  useEffect(() => {
    const update = () => refresh((value) => value + 1);
    params.api.addEventListener("displayedColumnsChanged", update);
    params.api.addEventListener("columnResized", update);
    return () => {
      if (params.api.isDestroyed()) return;
      params.api.removeEventListener("displayedColumnsChanged", update);
      params.api.removeEventListener("columnResized", update);
    };
  }, [params.api]);
  const leaves = params.columnGroup.getDisplayedLeafColumns();
  const displayed = params.api.getAllDisplayedColumns();
  const first = displayed.indexOf(leaves[0]);
  const last = displayed.indexOf(leaves[leaves.length - 1]);
  const besideContainer = displayed[first - 1]?.getColId().includes("::") || displayed[last + 1]?.getColId().includes("::");
  const withinContainers = displayed.slice(0, Math.max(0, first)).some((column) => column.getColId().includes("::"));
  const width = leaves.reduce((total, column) => total + column.getActualWidth(), 0);
  const showLabel = !besideContainer && !withinContainers && width >= 140;
  return <div className="flex h-full w-full items-center justify-center overflow-hidden pt-[22px] text-center font-bold" title={params.displayName}>
    {showLabel && <span className="truncate">{params.displayName}</span>}
  </div>;
}

function EditableGroupHeader(params: IHeaderGroupParams & {
  selectionId: string;
  onRename: (columnId: string, name: string) => void;
  onRightClick?: (x: number, y: number) => void;
  totalColumns?: ContainerTotalColumn[];
}) {
  const [editorAnchor, setEditorAnchor] = useState<HeaderEditorAnchor | null>(null);
  const [liveColumnWidths, setLiveColumnWidths] = useState<Record<string, number>>({});
  const [liveColumnOrder, setLiveColumnOrder] = useState<string[]>(() => (
    params.totalColumns?.map((column) => column.columnId) ?? []
  ));
  const totalColumns = useMemo(() => params.totalColumns ?? [], [params.totalColumns]);

  useEffect(() => {
    if (!totalColumns.length) return;
    const columnIds = new Set(totalColumns.map((column) => column.columnId));
    const syncLayout = () => {
      const nextWidths: Record<string, number> = {};
      for (const column of totalColumns) {
        nextWidths[column.columnId] = params.api.getColumn(column.columnId)?.getActualWidth() ?? column.width;
      }
      setLiveColumnWidths(nextWidths);
      const displayedOrder = params.api.getAllDisplayedColumns()
        .map((column) => column.getColId())
        .filter((columnId) => columnIds.has(columnId));
      setLiveColumnOrder(displayedOrder);
    };

    syncLayout();
    params.api.addEventListener("columnResized", syncLayout);
    params.api.addEventListener("columnMoved", syncLayout);
    params.api.addEventListener("displayedColumnsChanged", syncLayout);
    return () => {
      if (params.api.isDestroyed()) return;
      params.api.removeEventListener("columnResized", syncLayout);
      params.api.removeEventListener("columnMoved", syncLayout);
      params.api.removeEventListener("displayedColumnsChanged", syncLayout);
    };
  }, [params.api, totalColumns]);

  const orderedTotalColumns = useMemo(() => {
    const byId = new Map(totalColumns.map((column) => [column.columnId, column]));
    const liveSet = new Set(liveColumnOrder);
    return [...liveColumnOrder, ...totalColumns.map((column) => column.columnId).filter((id) => !liveSet.has(id))]
      .map((columnId) => byId.get(columnId))
      .filter((column): column is ContainerTotalColumn => Boolean(column));
  }, [liveColumnOrder, totalColumns]);

  if (editorAnchor) {
    return (
      <WideHeaderNameEditor
        name={params.displayName}
        anchor={editorAnchor}
        onSave={(name) => {
          params.onRename(params.selectionId, name);
          setEditorAnchor(null);
        }}
        onCancel={() => setEditorAnchor(null)}
      />
    );
  }

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`Rename ${params.displayName} group header`}
      title={`${params.displayName}\nRight-click to hide this group. Double-click to rename.`}
      onContextMenu={params.onRightClick ? (event) => {
        event.preventDefault();
        event.stopPropagation();
        params.onRightClick?.(event.clientX, event.clientY);
      } : undefined}
      onDoubleClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        const rect = event.currentTarget.getBoundingClientRect();
        setEditorAnchor({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== "F2") return;
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        setEditorAnchor({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
      }}
      style={{ alignItems: "center", boxSizing: "border-box", cursor: "text", display: "flex", flexDirection: "column", fontWeight: 700, height: "100%", justifyContent: "center", marginLeft: -8, marginRight: -8, overflow: "hidden", paddingTop: 22, textAlign: "center", width: "calc(100% + 16px)" }}
    >
      <span style={{ alignContent: "center", boxSizing: "border-box", flex: "1 1 auto", minHeight: 26, width: "100%", paddingInline: 4, lineHeight: "13px", overflowWrap: "anywhere", whiteSpace: "normal" }}>
        {params.displayName}
      </span>
      {orderedTotalColumns.length ? (
        // No vertical offset here: the header clips its overflow, so pushing
        // this row down cut off the bottom of the totals, commas included
        // ("6,392" read as "6 392"). The container headers' totals sit flush
        // the same way.
        <div className="flex w-full flex-none text-[12px] leading-tight font-extrabold text-[#8FE6A6]">
          {orderedTotalColumns.map((column) => {
            const totalLabel = column.total === undefined ? "" : Math.round(column.total).toLocaleString();
            return (
              <span
                key={column.columnId}
                data-summary-column-id={column.columnId}
                title={totalLabel ? `Total: ${totalLabel}` : undefined}
                className="shrink-0 overflow-visible whitespace-nowrap text-center text-[12px] font-bold"
                style={{ width: liveColumnWidths[column.columnId] ?? column.width }}
              >
                {totalLabel}
              </span>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function SelectableHeader(params: IHeaderParams & {
  selectionId: string;
  renameId?: string;
  isSelected: () => boolean;
  subscribeSelection: (listener: () => void) => () => void;
  onSelect: (columnId: string, modifiers: SelectionModifiers) => void;
  isFullColumnSelected: () => boolean;
  onFullColumnSelect: (columnId: string, modifiers: SelectionModifiers) => void;
  onRename: (columnId: string, name: string) => void;
  isFiltered?: boolean;
  onRightClick?: (x: number, y: number) => void;
  shouldPreserveContextSelection: () => boolean;
  showMenuButton?: boolean;
  /** Set when a hidden run's restore arrow anchors to this column — see
   *  `HideGapRestoreMarker`. At most one of these two is set per column. */
  restoreMarkerLeft?: HideGapRestoreInfo;
  restoreMarkerRight?: HideGapRestoreInfo;
  /** Read rather than passed as a value: the column definitions are rebuilt
   *  from a ~50-entry memo, and a height that changed on every drag frame
   *  would rebuild every column on every frame. */
  getHeaderHeight?: () => number;
  onHeaderHeightCommit?: (height: number) => void;
  headerResizeLabel?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [editorAnchor, setEditorAnchor] = useState<HeaderEditorAnchor | null>(null);
  const [, setSelectionVersion] = useState(0);
  const [, setColumnOrderVersion] = useState(0);
  const subscribeSelection = params.subscribeSelection;
  useEffect(
    () => subscribeSelection(() => setSelectionVersion((version) => version + 1)),
    [subscribeSelection],
  );
  useEffect(() => {
    const refreshLetter = () => setColumnOrderVersion((version) => version + 1);
    params.api.addEventListener("displayedColumnsChanged", refreshLetter);
    return () => {
      if (!params.api.isDestroyed()) {
        params.api.removeEventListener("displayedColumnsChanged", refreshLetter);
      }
    };
  }, [params.api]);
  // Same gesture as the row-height handle, one row up: drag the boundary
  // under any column header and the whole header row follows. The live
  // feedback goes straight through the grid API so the drag does not rebuild
  // the column definitions; only the released height reaches React.
  const headerResizeCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => headerResizeCleanupRef.current?.(), []);

  const { getHeaderHeight, onHeaderHeightCommit } = params;
  const startHeaderResize = (event: React.PointerEvent<HTMLSpanElement>) => {
    if (!getHeaderHeight || !onHeaderHeightCommit) return;
    event.preventDefault();
    event.stopPropagation();
    headerResizeCleanupRef.current?.();
    const startY = event.clientY;
    const startHeight = getHeaderHeight();
    let latestHeight = startHeight;
    const onMove = (moveEvent: PointerEvent) => {
      latestHeight = normalizeHeaderHeight(startHeight + moveEvent.clientY - startY);
      if (!params.api.isDestroyed()) params.api.setGridOption("headerHeight", latestHeight);
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      // The pointer leaves this header almost immediately, so the cursor and
      // the no-select guard have to sit on the document.
      document.body.style.removeProperty("cursor");
      document.body.style.removeProperty("user-select");
      headerResizeCleanupRef.current = null;
    };
    const onUp = () => {
      cleanup();
      onHeaderHeightCommit(latestHeight);
    };
    headerResizeCleanupRef.current = cleanup;
    document.body.style.cursor = "ns-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const selected = params.isSelected();
  const fullColumnSelected = params.isFullColumnSelected();
  const columnLetter = spreadsheetColumnName(
    params.api.getAllDisplayedColumns().findIndex((column) => column.getColId() === params.selectionId),
  );

  if (editing && editorAnchor) {
    return (
      <WideHeaderNameEditor
        name={params.displayName}
        anchor={editorAnchor}
        onSave={(name) => {
          params.onRename(params.renameId ?? params.selectionId, name);
          setEditing(false);
        }}
        onCancel={() => setEditing(false)}
      />
    );
  }

  return (
    <div style={{ display: "flex", height: "100%", position: "relative", width: "calc(100% + 16px)", marginLeft: -8, marginRight: -8, boxShadow: fullColumnSelected ? "inset 1px 0 #2563EB, inset -1px 0 #2563EB, inset 0 4px #60A5FA" : undefined }}>
      <button
        type="button"
        aria-label={`Select entire ${params.displayName} column (${columnLetter})`}
        aria-pressed={fullColumnSelected}
        title="Select entire column. Ctrl/Cmd + click for multiple columns; Shift + click for a range."
        onClick={(event) => {
          event.stopPropagation();
          params.onFullColumnSelect(params.selectionId, {
            toggle: event.ctrlKey || event.metaKey,
            range: event.shiftKey,
          });
        }}
        onContextMenu={params.onRightClick ? (event) => {
          event.preventDefault();
          event.stopPropagation();
          const preserveSelection = event.ctrlKey || event.metaKey || event.shiftKey
            || params.shouldPreserveContextSelection();
          if (!preserveSelection) {
            params.onFullColumnSelect(params.selectionId, { toggle: false, range: false, replace: true });
          }
          params.onRightClick?.(event.clientX, event.clientY);
        } : undefined}
        style={{
          alignItems: "center",
          background: fullColumnSelected ? "#60A5FA" : "#3f3e3a",
          border: "none",
          borderBottom: "1px solid #73716b",
          borderRight: "1px solid #5a5954",
          color: fullColumnSelected ? "#ffffff" : "#e7e5e0",
          cursor: "pointer",
          display: "flex",
          fontSize: 10,
          fontWeight: 700,
          height: 22,
          justifyContent: "center",
          left: 0,
          lineHeight: "22px",
          padding: 0,
          position: "absolute",
          right: 0,
          top: -72,
          zIndex: 8,
        }}
      >
        {columnLetter}
      </button>
      <div
        role="button"
        tabIndex={0}
        aria-pressed={selected}
        aria-label={`${params.displayName} header, ${selected ? "selected" : "not selected"}`}
        title="Drag to move. Ctrl/Cmd + click for multiple headers; Shift + click for a range. Double-click to rename."
        onClick={(event) => {
          event.stopPropagation();
          params.onSelect(params.selectionId, {
            toggle: event.ctrlKey || event.metaKey,
            range: event.shiftKey,
          });
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          event.stopPropagation();
          params.onSelect(params.selectionId, {
            toggle: event.ctrlKey || event.metaKey,
            range: event.shiftKey,
          });
        }}
        onDoubleClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          const rect = event.currentTarget.getBoundingClientRect();
          setEditorAnchor({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
          setEditing(true);
        }}
        onContextMenu={params.onRightClick ? (event) => {
          event.preventDefault();
          event.stopPropagation();
          const preserveSelection = event.ctrlKey || event.metaKey || event.shiftKey
            || params.shouldPreserveContextSelection();
          if (!preserveSelection) {
            params.onSelect(params.selectionId, { toggle: false, range: false, replace: true });
          }
          params.onRightClick?.(event.clientX, event.clientY);
        } : undefined}
        style={{
          alignItems: "center",
          boxShadow: selected ? "inset 0 0 0 1px #60A5FA" : undefined,
          cursor: "pointer",
          display: "flex",
          flex: 1,
          gap: 3,
          height: "100%",
          justifyContent: "center",
          minWidth: 0,
          padding: "3px",
          textAlign: "center",
          userSelect: "none",
          whiteSpace: "normal",
        }}
      >
        <span style={{ minWidth: 0, overflow: "hidden" }}>{params.displayName}</span>
        {params.showMenuButton ? (
          <button
            type="button"
            aria-label={`Open ${params.displayName} column menu`}
            title="Filter / Sort"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              params.onRightClick?.(rect.left, rect.bottom + 2);
            }}
            style={{ flexShrink: 0, width: 16, height: 18, padding: 0, border: "none", borderRadius: 3, background: params.isFiltered ? "rgba(96,165,250,.25)" : "rgba(255,255,255,.12)", color: params.isFiltered ? "#60A5FA" : "rgba(255,255,255,.8)", cursor: "pointer", fontSize: 9, lineHeight: "18px" }}
          >
            ▼
          </button>
        ) : params.isFiltered ? (
          <span aria-hidden="true" style={{ color: "#60A5FA", fontSize: 9, lineHeight: 1 }}>▼</span>
        ) : null}
      </div>
      {params.restoreMarkerLeft && <HideGapRestoreMarker side="left" info={params.restoreMarkerLeft} />}
      {params.restoreMarkerRight && <HideGapRestoreMarker side="right" info={params.restoreMarkerRight} />}
      {getHeaderHeight && onHeaderHeightCommit && (
        <span
          role="separator"
          aria-label={params.headerResizeLabel}
          title={params.headerResizeLabel}
          className="planning-header-resize-handle"
          onPointerDown={startHeaderResize}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        />
      )}
    </div>
  );
}

function spreadsheetColumnName(index: number): string {
  if (index < 0) return "";
  let value = index + 1;
  let name = "";
  while (value > 0) {
    value -= 1;
    name = String.fromCharCode(65 + (value % 26)) + name;
    value = Math.floor(value / 26);
  }
  return name;
}

/** A hidden run's restore arrow — Google Sheets' own hidden-column sliver,
 *  but anchored to a real neighboring column's header instead of reserving a
 *  column of its own (an earlier version did that; hiding a column still
 *  showed a visible gap, just a narrower one — not what Sheets does). Clicking
 *  it restores every column in the run at once. At rest it's just a thin line
 *  hanging off the anchor column's edge; on hover it pops into a wider pill
 *  that overlaps both neighbors, via `position: absolute` escaping past the
 *  anchor cell's own `overflow: hidden` (enabled by the `planning-hidegap-header`
 *  CSS override applied to that cell only). The pill stays a DOM descendant
 *  of the hover-tracked wrapper even though it paints over the neighboring
 *  cell, so moving the pointer onto the pill doesn't fire `onMouseLeave`. */
function HideGapRestoreMarker({ side, info }: { side: "left" | "right"; info: HideGapRestoreInfo }) {
  const { pick } = useI18n();
  const [hovered, setHovered] = useState(false);
  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        position: "absolute", top: 0, bottom: 0, width: 22, zIndex: 3,
        display: "flex", alignItems: "center", justifyContent: "center",
        [side]: -18,
      }}
    >
      {!hovered && (
        <div style={{ width: 2, height: 18, background: "rgba(255,255,255,.35)", borderRadius: 1 }} />
      )}
      {hovered && (
        <button
          type="button"
          title={pick(`숨김: ${info.hiddenLabels.join(", ")}`, `Hidden: ${info.hiddenLabels.join(", ")}`)}
          aria-label={pick("숨긴 열 다시 보기", "Restore hidden columns")}
          onClick={(event) => { event.stopPropagation(); info.onRestore(); }}
          style={{
            display: "flex", alignItems: "center", justifyContent: "center", gap: 2,
            width: 28, height: 20, padding: 0, border: "1px solid rgba(255,255,255,.35)", borderRadius: 4,
            cursor: "pointer", background: "#3A3733", boxShadow: "0 2px 6px rgba(0,0,0,.35)",
          }}
        >
          <ChevronLeft size={10} strokeWidth={3} style={{ color: "rgba(255,255,255,.85)" }} />
          <ChevronRight size={10} strokeWidth={3} style={{ color: "rgba(255,255,255,.85)" }} />
        </button>
      )}
    </div>
  );
}

type TargetBreakdownCell = { skuCount: number; orderedSkuCount: number; qty: number; cbm: number };
type TargetGroupBreakdown = { total: TargetBreakdownCell; tiers: TargetBreakdownCell[] };

function emptyBreakdownCell(): TargetBreakdownCell {
  return { skuCount: 0, orderedSkuCount: 0, qty: 0, cbm: 0 };
}

function salesRangeLabel(
  minSales: number,
  upperSales: number | null,
  pick: (ko: string, en: string) => string,
): string {
  if (minSales <= 0 && upperSales != null) {
    return pick(`${formatSalesThreshold(upperSales)} 미만`, `Under ${formatSalesThreshold(upperSales)}`);
  }
  if (upperSales == null) {
    return pick(`${formatSalesThreshold(minSales)} 이상`, `${formatSalesThreshold(minSales)} or more`);
  }
  return pick(
    `${formatSalesThreshold(minSales)} 이상 ~ ${formatSalesThreshold(upperSales)} 미만`,
    `${formatSalesThreshold(minSales)} to under ${formatSalesThreshold(upperSales)}`,
  );
}

function validateSalesTargetTiers(
  tiers: SalesTargetTier[],
  pick: (ko: string, en: string) => string,
): string | null {
  const normalized = tiers
    .map((tier) => ({
      minSales: Number(tier.minSales),
      targetDays: Number(tier.targetDays),
      backordersOnly: tier.backordersOnly === true,
    }))
    .sort((a, b) => b.minSales - a.minSales);

  if (normalized.length === 0) return pick("최소 1개 이상의 구간이 필요합니다.", "At least one sales range is required.");

  for (const tier of normalized) {
    if (!Number.isFinite(tier.minSales) || tier.minSales < 0) {
      return pick("최소 판매량은 0 이상의 숫자로 입력해주세요.", "Minimum sales must be a number greater than or equal to 0.");
    }

    if (!Number.isFinite(tier.targetDays) || tier.targetDays < 0 || tier.targetDays > MAX_TARGET_DAYS) {
      return pick("목표일수는 0일부터 365일 사이로 입력해주세요.", "Target days must be between 0 and 365.");
    }
  }

  const minSalesValues = new Set(normalized.map((tier) => tier.minSales));
  if (minSalesValues.size !== normalized.length) {
    return pick(
      "같은 최소 판매량이 중복되어 있습니다. 각 구간의 시작값을 다르게 입력해주세요.",
      "Minimum sales values must be unique for each range.",
    );
  }

  const lowestTier = normalized[normalized.length - 1];
  if (lowestTier.minSales !== 0) {
    return pick(
      "가장 낮은 판매 구간을 계산할 수 있도록 최소 판매량 0 구간을 추가해주세요.",
      "Add a range with minimum sales set to 0 to cover the lowest sales range.",
    );
  }

  for (let index = 1; index < normalized.length; index += 1) {
    const higherSalesTier = normalized[index - 1];
    const lowerSalesTier = normalized[index];

    // A back-orders-only range does not read its target days.
    if (index === normalized.length - 1 && lowerSalesTier.backordersOnly) continue;
    if (lowerSalesTier.targetDays > higherSalesTier.targetDays) {
      return (
        pick(
          `${salesRangeLabel(lowerSalesTier.minSales, higherSalesTier.minSales, pick)} 구간의 목표일수가 ` +
            `${salesRangeLabel(higherSalesTier.minSales, null, pick)} 구간보다 큽니다. ` +
            "판매량이 낮은 구간의 목표일수는 위 구간보다 작거나 같아야 합니다.",
          `Target days for ${salesRangeLabel(lowerSalesTier.minSales, higherSalesTier.minSales, pick)} exceed ` +
            `the ${salesRangeLabel(higherSalesTier.minSales, null, pick)} range. ` +
            "A lower sales range must have target days less than or equal to the range above it.",
        )
      );
    }
  }

  return null;
}

/**
 * A number field that can be emptied and retyped. It keeps what is being
 * typed as text and reports the number: an empty field is 0.
 *
 * The fields here used to push every keystroke through `Math.max(1, Number(...))`,
 * so clearing "60" put a 1 back and typing 8 after it gave 18. The only way
 * to change a value was to select it first.
 */
function DraftNumberInput({
  value,
  onCommit,
  max,
  step,
  ...inputProps
}: Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "min" | "max" | "step"> & {
  value: number;
  onCommit: (value: number) => void;
  max?: number;
  step?: number | "any";
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      {...inputProps}
      type="number"
      inputMode="decimal"
      min={0}
      max={max}
      step={step}
      value={draft ?? String(value)}
      onChange={(event) => {
        const text = event.target.value;
        setDraft(text);
        const parsed = text.trim() === "" ? 0 : Number(text);
        if (Number.isFinite(parsed)) onCommit(Math.min(max ?? Number.POSITIVE_INFINITY, Math.max(0, parsed)));
      }}
      onBlur={(event) => {
        setDraft(null);
        inputProps.onBlur?.(event);
      }}
    />
  );
}

/** Whole days, or one decimal under 10 (a 60-day target lowered to 4%). */
function formatTargetDays(days: number): string {
  return days >= 10 || Number.isInteger(days) ? String(Math.round(days)) : days.toFixed(1);
}

const SHORTFALL_REASONS: Array<TargetShortfall["reason"]> = ["capacity_reduced", "capacity_covered", "capacity_skipped", "below_moq", "no_cbm"];
const SHORTFALL_LIST_LIMIT = 500;

function shortfallReasonLabel(reason: TargetShortfall["reason"], pick: (ko: string, en: string) => string): string {
  switch (reason) {
    case "capacity_reduced": return pick("용량 부족 · 낮춘 목표일수로 발주", "Capacity · ordered at the lowered target days");
    case "capacity_covered": return pick("용량 부족 · 재고가 이미 낮춘 목표일수 이상이라 제외", "Capacity · stock already reaches the lowered target days, not ordered");
    case "capacity_skipped": return pick("용량 부족 · 낮춘 필요량이 MOQ의 절반 미만이라 제외", "Capacity · lowered need is under half the MOQ, not ordered");
    case "below_moq": return pick("용량 부족 · 전체 필요량이 MOQ 미만이라 제외", "Capacity · full need is under the MOQ, not ordered");
    default: return pick("CBM/개 미등록 · 계산 불가", "No CBM per unit · cannot be calculated");
  }
}

/** The SKUs a calculation leaves below their target, grouped by the reason. */
function ShortfallPanel({ shortfalls }: { shortfalls: TargetShortfall[] }) {
  const { pick } = useI18n();
  const [expanded, setExpanded] = useState(false);
  if (shortfalls.length === 0) return null;
  const counts = new Map<TargetShortfall["reason"], number>();
  for (const item of shortfalls) counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1);
  const listed = shortfalls.slice(0, SHORTFALL_LIST_LIMIT);

  return (
    <div className="rounded-md border border-[#E7C9A0] bg-[#FFFAF2] px-3 py-2 text-xs text-[#5A4A2F]">
      <div className="flex items-center justify-between gap-2">
        <strong className="text-[#3D2F14]">
          {pick(
            `목표일수에 못 미치는 SKU ${shortfalls.length.toLocaleString()}개`,
            `${shortfalls.length.toLocaleString()} SKUs stay below their target days`,
          )}
        </strong>
        <button
          type="button"
          onClick={() => setExpanded((current) => !current)}
          className="rounded border border-[#D8C7A8] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#3D2F14]"
        >
          {expanded ? pick("SKU 숨기기", "Hide SKUs") : pick("SKU 보기", "Show SKUs")}
        </button>
      </div>
      <ul className="mt-1 space-y-0.5">
        {SHORTFALL_REASONS.filter((reason) => counts.has(reason)).map((reason) => (
          <li key={reason}>
            <span className="font-mono font-bold">{(counts.get(reason) ?? 0).toLocaleString()}</span>
            {" · "}
            {shortfallReasonLabel(reason, pick)}
          </li>
        ))}
      </ul>
      {expanded ? (
        <div className="mt-2 max-h-[220px] overflow-auto rounded border border-[#E7DCC8] bg-white">
          <table className="w-full border-collapse text-[11px]">
            <thead className="sticky top-0 bg-[#F7F1E5] text-left text-[#5A4A2F]">
              <tr>
                <th className="px-2 py-1 font-semibold">SKU</th>
                <th className="px-2 py-1 text-right font-semibold">T.Avg</th>
                <th className="px-2 py-1 text-right font-semibold">{pick("목표일", "Target")}</th>
                <th className="px-2 py-1 text-right font-semibold">{pick("발주 후", "After order")}</th>
                <th className="px-2 py-1 text-right font-semibold">{pick("수량", "Qty")}</th>
                <th className="px-2 py-1 font-semibold">{pick("사유", "Reason")}</th>
              </tr>
            </thead>
            <tbody>
              {listed.map((item) => (
                <tr key={item.sku} className="border-t border-[#F0E8D8]">
                  <td className="px-2 py-1 font-mono">{item.sku}</td>
                  <td className="px-2 py-1 text-right font-mono">{item.avgDaily.toFixed(2)}</td>
                  <td className="px-2 py-1 text-right font-mono">
                    {Number.isFinite(item.targetDays) ? formatTargetDays(item.targetDays) : pick("백오더", "Back orders")}
                  </td>
                  <td className="px-2 py-1 text-right font-mono">
                    {item.plannedDays == null ? "-" : formatTargetDays(Math.round(item.plannedDays))}
                  </td>
                  <td className="px-2 py-1 text-right font-mono">{item.qty > 0 ? item.qty.toLocaleString() : "-"}</td>
                  <td className="px-2 py-1">{shortfallReasonLabel(item.reason, pick)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {shortfalls.length > listed.length ? (
            <div className="px-2 py-1 text-[11px] text-[#7A766F]">
              {pick(
                `처음 ${listed.length.toLocaleString()}개만 표시합니다.`,
                `Showing the first ${listed.length.toLocaleString()}.`,
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const RESULT_LIST_LIMIT = 500;

/**
 * What the calculation orders per SKU, with the Inv. Life it leaves at this
 * container: the figure the planner used to read off the grid after each try
 * (planning team, 2026-12-29).
 */
function TargetResultPanel({ results }: { results: TargetSkuResult[] }) {
  const { pick } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const ordered = results.filter((item) => item.qty > 0);
  if (ordered.length === 0) return null;
  const afterDays = ordered.flatMap((item) => (item.daysAfter == null ? [] : [item.daysAfter]));
  const lowest = afterDays.length > 0 ? Math.min(...afterDays) : null;
  const highest = afterDays.length > 0 ? Math.max(...afterDays) : null;
  const listed = ordered.slice(0, RESULT_LIST_LIMIT);
  const days = (value: number | null) => (value == null ? "-" : formatTargetDays(Math.floor(value * 10) / 10));

  return (
    <div className="rounded-md border border-[#D8D6CE] bg-white px-3 py-2 text-xs text-[#5A5750]">
      <div className="flex items-center justify-between gap-2">
        <span>
          <strong className="text-[#1A1917]">{pick("SKU별 계산 결과", "Result by SKU")}</strong>
          {lowest != null && highest != null ? (
            <>
              {" · "}
              {pick(
                `발주 후 Inv. Life ${days(lowest)}일 ~ ${days(highest)}일`,
                `Inv. Life after order ${days(lowest)} to ${days(highest)} days`,
              )}
            </>
          ) : null}
        </span>
        <button
          type="button"
          onClick={() => setExpanded((current) => !current)}
          className="rounded border border-[#D8D6CE] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#2A2825]"
        >
          {expanded ? pick("결과 숨기기", "Hide results") : pick("결과 보기", "Show results")}
        </button>
      </div>
      {expanded ? (
        <div className="mt-2 max-h-[240px] overflow-auto rounded border border-[#E2DFD8]">
          <table className="w-full border-collapse text-[11px]">
            <thead className="sticky top-0 bg-[#F4F3EE] text-left text-[#5A5750]">
              <tr>
                <th className="px-2 py-1 font-semibold">SKU</th>
                <th className="px-2 py-1 text-right font-semibold">T.Avg</th>
                <th className="px-2 py-1 text-right font-semibold">{pick("목표일", "Target")}</th>
                <th className="px-2 py-1 text-right font-semibold">{pick("발주 전 Inv. Life", "Inv. Life before")}</th>
                <th className="px-2 py-1 text-right font-semibold">{pick("수량", "Qty")}</th>
                <th className="px-2 py-1 text-right font-semibold">{pick("발주 후 Inv. Life", "Inv. Life after")}</th>
              </tr>
            </thead>
            <tbody>
              {listed.map((item) => (
                <tr key={item.sku} className="border-t border-[#EEECE6]">
                  <td className="px-2 py-1 font-mono">{item.sku}</td>
                  <td className="px-2 py-1 text-right font-mono">{item.avgDaily.toFixed(2)}</td>
                  <td className="px-2 py-1 text-right font-mono">
                    {Number.isFinite(item.targetDays) ? formatTargetDays(item.targetDays) : pick("백오더", "Back orders")}
                  </td>
                  <td className="px-2 py-1 text-right font-mono">{days(item.daysBefore)}</td>
                  <td className="px-2 py-1 text-right font-mono font-bold text-[#1A1917]">{item.qty.toLocaleString()}</td>
                  <td className="px-2 py-1 text-right font-mono">{days(item.daysAfter)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {ordered.length > listed.length ? (
            <div className="px-2 py-1 text-[11px] text-[#7A766F]">
              {pick(
                `처음 ${listed.length.toLocaleString()}개만 표시합니다.`,
                `Showing the first ${listed.length.toLocaleString()}.`,
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function CapacityModePanel({
  mode,
  onChange,
  preview,
  fixedTargetDays,
  applyMoq = SKU_ORDER_ROUNDING.applyMoq,
}: {
  mode: CapacityMode;
  onChange: (mode: CapacityMode) => void;
  preview: TargetOrderPreview;
  /** The fixed-target dialog's days, to state the lowered figure in days too. */
  fixedTargetDays?: number;
  applyMoq?: boolean;
}) {
  const { pick } = useI18n();
  const usualTarget = fixedTargetDays == null
    ? pick("판매량 구간별 목표일수", "the sales range target")
    : pick(`일반 목표일수(${formatTargetDays(fixedTargetDays)}일)`, `the ${formatTargetDays(fixedTargetDays)}-day target`);
  const registeredDays = preview.replacingSoon.commonTargetDays;
  const registeredTarget = registeredDays == null
    ? pick("SKU별 목표일수", "each SKU’s target")
    : pick(`SKU별 목표일수(${formatTargetDays(registeredDays)}일)`, `each SKU’s ${formatTargetDays(registeredDays)}-day target`);
  const overCapacity = preview.excessCbm > 0.000001;
  // In Fit mode the totals stop at the container's capacity, so target-day
  // edits often leave them unchanged. Show what the target days actually
  // call for next to them.
  const showRequired = mode === "fit";
  const trimmedCbm = Math.max(0, preview.requiredCbm - preview.totalCbm);

  return (
    <div className="space-y-3 rounded-lg border border-[#D8D6CE] bg-[#FAFAF7] p-3">
      <div className="text-xs font-bold text-[#2A2825]">{pick("컨테이너 CBM 적용 방식", "Container CBM option")}</div>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className={`flex cursor-pointer gap-2 rounded-md border p-2.5 text-xs ${mode === "fit" ? "border-blue-500 bg-blue-50" : "border-[#D8D6CE] bg-white"}`}>
          <input type="radio" name="capacity-mode" checked={mode === "fit"} onChange={() => onChange("fit")} />
          <span>
            <strong className="block text-[#1A1917]">{pick("컨테이너 CBM 용량에 맞춤", "Fit to container CBM capacity")}</strong>
            <span className="mt-0.5 block text-[#7A766F]">{pick("용량이 부족하면 모든 SKU의 목표일수를 같은 비율로 낮춰 용량에 맞춥니다.", "If capacity is insufficient, every SKU's target days are lowered by the same share to fit.")}</span>
          </span>
        </label>
        <label className={`flex cursor-pointer gap-2 rounded-md border p-2.5 text-xs ${mode === "unlimited" ? "border-amber-500 bg-amber-50" : "border-[#D8D6CE] bg-white"}`}>
          <input type="radio" name="capacity-mode" checked={mode === "unlimited"} onChange={() => onChange("unlimited")} />
          <span>
            <strong className="block text-[#1A1917]">{pick("전체 필요수량 계산", "Calculate full required quantity")}</strong>
            <span className="mt-0.5 block text-[#7A766F]">{pick("CBM 제한 없이 계산된 모든 SKU의 수량을 채웁니다.", "Fills the calculated quantities for all SKUs without a CBM limit.")}</span>
          </span>
        </label>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <MetricPreview
          label={pick("계산 SKU", "SKUs calculated")}
          value={preview.skuCount.toLocaleString()}
          sub={showRequired ? pick(`필요 ${preview.requiredSkuCount.toLocaleString()}`, `Needed ${preview.requiredSkuCount.toLocaleString()}`) : undefined}
        />
        <MetricPreview
          label={pick("총 수량", "Total quantity")}
          value={preview.totalQty.toLocaleString()}
          sub={showRequired ? pick(`필요 ${preview.requiredQty.toLocaleString()}`, `Needed ${preview.requiredQty.toLocaleString()}`) : undefined}
        />
        <MetricPreview
          label={pick("예상 CBM", "Estimated CBM")}
          value={`${preview.totalCbm.toFixed(2)} / ${preview.capacityCbm.toFixed(2)}`}
          sub={showRequired ? pick(`필요 ${preview.requiredCbm.toFixed(2)}`, `Needed ${preview.requiredCbm.toFixed(2)}`) : undefined}
        />
        <MetricPreview
          label={pick("초과 CBM", "Excess CBM")}
          value={overCapacity ? `+${preview.excessCbm.toFixed(2)}` : "0.00"}
          warning={overCapacity}
        />
      </div>
      {preview.replacingSoon.skuCount > 0 ? (
        <div className="rounded-md border border-[#f5c97a] bg-[#fff7e6] px-3 py-2 text-xs text-[#8a4b08]">
          <strong>{pick("교체 예정 SKU", "Replacing soon SKUs")}</strong>
          {" · "}
          {pick(
            `대상 ${preview.replacingSoon.skuCount.toLocaleString()} SKU 중 ${preview.replacingSoon.orderedSkuCount.toLocaleString()} SKU 발주 · 수량 ${preview.replacingSoon.qty.toLocaleString()} · ${preview.replacingSoon.cbm.toFixed(2)} CBM`,
            `${preview.replacingSoon.orderedSkuCount.toLocaleString()} of ${preview.replacingSoon.skuCount.toLocaleString()} SKUs ordered · Qty ${preview.replacingSoon.qty.toLocaleString()} · ${preview.replacingSoon.cbm.toFixed(2)} CBM`,
          )}
          <div className="mt-1 space-y-1 break-keep text-[11px] leading-relaxed text-[#8a4b08]">
            <p>{pick(
              `${usualTarget} 대신 Replacing Soon에 등록된 ${registeredTarget}를 기준으로 발주 수량을 계산합니다.`,
              `Order quantities use ${registeredTarget} in Replacing Soon instead of ${usualTarget}.`,
            )}</p>
            <p>{applyMoq ? pick(
              "최소 주문 수량(MOQ)이나 발주 배수에 맞춰 수량을 늘리면 발주 후 재고일수(Inv. Life)가 목표보다 길어질 수 있습니다.",
              "Rounding up to meet the minimum order quantity (MOQ) or order multiple can raise Inv. Life above the target.",
            ) : pick(
              "발주 배수에 맞춰 수량을 늘리면 발주 후 재고일수(Inv. Life)가 목표보다 길어질 수 있습니다.",
              "Rounding up to the order multiple can raise Inv. Life above the target.",
            )}</p>
          </div>
        </div>
      ) : null}
      {preview.replacedSkuCount > 0 || preview.fixedCbm > 0.005 ? (
        <div className="rounded-md border border-[#D8D6CE] bg-white px-3 py-2 text-xs text-[#5A5750]">
          {preview.replacedSkuCount > 0 ? (
            <div>
              {pick(
                `이미 수량이 있는 ${preview.replacedSkuCount.toLocaleString()} SKU는 계산값으로 덮어씁니다${preview.clears.length > 0 ? ` (${preview.clears.length.toLocaleString()} SKU는 비움)` : ""}.`,
                `Existing quantities on ${preview.replacedSkuCount.toLocaleString()} SKUs are replaced by the calculation${preview.clears.length > 0 ? ` (${preview.clears.length.toLocaleString()} cleared)` : ""}.`,
              )}
            </div>
          ) : null}
          {preview.fixedCbm > 0.005 ? (
            <div>
              {pick(
                `계산 대상이 아닌 SKU의 기존 수량 ${preview.fixedCbm.toFixed(2)} CBM은 그대로 두고 용량에 포함합니다.`,
                `${preview.fixedCbm.toFixed(2)} CBM already planned on SKUs outside this calculation stays and counts toward capacity.`,
              )}
            </div>
          ) : null}
        </div>
      ) : null}
      {showRequired && trimmedCbm > 0.005 ? (
        <div className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900">
          {pick(
            `목표일수 기준 필요량은 ${preview.requiredCbm.toFixed(2)} CBM입니다. 용량에 맞추기 위해 모든 SKU의 목표일수를 약 ${Math.round(preview.targetScale * 100)}%로 낮췄습니다${fixedTargetDays != null ? ` (${formatTargetDays(fixedTargetDays)}일 → ${formatTargetDays(fixedTargetDays * preview.targetScale)}일)` : ""}. 낮춘 필요량이 MOQ의 절반 이상이면 MOQ로 발주하고, 그보다 적으면 제외합니다. 남는 용량은 판매량이 높은 SKU부터 채웁니다.`,
            `The target days call for ${preview.requiredCbm.toFixed(2)} CBM. To fit the container, every SKU's target days were lowered to about ${Math.round(preview.targetScale * 100)}%${fixedTargetDays != null ? ` (${formatTargetDays(fixedTargetDays)} → ${formatTargetDays(fixedTargetDays * preview.targetScale)} days)` : ""}. A lowered need of at least half the MOQ orders the MOQ; less is left out. Capacity still left goes to the highest sellers first.`,
          )}
        </div>
      ) : null}
      {preview.backordersOnly.skuCount > 0 ? (
        <div className="rounded-md border border-[#D8D6CE] bg-white px-3 py-2 text-xs text-[#5A5750]">
          <strong className="text-[#1A1917]">{pick("실제 백오더만 발주", "Genuine back orders only")}</strong>
          {" · "}
          {pick(
            `대상 ${preview.backordersOnly.skuCount.toLocaleString()} SKU 중 ${preview.backordersOnly.orderedSkuCount.toLocaleString()} SKU 발주 · 수량 ${preview.backordersOnly.qty.toLocaleString()}`,
            `${preview.backordersOnly.orderedSkuCount.toLocaleString()} of ${preview.backordersOnly.skuCount.toLocaleString()} SKUs ordered · Qty ${preview.backordersOnly.qty.toLocaleString()}`,
          )}
        </div>
      ) : null}
      <TargetResultPanel results={preview.results} />
      <ShortfallPanel shortfalls={preview.shortfalls} />
      {overCapacity ? (
        <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
          {pick(
            `컨테이너 용량을 ${preview.excessCbm.toFixed(2)} CBM 초과합니다.`,
            `Exceeds container capacity by ${preview.excessCbm.toFixed(2)} CBM.`,
          )}
        </div>
      ) : null}
    </div>
  );
}

function MetricPreview({ label, value, sub, warning = false }: { label: string; value: string; sub?: string; warning?: boolean }) {
  return (
    <div className="rounded-md border border-[#E2DFD8] bg-white px-2.5 py-2">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-[#7A766F]">{label}</div>
      <div className={`mt-1 font-mono text-sm font-bold ${warning ? "text-amber-700" : "text-[#1A1917]"}`}>{value}</div>
      {sub ? <div className="mt-0.5 font-mono text-[11px] text-[#7A766F]">{sub}</div> : null}
    </div>
  );
}

function FixedTargetDialog({
  open,
  containerName,
  targetDays,
  capacityMode,
  preview,
  onCapacityModeChange,
  rounding,
  onRoundingChange,
  scope,
  selectedSkuCount,
  onScopeChange,
  onOpenChange,
  onApply,
}: {
  open: boolean;
  containerName: string;
  targetDays: number;
  capacityMode: CapacityMode;
  preview: TargetOrderPreview;
  onCapacityModeChange: (mode: CapacityMode) => void;
  rounding: OrderRounding;
  onRoundingChange: (rounding: OrderRounding) => void;
  scope: "all" | "selected";
  /** Selected SKUs the calculation can plan; 0 leaves the choice out. */
  selectedSkuCount: number;
  onScopeChange: (scope: "all" | "selected") => void;
  onOpenChange: (open: boolean) => void;
  onApply: () => void;
}) {
  const { pick } = useI18n();
  const fieldClass = "h-7 rounded border border-[#D8D6CE] bg-white px-1.5 text-xs text-[#1A1917]";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent style={{ maxWidth: 640 }}>
        <DialogHeader>
          <DialogTitle>{pick("고정 목표 자동 발주 계산", "Fixed-target automatic order calculation")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <div className="text-xs text-[#7A766F]">
            {containerName ? `${containerName} - ` : ""}
            {pick(
              `${targetDays}일 고정 목표 재고일수를 기준으로 Con. Qty를 계산합니다.`,
              `Calculates Con. Qty using a fixed inventory target of ${targetDays} days.`,
            )}
          </div>
          <div className="space-y-2 rounded-lg border border-[#D8D6CE] bg-[#FAFAF7] p-3 text-xs text-[#2A2825]">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <label className="flex items-center gap-1.5">
                <strong>{pick("발주 배수", "Order multiple")}</strong>
                <select
                  className={fieldClass}
                  value={rounding.multiple == null ? "sku" : String(rounding.multiple)}
                  onChange={(event) => onRoundingChange({
                    ...rounding,
                    multiple: event.target.value === "sku" ? null : Number(event.target.value),
                  })}
                >
                  <option value="sku">{pick("SKU별 배수 (SKU Master)", "Each SKU's own (SKU Master)")}</option>
                  {ORDER_MULTIPLE_CHOICES.map((multiple) => (
                    <option key={multiple} value={multiple}>{pick(`${multiple}의 배수`, `Multiples of ${multiple}`)}</option>
                  ))}
                </select>
              </label>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={rounding.applyMoq}
                  onChange={(event) => onRoundingChange({ ...rounding, applyMoq: event.target.checked })}
                />
                <strong>{pick("MOQ 적용", "Apply MOQ")}</strong>
              </label>
              {selectedSkuCount > 0 ? (
                <label className="flex items-center gap-1.5">
                  <strong>{pick("대상 SKU", "SKUs")}</strong>
                  <select
                    className={fieldClass}
                    value={scope}
                    onChange={(event) => onScopeChange(event.target.value === "selected" ? "selected" : "all")}
                  >
                    <option value="all">{pick("화면의 모든 SKU", "Every SKU on the grid")}</option>
                    <option value="selected">
                      {pick(`선택한 SKU만 (${selectedSkuCount.toLocaleString()}개)`, `Selected SKUs only (${selectedSkuCount.toLocaleString()})`)}
                    </option>
                  </select>
                </label>
              ) : null}
            </div>
            <div className="text-[11px] text-[#7A766F]">
              {capacityMode === "fit"
                ? pick(
                  "용량에 맞춤을 고르면 목표일수가 낮아져, 발주 후 Inv. Life가 목표보다 짧을 수 있습니다.",
                  "Fit to capacity lowers the target days, so Inv. Life after the order can fall short of the target.",
                )
                : rounding.applyMoq
                ? pick(
                  "목표일수 이상이 되는 가장 작은 배수로 발주하고, MOQ보다 적으면 MOQ로 올립니다.",
                  "Orders the smallest multiple that reaches the target days, raised to the MOQ when it is less.",
                )
                : pick(
                  "목표일수 이상이 되는 가장 작은 배수로 발주합니다. MOQ보다 적은 수량도 그대로 발주합니다.",
                  "Orders the smallest multiple that reaches the target days, below the MOQ when the need is.",
                )}
              {scope === "selected" ? pick(
                " 선택하지 않은 SKU의 수량은 그대로 둡니다.",
                " Quantities on the SKUs not selected stay as they are.",
              ) : ""}
            </div>
          </div>
          <CapacityModePanel mode={capacityMode} onChange={onCapacityModeChange} preview={preview} fixedTargetDays={targetDays} applyMoq={rounding.applyMoq} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{pick("취소", "Cancel")}</Button>
          <Button onClick={onApply}>{pick("적용", "Apply")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Backfill3Dialog({
  open,
  containerName,
  groups,
  breakdown,
  tiersByGroup,
  onTierChange,
  onAddTier,
  onRemoveTier,
  capacityMode,
  preview,
  onCapacityModeChange,
  plans,
  saveFailed,
  onSavePlan,
  onDeletePlan,
  onLoadPlan,
  onOpenChange,
  onApply,
}: {
  open: boolean;
  containerName: string;
  groups: Array<{ group: TargetTierGroup; skuCount: number }>;
  breakdown: Partial<Record<TargetTierGroup, TargetGroupBreakdown>>;
  tiersByGroup: TargetTierSettings;
  onTierChange: (group: TargetTierGroup, index: number, patch: Partial<SalesTargetTier>) => void;
  onAddTier: (group: TargetTierGroup) => void;
  onRemoveTier: (group: TargetTierGroup, index: number) => void;
  capacityMode: CapacityMode;
  preview: TargetOrderPreview;
  onCapacityModeChange: (mode: CapacityMode) => void;
  plans: SavedTargetPlan[];
  saveFailed: boolean;
  onSavePlan: (name: string) => void;
  onDeletePlan: (name: string) => void;
  onLoadPlan: (name: string) => void;
  onOpenChange: (open: boolean) => void;
  onApply: () => void;
}) {
  const { pick } = useI18n();
  const [validationMessage, setValidationMessage] = useState("");
  const [selectedGroup, setSelectedGroup] = useState<TargetTierGroup | null>(null);
  const [selectedPlan, setSelectedPlan] = useState("");
  const activePlan = plans.some((plan) => plan.name === selectedPlan) ? selectedPlan : "";
  // Fit mode orders every SKU at this share of its target days.
  const appliedScale = capacityMode === "fit" ? preview.targetScale : 1;
  const activeGroup: TargetTierGroup = groups.some((item) => item.group === selectedGroup)
    ? (selectedGroup as TargetTierGroup)
    : groups[0]?.group ?? "other";
  const tiers = tiersByGroup[activeGroup];
  const groupBreakdown = breakdown[activeGroup];
  const sortedTiers = tiers
    .map((tier, originalIndex) => ({ ...tier, originalIndex }))
    .sort((a, b) => b.minSales - a.minSales);
  const lowestIndex = lowestTierIndex(tiers);
  const lowestTier = lowestIndex >= 0 ? tiers[lowestIndex] : null;
  const TIER_GRID = "1.2fr 84px 84px 78px 122px 32px";

  function handleApply() {
    for (const { group } of groups) {
      const error = validateSalesTargetTiers(tiersByGroup[group], pick);
      if (error) {
        setSelectedGroup(group);
        setValidationMessage(`[${targetTierGroupLabel(group, pick)}] ${error}`);
        return;
      }
    }

    setValidationMessage("");
    onApply();
  }

  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen) setValidationMessage("");
    onOpenChange(nextOpen);
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent style={{ maxWidth: 720, maxHeight: "92vh", overflowY: "auto" }}>
        <DialogHeader>
          <DialogTitle>{pick("자동 발주 목표일수", "Automatic order target days")}</DialogTitle>
        </DialogHeader>

        <div style={{ display: "flex", flexDirection: "column", gap: 12, padding: "8px 0" }}>
          <div style={{ fontSize: 12, color: "#7A766F" }}>
            {containerName ? `${containerName} - ` : ""}
            {pick("일평균 판매량 구간별 목표 재고일수를 설정합니다.", "Set target inventory days by average daily sales range.")}
          </div>
          <CapacityModePanel mode={capacityMode} onChange={onCapacityModeChange} preview={preview} />
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, fontSize: 12, color: "#5A5750" }}>
            <strong style={{ color: "#2A2825" }}>{pick("저장된 플랜", "Saved plans")}</strong>
            <select
              value={activePlan}
              aria-label={pick("저장된 플랜", "Saved plans")}
              onChange={(event) => {
                const name = event.target.value;
                setSelectedPlan(name);
                setValidationMessage("");
                if (name) onLoadPlan(name);
              }}
              style={{ height: 28, minWidth: 150, border: "1px solid #D8D6CE", borderRadius: 4, padding: "0 6px", fontSize: 12, background: "#fff" }}
            >
              <option value="">{plans.length > 0 ? pick("플랜 선택…", "Choose a plan…") : pick("저장된 플랜 없음", "No saved plans")}</option>
              {plans.map((plan) => <option key={plan.name} value={plan.name}>{plan.name}</option>)}
            </select>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                const name = window.prompt(
                  pick("플랜 이름을 입력하세요. 같은 이름이 있으면 덮어씁니다.", "Name this plan. An existing plan of the same name is replaced."),
                  activePlan,
                )?.trim();
                if (!name) return;
                onSavePlan(name);
                setSelectedPlan(name);
              }}
            >
              {pick("현재 값을 플랜으로 저장", "Save as plan")}
            </Button>
            {activePlan ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  if (!window.confirm(pick(`"${activePlan}" 플랜을 삭제할까요?`, `Delete the plan "${activePlan}"?`))) return;
                  onDeletePlan(activePlan);
                  setSelectedPlan("");
                }}
              >
                {pick("플랜 삭제", "Delete plan")}
              </Button>
            ) : null}
            <span style={{ color: saveFailed ? "#A31B1B" : "#7A766F" }}>
              {saveFailed
                ? pick("설정을 저장하지 못했습니다. 이 브라우저에만 남아 있습니다.", "Could not save. The values are kept in this browser only.")
                : pick("입력한 값은 자동으로 기억됩니다.", "The values you enter are remembered automatically.")}
            </span>
          </div>
          {groups.length > 1 ? (
            <div role="tablist" style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {groups.map(({ group, skuCount }) => {
                const active = group === activeGroup;
                return (
                  <button
                    key={group}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      setValidationMessage("");
                      setSelectedGroup(group);
                    }}
                    style={{
                      height: 30,
                      border: `1px solid ${active ? "#1A1917" : "#D8D6CE"}`,
                      borderRadius: 999,
                      background: active ? "#1A1917" : "#fff",
                      color: active ? "#fff" : "#2A2825",
                      padding: "0 12px",
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: "pointer",
                    }}
                  >
                    {targetTierGroupLabel(group, pick)}
                    <span style={{ marginLeft: 6, fontWeight: 500, opacity: 0.7 }}>{skuCount.toLocaleString()}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
          {groupBreakdown ? (
            <div style={{ fontSize: 12, color: "#5A5750" }}>
              <strong style={{ color: "#1A1917" }}>{targetTierGroupLabel(activeGroup, pick)}</strong>
              {" · "}
              {pick(
                `대상 ${groupBreakdown.total.skuCount.toLocaleString()} SKU 중 ${groupBreakdown.total.orderedSkuCount.toLocaleString()} SKU 발주`,
                `${groupBreakdown.total.orderedSkuCount.toLocaleString()} of ${groupBreakdown.total.skuCount.toLocaleString()} SKUs ordered`,
              )}
              {" · "}
              {pick(`수량 ${groupBreakdown.total.qty.toLocaleString()}`, `Qty ${groupBreakdown.total.qty.toLocaleString()}`)}
              {" · "}
              <strong style={{ color: "#1A1917" }}>{groupBreakdown.total.cbm.toFixed(2)} CBM</strong>
            </div>
          ) : null}
          <div style={{ display: "grid", gridTemplateColumns: TIER_GRID, gap: 8, fontSize: 12, fontWeight: 700, color: "#5A5750" }}>
            <span>{pick("판매량 구간", "Sales range")}</span>
            <span>{pick("최소 판매량", "Minimum sales")}</span>
            <span>{pick("목표일수", "Target days")}</span>
            <span title={pick("이번 계산에 실제로 적용되는 목표일수", "The target days this calculation actually orders to")}>{pick("적용일수", "Applied days")}</span>
            <span>{pick("SKU / CBM", "SKUs / CBM")}</span>
            <span />
          </div>
          {sortedTiers.map((tier, index) => {
            const upperSales = index === 0 ? null : sortedTiers[index - 1].minSales;
            const rangeLabel = salesRangeLabel(tier.minSales, upperSales, pick);
            const tierStats = groupBreakdown?.tiers[tier.originalIndex] ?? emptyBreakdownCell();
            const backordersOnly = tier.originalIndex === lowestIndex && tier.backordersOnly === true;
            const appliedDays = tier.targetDays * appliedScale;
            const lowered = !backordersOnly && appliedScale < 0.995 && tier.targetDays > 0;

            return (
            <div key={tier.originalIndex} style={{ display: "grid", gridTemplateColumns: TIER_GRID, gap: 8, alignItems: "center" }}>
              <div
                style={{
                  minHeight: 32,
                  display: "flex",
                  alignItems: "center",
                  border: "1px solid #E6E2D9",
                  borderRadius: 4,
                  background: "#FAFAF7",
                  padding: "4px 10px",
                  fontSize: 13,
                  fontWeight: 700,
                  color: "#2A2825",
                }}
              >
                {rangeLabel}
              </div>
              <DraftNumberInput
                value={tier.minSales}
                step="any"
                aria-label={pick(`${rangeLabel} 최소 판매량`, `Minimum sales, ${rangeLabel}`)}
                onCommit={(minSales) => {
                  setValidationMessage("");
                  onTierChange(activeGroup, tier.originalIndex, { minSales });
                }}
                style={{ height: 32, minWidth: 0, border: "1px solid #D8D6CE", borderRadius: 4, padding: "4px 8px", fontSize: 13 }}
              />
              <DraftNumberInput
                value={tier.targetDays}
                max={MAX_TARGET_DAYS}
                disabled={backordersOnly}
                aria-label={pick(`${rangeLabel} 목표일수`, `Target days, ${rangeLabel}`)}
                onCommit={(targetDays) => {
                  setValidationMessage("");
                  onTierChange(activeGroup, tier.originalIndex, { targetDays });
                }}
                style={{
                  height: 32, minWidth: 0, border: "1px solid #D8D6CE", borderRadius: 4, padding: "4px 8px", fontSize: 13,
                  background: backordersOnly ? "#F5F4EF" : "#fff", color: backordersOnly ? "#A8A49E" : undefined,
                }}
              />
              <div
                title={lowered
                  ? pick(
                    `용량에 맞추느라 ${formatTargetDays(tier.targetDays)}일의 약 ${Math.round(appliedScale * 100)}%로 낮췄습니다.`,
                    `Lowered to about ${Math.round(appliedScale * 100)}% of ${formatTargetDays(tier.targetDays)} days to fit the container.`,
                  )
                  : undefined}
                style={{ fontSize: 12, lineHeight: 1.3, fontVariantNumeric: "tabular-nums", color: lowered ? "#1D4ED8" : "#2A2825" }}
              >
                <div style={{ fontWeight: 700 }}>
                  {backordersOnly
                    ? pick("백오더만", "Back orders")
                    : pick(`${formatTargetDays(appliedDays)}일`, `${formatTargetDays(appliedDays)} days`)}
                </div>
                {lowered ? <div>{Math.round(appliedScale * 100)}%</div> : null}
              </div>
              <div
                title={pick(
                  `이 구간 SKU ${tierStats.skuCount}개 중 ${tierStats.orderedSkuCount}개 발주, 수량 ${tierStats.qty.toLocaleString()}`,
                  `${tierStats.orderedSkuCount} of ${tierStats.skuCount} SKUs in this range ordered, qty ${tierStats.qty.toLocaleString()}`,
                )}
                style={{
                  fontSize: 12,
                  lineHeight: 1.3,
                  color: tierStats.skuCount === 0 ? "#A8A49E" : "#2A2825",
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                <div style={{ fontWeight: 700 }}>
                  {tierStats.skuCount === 0
                    ? pick("해당 SKU 없음", "No SKUs")
                    : pick(`${tierStats.skuCount.toLocaleString()} SKU`, `${tierStats.skuCount.toLocaleString()} SKUs`)}
                </div>
                {tierStats.skuCount > 0 ? (
                  <div style={{ color: "#7A766F" }}>{tierStats.cbm.toFixed(2)} CBM</div>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => {
                  setValidationMessage("");
                  onRemoveTier(activeGroup, tier.originalIndex);
                }}
                disabled={tiers.length <= 1}
                title={pick("구간 삭제", "Remove range")}
                style={{
                  height: 32,
                  border: "1px solid #D8D6CE",
                  borderRadius: 4,
                  background: tiers.length <= 1 ? "#F5F4EF" : "#fff",
                  color: tiers.length <= 1 ? "#A8A49E" : "#C42020",
                  cursor: tiers.length <= 1 ? "default" : "pointer",
                  fontSize: 16,
                  lineHeight: "16px",
                }}
              >
                ×
              </button>
            </div>
            );
          })}
          {lowestTier ? (
            <label style={{ display: "flex", alignItems: "flex-start", gap: 8, border: "1px solid #E6E2D9", borderRadius: 6, background: "#FAFAF7", padding: "8px 10px", fontSize: 12, color: "#5A5750", cursor: "pointer" }}>
              <input
                type="checkbox"
                checked={lowestTier.backordersOnly === true}
                onChange={(event) => {
                  setValidationMessage("");
                  onTierChange(activeGroup, lowestIndex, { backordersOnly: event.target.checked });
                }}
                style={{ marginTop: 2 }}
              />
              <span>
                <strong style={{ display: "block", color: "#1A1917" }}>
                  {pick(
                    `가장 낮은 구간(${salesRangeLabel(lowestTier.minSales, sortedTiers.length > 1 ? sortedTiers[sortedTiers.length - 2].minSales : null, pick)})은 실제 백오더만 발주`,
                    `Genuine back orders only for the lowest range (${salesRangeLabel(lowestTier.minSales, sortedTiers.length > 1 ? sortedTiers[sortedTiers.length - 2].minSales : null, pick)})`,
                  )}
                </strong>
                {pick(
                  "Back 열의 백오더 중 앞선 컨테이너로 채워지지 않은 수량만 발주합니다. 예상 판매로 쌓인 백오더는 제외하고, 실제 백오더가 없는 SKU는 재고일수가 0이어도 발주하지 않습니다. 목표일수를 0으로 두고 이 옵션을 끄면 예상 판매로 쌓인 백오더까지 발주합니다.",
                  "Orders only the Back column's quantity that earlier containers do not cover. Back orders built up from estimated sales are left out, and a SKU with no genuine back order is not ordered even at 0 inventory life. With this off, a target of 0 days orders the estimated back orders as well.",
                )}
              </span>
            </label>
          ) : null}
          <div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setValidationMessage("");
                onAddTier(activeGroup);
              }}
            >
              {pick("구간 추가", "Add range")}
            </Button>
          </div>
          {validationMessage ? (
            <div
              role="alert"
              style={{
                border: "1px solid #F0B8B8",
                borderRadius: 6,
                background: "#FFF5F5",
                color: "#A31B1B",
                padding: "8px 10px",
                fontSize: 12,
                lineHeight: 1.5,
              }}
            >
              {validationMessage}
            </div>
          ) : null}
          <div style={{ fontSize: 12, color: "#7A766F" }}>
            {pick(
              "최소 판매량이 높은 구간부터 적용됩니다. 가장 낮은 구간은 최소 판매량을 0으로 두면 됩니다.",
              "Ranges are applied from the highest minimum sales value. Set minimum sales to 0 for the lowest range.",
            )}
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)}>
            {pick("취소", "Cancel")}
          </Button>
          <Button onClick={handleApply}>
            {pick("적용", "Apply")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type EtaPickerAnchor = { left: number; top: number; width: number; height: number };

function EtaDatePickerPortal({
  label,
  value,
  anchor,
  onChange,
  onClose,
}: {
  label: string;
  value: string;
  anchor: EtaPickerAnchor;
  onChange: (value: string) => void;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus({ preventScroll: true });
      try {
        input.showPicker();
      } catch {
        // The input remains focused and editable when a browser blocks showPicker().
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-[9998]"
        onPointerDown={(event) => {
          event.preventDefault();
          onClose();
        }}
      />
      <input
        ref={inputRef}
        type="date"
        aria-label={label}
        defaultValue={value}
        onChange={(event) => {
          if (event.target.value) onChange(event.target.value);
          onClose();
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
          event.stopPropagation();
        }}
        style={{
          position: "fixed",
          left: anchor.left,
          top: anchor.top,
          width: anchor.width,
          height: anchor.height,
          zIndex: 9999,
          colorScheme: "dark",
        }}
        className="rounded border border-white/30 bg-[#4b2728] px-2 text-[11px] font-semibold text-white outline-none ring-2 ring-blue-400"
      />
    </>,
    document.body,
  );
}

function ContainerGroupHeader(
  props: IHeaderGroupParams & {
    palette: ReturnType<typeof defaultContainerHeaderPalette>;
    onUnpin: () => void;
    eta: string;
    baseline: boolean;
    editable: boolean;
    qtyEditable: boolean;
    status?: string;
    /** Workbench's own status, shown in place of DP's step when known. */
    workbenchStatus?: string | null;
    totalColumns: ContainerTotalColumn[];
    onEtaEditRequest: (anchor: EtaPickerAnchor) => void;
    onAutoFill?: () => void;
    onAutoFill2?: (days: number) => void;
    onAutoFill3?: () => void;
    onSave?: () => void;
    onReset?: () => void;
    onOpenInContainerPlanning?: () => void;
    autoFilling?: boolean;
    autoFilling2?: boolean;
    autoFilling3?: boolean;
    saving?: boolean;
    dirty?: boolean;
    selectionId: string;
    isSelected: () => boolean;
    subscribeSelection: (listener: () => void) => () => void;
    onSelect: (columnId: string, modifiers: SelectionModifiers) => void;
    onRename: (columnId: string, name: string) => void;
    onRightClick?: (x: number, y: number) => void;
    shouldPreserveContextSelection: () => boolean;
  },
) {
  const [targetDays, setTargetDays] = useState(90);
  const { pick } = useI18n();
  const [nameEditorAnchor, setNameEditorAnchor] = useState<HeaderEditorAnchor | null>(null);
  const [liveColumnWidths, setLiveColumnWidths] = useState<Record<string, number>>({});
  const [liveColumnOrder, setLiveColumnOrder] = useState<string[]>(() => props.totalColumns.map((column) => column.columnId));
  const [showContainerControls, setShowContainerControls] = useState(true);
  const [, setSelectionVersion] = useState(0);
  const subscribeSelection = props.subscribeSelection;
  useEffect(
    () => subscribeSelection(() => setSelectionVersion((version) => version + 1)),
    [subscribeSelection],
  );
  const selected = props.isSelected();

  // AG Grid keeps its normal header, pinned row and body cells aligned while
  // the resize handle is moving. The totals strip is custom React content,
  // however, so prop-based widths only refresh after the saved settings make
  // a round trip through the dashboard. Read the displayed AG columns instead
  // so the custom strip follows the exact same live width during the drag.
  useEffect(() => {
    const columnIds = new Set(props.totalColumns.map((column) => column.columnId));
    const syncLayout = () => {
      const next: Record<string, number> = {};
      for (const column of props.totalColumns) {
        next[column.columnId] = props.api.getColumn(column.columnId)?.getActualWidth() ?? column.width;
      }
      setLiveColumnWidths((current) => {
        const keys = Object.keys(next);
        if (keys.length === Object.keys(current).length && keys.every((key) => current[key] === next[key])) {
          return current;
        }
        return next;
      });
      // A formula column can split one container into multiple displayed groups.
      // Keep controls on the widest fragment and totals local to each fragment.
      const fragments = new Map<object, number>();
      for (const column of props.api.getAllDisplayedColumns()) {
        if (column.isPinnedLeft() || !columnIds.has(column.getColId())) continue;
        const group = column.getParent();
        if (group) fragments.set(group, (fragments.get(group) ?? 0) + column.getActualWidth());
      }
      const primaryGroup = [...fragments].sort((a, b) => b[1] - a[1])[0]?.[0];
      setShowContainerControls(!primaryGroup || primaryGroup === props.columnGroup);
      const displayedOrder = props.columnGroup.getDisplayedLeafColumns()
        .map((column) => column.getColId())
        .filter((columnId) => columnIds.has(columnId));
      const nextOrder = displayedOrder;
      setLiveColumnOrder((current) => (
        current.length === nextOrder.length && current.every((columnId, index) => columnId === nextOrder[index])
          ? current
          : nextOrder
      ));
    };
    const handleColumnResized = (event: ColumnResizedEvent<DemandRow>) => {
      if (event.column && !columnIds.has(event.column.getColId())) return;
      syncLayout();
    };

    syncLayout();
    props.api.addEventListener("columnResized", handleColumnResized);
    props.api.addEventListener("columnMoved", syncLayout);
    props.api.addEventListener("displayedColumnsChanged", syncLayout);
    return () => {
      props.api.removeEventListener("columnResized", handleColumnResized);
      props.api.removeEventListener("columnMoved", syncLayout);
      props.api.removeEventListener("displayedColumnsChanged", syncLayout);
    };
  }, [props.api, props.columnGroup, props.totalColumns]);
  const orderedTotalColumns = useMemo(() => {
    const byId = new Map(props.totalColumns.map((column) => [column.columnId, column]));
    return liveColumnOrder
      .map((columnId) => byId.get(columnId))
      .filter((column): column is ContainerTotalColumn => Boolean(column));
  }, [liveColumnOrder, props.totalColumns]);
  const { fill, statusColor, totalColor } = props.palette;
  const light = readableTextColor(fill) !== "#fff";
  const statusLabel =
    workbenchStatusWord(props.workbenchStatus) ??
    (props.status === "shipped"          ? "Shipped" :
     props.status === "packing_received" ? "Final" :
     props.status === "draft"            ? "Draft" : null);

  // AG splits the header at the pin boundary. Keep ETA and quantity actions
  // on the scrolling fragment and identify the source above the pinned cells.
  if (props.columnGroup.getPinned() === "left") {
    const unpin = pick(`${props.displayName} 참조 열 고정 해제`, `Unpin references for ${props.displayName}`);
    return (
      <button
        type="button"
        aria-label={unpin}
        title={`${unpin} · ETA ${props.eta}`}
        onMouseDown={event => event.stopPropagation()}
        onClick={event => { event.stopPropagation(); props.onUnpin(); }}
        className="group flex h-full w-full flex-col items-center justify-center gap-0.5 overflow-hidden pt-[20px] text-[11px] font-semibold hover:bg-white/10"
      >
        <span className="flex w-full items-center justify-center gap-1">
          <Pin size={11} className="shrink-0 group-hover:hidden" style={{ color: statusColor }} />
          <PinOff size={11} className="hidden shrink-0 group-hover:block" />
          <span className="truncate">{props.displayName}</span>
        </span>
        <span className="text-[10px] font-medium">{props.eta}</span>
      </button>
    );
  }

  if (nameEditorAnchor) {
    return (
      <WideHeaderNameEditor
        name={props.displayName}
        anchor={nameEditorAnchor}
        onSave={(name) => {
          props.onRename(props.selectionId, name);
          setNameEditorAnchor(null);
        }}
        onCancel={() => setNameEditorAnchor(null)}
      />
    );
  }

  return (
    <div
      className="flex w-full flex-col overflow-hidden whitespace-nowrap text-[11px]"
      style={{
        boxShadow: selected ? "inset 0 0 0 1px #60A5FA" : undefined,
        boxSizing: "border-box",
        height: "100%",
        marginLeft: -8,
        marginRight: -8,
        paddingTop: 22,
        width: "calc(100% + 16px)",
      }}
      onContextMenu={props.onRightClick ? (event) => {
        event.preventDefault();
        event.stopPropagation();
        const preserveSelection = event.ctrlKey || event.metaKey || event.shiftKey
          || props.shouldPreserveContextSelection();
        if (!preserveSelection) {
          props.onSelect(props.selectionId, { toggle: false, range: false, replace: true });
        }
        props.onRightClick?.(event.clientX, event.clientY);
      } : undefined}
    >
      <div
        className={`flex min-h-[26px] flex-none items-center justify-center gap-1 overflow-hidden px-1 ${showContainerControls ? "" : "invisible"}`}
        onClick={(event) => {
          props.onSelect(props.selectionId, {
            toggle: event.ctrlKey || event.metaKey,
            range: event.shiftKey,
          });
        }}
      >
        <span
          role="button"
          tabIndex={0}
          aria-pressed={selected}
          className="max-w-full truncate font-bold"
          title="Drag to move this container and all of its columns. Double-click to rename."
          onClick={(event) => {
            event.stopPropagation();
            props.onSelect(props.selectionId, {
              toggle: event.ctrlKey || event.metaKey,
              range: event.shiftKey,
            });
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            event.stopPropagation();
            props.onSelect(props.selectionId, {
              toggle: event.ctrlKey || event.metaKey,
              range: event.shiftKey,
            });
          }}
          onDoubleClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            setNameEditorAnchor({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
          }}
          style={{ cursor: "grab" }}
        >
          {selected ? "✓ " : ""}
          {props.displayName}
        </span>
        {props.onOpenInContainerPlanning && !props.baseline && (
          <button
            type="button"
            aria-label={`Open ${props.displayName} details`}
            title="Open container details"
            onClick={(event) => {
              event.stopPropagation();
              props.onOpenInContainerPlanning?.();
            }}
            className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border-0 p-0 ${light ? "bg-black/10 hover:bg-black/20" : "bg-white/10 hover:bg-white/20"}`}
          >
            <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
          </button>
        )}
        {statusLabel && (
          <span className="shrink-0 rounded px-1 py-0.5 text-[10px] font-bold uppercase tracking-wide" style={{ color: statusColor }}>
            {statusLabel}
          </span>
        )}
        {props.baseline ? null : (
          <>
            <span>| ETA</span>
            <label className="flex items-center gap-1">
              <input
                type="date"
                value={props.eta}
                disabled={!props.editable}
                readOnly
                onPointerDown={(event) => {
                  if (!props.editable) return;
                  event.preventDefault();
                  event.stopPropagation();
                  const rect = event.currentTarget.getBoundingClientRect();
                  props.onEtaEditRequest({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
                }}
                onClick={(event) => event.stopPropagation()}
                onMouseDown={(event) => event.stopPropagation()}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (!props.editable || (event.key !== "Enter" && event.key !== " ")) return;
                  event.preventDefault();
                  const rect = event.currentTarget.getBoundingClientRect();
                  props.onEtaEditRequest({ left: rect.left, top: rect.top, width: rect.width, height: rect.height });
                }}
                onKeyUp={(event) => event.stopPropagation()}
                style={{ colorScheme: light ? "light" : "dark" }}
                className={`h-[24px] w-[108px] rounded border px-2 text-[11px] font-semibold disabled:cursor-not-allowed ${light ? "border-stone-700/40 bg-white/60 text-stone-900" : "border-white/40 bg-transparent text-white"}`}
              />
            </label>
            <DraftNumberInput
              value={targetDays}
              max={MAX_TARGET_DAYS}
              disabled={!props.qtyEditable}
              onCommit={setTargetDays}
              title="목표 INV Life (일)"
              style={{ colorScheme: light ? "light" : "dark" }}
              className={`w-[52px] rounded border px-1.5 py-1 text-center text-[11px] font-bold ${light ? "border-stone-700/40 bg-white/60 text-stone-900" : "border-blue-400/50 bg-blue-900/30 text-white"}`}
              onClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
              onKeyUp={(e) => e.stopPropagation()}
            />
            <button
              onClick={(event) => {
                event.stopPropagation();
                props.onAutoFill2?.(targetDays);
              }}
              disabled={!props.qtyEditable || props.autoFilling2}
              title={`Con qty 고정 목표 계산 (${targetDays}일 INV Life)`}
              aria-label={`Calculate automatic order for a fixed ${targetDays}-day inventory target`}
              className="inline-flex items-center justify-center rounded px-2.5 py-1.5 bg-blue-500/30 hover:bg-blue-500/50 disabled:opacity-40 cursor-pointer"
            >
              {props.autoFilling2 ? "..." : <CalendarDays className="h-4 w-4" aria-hidden="true" />}
            </button>
<button
              onClick={(event) => {
                event.stopPropagation();
                props.onAutoFill3?.();
              }}
              disabled={!props.qtyEditable || props.autoFilling3}
              title="Con qty 세일즈 구간별 목표 계산"
              aria-label="판매량 구간별 자동 발주 계산"
              className="inline-flex items-center justify-center rounded px-2.5 py-1.5 bg-emerald-500/30 hover:bg-emerald-500/50 disabled:opacity-40 cursor-pointer"
            >
              {props.autoFilling3 ? "..." : <ChartColumn className="h-4 w-4" aria-hidden="true" />}
            </button>
            {props.qtyEditable && props.dirty && (
              <>
                <button
                  onClick={(event) => {
                    event.stopPropagation();
                    props.onReset?.();
                  }}
                  title="DB 원래 값으로 초기화"
                  className="rounded px-3 py-1.5 text-[15px] bg-red-500/70 hover:bg-red-500 cursor-pointer"
                >
                  ↺
                </button>
                <button
                  onClick={(event) => {
                    event.stopPropagation();
                    props.onSave?.();
                  }}
                  disabled={props.saving}
                  title="DB에 저장"
                  className="rounded px-3 py-1.5 text-[15px] bg-green-600/70 hover:bg-green-600 disabled:opacity-40 cursor-pointer"
                >
                  {props.saving ? "…" : "💾"}
                </button>
              </>
            )}
          </>
        )}
      </div>
      {props.baseline ? null : (
        <div className="flex w-full text-[12px] leading-tight font-extrabold" style={{ color: totalColor }}>
          {orderedTotalColumns.map((column) => {
            const totalLabel = column.total === undefined
              ? ""
              : column.id === "ccbm"
                ? column.total.toFixed(1)
                : Math.round(column.total).toLocaleString();
            return (
              <span
                key={column.id}
                data-summary-column-id={column.columnId}
                title={totalLabel ? `Total: ${totalLabel}` : undefined}
                className="shrink-0 overflow-visible whitespace-nowrap text-center text-[12px] font-bold"
                style={{
                  width: liveColumnWidths[column.columnId] ?? column.width,
                }}
              >
                {totalLabel}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

// Memoized: the dashboard above re-renders on every cell selection (toolbar
// colour and format state), and none of that is the grid's business. Every
// prop it is handed has to keep its identity across such a render.
export const AgDemandPlanningGrid = memo(AgDemandPlanningGridImpl);

function AgDemandPlanningGridImpl({
  pinnedContainerColumns,
  onPinnedContainerColumnsChange,
  formulaToolbarTarget,
  formulaConfig: storedFormulaConfig,
  onFormulaConfigChange,
  formulaEditingEnabled,
  data,
  loading,
  categoryFilter,
  salesStatusFilter,
  floorMatTypeFilter,
  urgencyFilter,
  search,
  skuPartFilters,
  onFilteredRowsChange,
  onLoadContainerDetails,
  containerDetailsLoading,
  containerDetailsLoaded,
  groupVis,
  columnVis,
  showZeroSales,
  freezeUntil,
  columnWidths,
  onColumnWidthsChange,
  columnFilterMenuSize = DEFAULT_COLUMN_FILTER_MENU_SIZE,
  onColumnFilterMenuSizeChange,
  rowHeight = DEFAULT_ROW_HEIGHT,
  rowHeights = {},
  onRowHeightsChange,
  headerHeight = DEFAULT_HEADER_HEIGHT,
  onHeaderHeightChange,
  columnFilters: storedColumnFilters = EMPTY_COLUMN_FILTERS,
  onColumnFiltersChange,
  sort: storedSort = null,
  onSortChange,
  onColumnFilterCountChange,
  columnOrder = [],
  onColumnOrderChange,
  onColumnDisplayOrderChange,
  onContainerEtaChange,
  seasonalFactors,
  columnColors = {},
  cellColors = {},
  columnTextFormats = {},
  cellTextFormats = {},
  conditionalFormatRules = [],
  onFormatHistoryRecorderReady,
  onViewHistoryRecorderReady,
  onApplyViewStatePatch,
  onApplyFormatHistoryChanges,
  skuCellNotes = {},
  skuWorkNotes = {},
  skuWorkNotes2 = {},
  skuWorkNotes3 = {},
  canEditSkuNotes = false,
  canEditPlanning = false,
  canCreatePlanning = false,
  onSkuCellNoteChange,
  onSkuWorkNoteChange,
  onAgCellSelected,
  onCellSelectionChange,
  selectedColumnIds = [],
  onColumnHeaderSelect,
  selectedFullColumnIds = [],
  onFullColumnSelect,
  columnHeaderNames = {},
  onColumnHeaderRename,
  onExportReady,
  onEditActionsReady,
  gradient = [],
  gradientSC = [],
  hiddenContainers = new Set<string>(),
  hiddenBases = new Set<string>(),
  hiddenContainerColumns = new Set<string>(),
  salesWindowWeights = DEFAULT_SALES_WINDOW_WEIGHTS,
  onHideColumn,
  onHideColumns,
  onHideContainer,
  onToggleContainerColumns,
  scenario = null,
  scenarioOverlay = null,
}: DemandPlanningGridProps & {
  pinnedContainerColumns?: string[];
  onPinnedContainerColumnsChange?: (pins: string[]) => void;
  formulaToolbarTarget?: HTMLElement | null;
  formulaConfig: FormulaConfig;
  onFormulaConfigChange: (config: FormulaConfig) => void;
  formulaEditingEnabled: boolean;
  onColumnDisplayOrderChange?: (order: string[]) => void;
}) {
  const { pick } = useI18n();
  // Every cell holds its own formula. Configs saved before that kept one formula
  // per column; those are copied into the cells once and the change is saved.
  const formulaSkus = useMemo(() => data.rows.map((row) => row.sku), [data.rows]);
  const formulaConfig = useMemo(() => materializeDefaultFormulas(storedFormulaConfig, formulaSkus), [storedFormulaConfig, formulaSkus]);
  useEffect(() => {
    if (formulaEditingEnabled && formulaConfig !== storedFormulaConfig) onFormulaConfigChange(formulaConfig);
  }, [formulaConfig, storedFormulaConfig, formulaEditingEnabled, onFormulaConfigChange]);
  const formulaBarRef = useRef<FormulaBarHandle>(null);
  const [formulaPanelOpen, setFormulaPanelOpen] = useState(false);
  const formulaReferenceClickRef = useRef(false);
  const gridRef = useRef<AgGridReact<DemandRow>>(null);
  const conditionalFormatRulesRef = useRef(conditionalFormatRules);
  conditionalFormatRulesRef.current = conditionalFormatRules;
  // The grid-wide height and the per-row overrides are read from refs by
  // getRowHeight and by the drag handle, so neither the grid callbacks nor the
  // column definitions have to be rebuilt when either changes.
  const rowHeightRef = useRef(rowHeight);
  const rowHeightsRef = useRef<RowHeights>(rowHeights);
  const onRowHeightsChangeRef = useRef(onRowHeightsChange);
  // The header-resize handle reads both through refs — see getHeaderHeight in
  // the header params for why a plain value would be expensive here.
  const headerHeightRef = useRef(headerHeight);
  headerHeightRef.current = headerHeight;
  const onHeaderHeightChangeRef = useRef(onHeaderHeightChange);
  useEffect(() => {
    onHeaderHeightChangeRef.current = onHeaderHeightChange;
  }, [onHeaderHeightChange]);
  useEffect(() => {
    onRowHeightsChangeRef.current = onRowHeightsChange;
  }, [onRowHeightsChange]);
  useEffect(() => {
    rowHeightRef.current = rowHeight;
    rowHeightsRef.current = rowHeights;
    // Neither the rowHeight option nor a changed override map moves rows that
    // are already laid out; resetRowHeights() is what re-runs getRowHeight.
    const api = gridRef.current?.api;
    if (api && !api.isDestroyed()) api.resetRowHeights();
  }, [rowHeight, rowHeights]);
  // Set while a row-height drag is in flight, so the pointerdown that starts it
  // does not also start AG's cell-range selection: pointerdown fires first, and
  // AG's own mousedown listener sits on the cell, where a React
  // stopPropagation cannot reach it.
  const rowResizeActiveRef = useRef(false);
  /** Sheets' rule: a boundary inside the selection resizes the whole
   *  selection, one outside it resizes only its own row. The rows come from the
   *  cell selection — any row with a selected cell counts. */
  const selectedRowResizeTargets = useCallback((sku: string) => {
    const selectedRows = new Set<string>();
    for (const key of selectedCellsRef.current) {
      const separator = key.indexOf("::");
      selectedRows.add(separator === -1 ? key : key.slice(0, separator));
    }
    return selectedRows.size > 1 && selectedRows.has(sku) ? [...selectedRows] : [sku];
  }, []);
  const getRowHeight = useCallback((params: { data?: DemandRow }) => (
    (params.data ? rowHeightsRef.current[params.data.sku] : undefined) ?? rowHeightRef.current
  ), []);
  const gridHostRef = useRef<HTMLDivElement>(null);
  const dragCellAnchorRef = useRef<DragCellAnchor | null>(null);
  const dragMovedRef = useRef(false);
  const selectedCellsRef = useRef<Set<string>>(new Set());
  const formulaDependencyRefs = useRef<Map<string, number>>(new Map());
  const activeSelectedCellRef = useRef<{ rowId: string; columnId: string } | null>(null);
  // AG Grid delivers mouse events asynchronously. Once a quantity click has
  // selected its cell, a delayed callback must not undo a subsequent Enter.
  const handledQtyClickTimeRef = useRef(-1);
  const cellSelectionAnchorRef = useRef<DragCellAnchor | null>(null);
  const lastHeaderSelectionRef = useRef<string | null>(null);
  const lastFullColumnSelectionRef = useRef<string | null>(null);
  const selectedColumnIdsRef = useRef(new Set(selectedColumnIds));
  const selectedFullColumnIdsRef = useRef(new Set(selectedFullColumnIds));
  const selectionListenersRef = useRef(new Set<() => void>());
  const dragSelectionFrameRef = useRef<number | null>(null);
  const pendingDragSelectionRef = useRef<SelectedAgCell[] | null>(null);
  const columnDragAutoScrollRef = useRef({ active: false, clientX: 0, clientY: 0, frame: null as number | null });
  // Mouseup stops auto-scroll in window capture, before AG finishes its drop.
  // Keep the column drag transaction alive until AG's dragStopped event.
  const columnDragRef = useRef({ active: false, movedContainers: false });
  const columnDragAutoScrollTickRef = useRef<() => void>(() => {});
  const publishColumnDisplayOrder = useCallback((api: GridApi<DemandRow>) => {
    if (!onColumnDisplayOrderChange) return;
    const displayed = api.getAllDisplayedColumns().map((column) => column.getColId());
    const visible = new Set(displayed);
    let index = 0;
    onColumnDisplayOrderChange(api.getAllGridColumns().map((column) => {
      const id = column.getColId();
      return visible.has(id) ? displayed[index++] : id;
    }));
  }, [onColumnDisplayOrderChange]);
  const appliedColumnStructureRef = useRef<string | null>(null);
  const columnWidthsRef = useRef(columnWidths);
  const columnTextFormatsRef = useRef(columnTextFormats);
  const cellColorsRef = useRef(cellColors);
  const cellTextFormatsRef = useRef(cellTextFormats);
  const sheetClipboardRef = useRef<SheetClipboardPayload | null>(null);
  const [etaOverrides, setEtaOverrides] = useState<Map<number, string>>(new Map());
  const [etaEditor, setEtaEditor] = useState<{
    container: ContainerMeta;
    anchor: EtaPickerAnchor;
  } | null>(null);
  const [qtyOverrides, setQtyOverrides] = useState<Map<string, QtyOverride>>(new Map());
  const qtyOverridesRef = useRef(qtyOverrides);
  const lastChainedQtyOverridesRef = useRef(qtyOverrides);
  // Read inside the persistence queue, which must see the tab that was active
  // when the edit was made rather than rebuild every save callback on a switch.
  const scenarioRef = useRef(scenario);
  scenarioRef.current = scenario;
  const clearingSelectedEditableCellsRef = useRef(false);
  const sheetUndoStackRef = useRef<SheetHistoryEntry[]>([]);
  const sheetRedoStackRef = useRef<SheetHistoryEntry[]>([]);
  const sheetHistoryBusyRef = useRef(false);
  // Each per-tab, per-cell queue passes the last confirmed value to the next
  // save. The previous value on screen may itself still be waiting to save.
  const qtyPersistenceQueueRef = useRef<Map<string, Promise<QtyOverride | undefined>>>(new Map());
  const qtyServerItemIdsRef = useRef<Map<string, number>>(new Map());
  const [chainMap, setChainMap] = useState<Map<string, Map<string, ChainDerived>>>(new Map());
  const chainMapRef = useRef(chainMap);
  const qtyRenderSyncTimerRef = useRef<number | null>(null);
  const [chainReadyAfterLoad, setChainReadyAfterLoad] = useState(true);
  // Nothing sets it since the CBM cell stopped being editable (CBM is Workbench's).
  const [cbmOverrides] = useState<Map<string, number>>(new Map());
  const [rowOverrides, setRowOverrides] = useState<Map<string, Partial<DemandRow>>>(new Map());
  // Pressing Apply in a column's filter menu judges the rows again, also when
  // the filter itself did not change. See `filterDecisions`.
  const [filterApplyCount, setFilterApplyCount] = useState(0);
  // The rows and container details the chain was last computed over in full.
  // Until it matches what is on screen, Inv. Life and the other chain figures
  // are the previous load's, and a filter on them must not be judged yet.
  const [chainComputedFor, setChainComputedFor] = useState<{ rows: DemandRow[]; detailsLoaded: boolean } | null>(null);
  const [gridWidth, setGridWidth] = useState(0);
  // Right-click column menu (Sort A→Z, Sort Z→A, Filter, Hide), keyed the
  // same way `colId` already is: a base column's own id, or
  // `<containerName>::<subColumnId>` for a container sub-column.
  // Filters are the dashboard's to hold — it is the half that survives a
  // reload — but they are still edited from here, so the setter shape the
  // call sites already use is kept and forwarded upwards.
  const setColumnFilters = useCallback((updater: (current: Map<string, ColumnFilter>) => Map<string, ColumnFilter>) => {
    onColumnFiltersChange?.(updater(storedColumnFilters));
  }, [onColumnFiltersChange, storedColumnFilters]);

  const [sortApplyCount, setSortApplyCount] = useState(0);
  const [columnMenu, setColumnMenu] = useState<{ x: number; y: number; key: string; label: string } | null>(null);
  const [groupMenu, setGroupMenu] = useState<{ x: number; y: number; label: string; columnIds: string[] } | null>(null);
  const [containerMenu, setContainerMenu] = useState<{ x: number; y: number; label: string; containerName: string; baseline: boolean } | null>(null);
  const [qtyCtxMenu, setQtyCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [filterOpenKey, setFilterOpenKey] = useState<string | null>(null);
  const [dirtyContainers, setDirtyContainers] = useState<Set<string>>(new Set());
  const [autoFillingContainers, setAutoFillingContainers] = useState<Set<string>>(new Set());
  const [autoFillingContainers2, setAutoFillingContainers2] = useState<Set<string>>(new Set());
const [autoFillingContainers3, setAutoFillingContainers3] = useState<Set<string>>(new Set());
  const [savingContainers, setSavingContainers] = useState<Set<string>>(new Set());
  const [fixedTargetDialog, setFixedTargetDialog] = useState<{
    container: ContainerMeta;
    containerIndex: number;
    targetDays: number;
    /** SKUs of the cells selected when the dialog opened. */
    selectedSkus: ReadonlySet<string>;
  } | null>(null);
  // A fixed target is a floor (planning team, 2026-12-29): the dialog opens
  // on the full quantity, so every SKU ordered reaches the target days. Fit
  // lowers every SKU's target to what the container holds (90 days read 8.5
  // on a Seat Cover container), and is now the option to pick, not the default.
  const [fixedTargetCapacityMode, setFixedTargetCapacityMode] = useState<CapacityMode>("unlimited");
  const [fixedTargetRounding, setFixedTargetRounding] = useState<OrderRounding>(SKU_ORDER_ROUNDING);
  const [fixedTargetScope, setFixedTargetScope] = useState<"all" | "selected">("all");
  const [backfill3Dialog, setBackfill3Dialog] = useState<{ container: ContainerMeta; containerIndex: number } | null>(null);
  const {
    settings: backfill3Tiers,
    plans: backfill3Plans,
    saveFailed: backfill3SaveFailed,
    setSettings: setBackfill3Tiers,
    savePlan: saveBackfill3Plan,
    deletePlan: deleteBackfill3Plan,
    loadPlan: loadBackfill3Plan,
  } = useAutoOrderTargets();
  const [backfill3CapacityMode, setBackfill3CapacityMode] = useState<CapacityMode>("fit");

  // Maps that scheduleQtyRenderSync handed to state from the ref. Such a map
  // commits a render later, and a quantity typed in between is only in the
  // ref: taking the committed map back would drop it. The cell showed the
  // value, then lost it at the next render, and the next edit of that cell
  // read it as empty (planning team, 2026-12-29).
  const qtyOverridesFromRef = useRef(new WeakSet<Map<string, QtyOverride>>());
  useEffect(() => {
    if (qtyOverridesFromRef.current.has(qtyOverrides)) return;
    qtyOverridesRef.current = qtyOverrides;
  }, [qtyOverrides]);

  // The chains go to state with the quantities, and are kept the same way.
  const chainMapFromRef = useRef(new WeakSet<object>());
  useEffect(() => {
    if (chainMapFromRef.current.has(chainMap)) return;
    chainMapRef.current = chainMap;
  }, [chainMap]);

  const pushHistoryEntry = useCallback((entry: SheetHistoryEntry) => {
    const valueChanges = entry.valueChanges.filter((change) => change.before !== change.after);
    const formatChanges = entry.formatChanges.filter(
      (change) => JSON.stringify(change.before) !== JSON.stringify(change.after),
    );
    if (!valueChanges.length && !formatChanges.length && !entry.viewChanges.length) return;
    sheetUndoStackRef.current = [
      ...sheetUndoStackRef.current.slice(-(MAX_SHEET_HISTORY - 1)),
      { valueChanges, formatChanges, viewChanges: entry.viewChanges },
    ];
    sheetRedoStackRef.current = [];
  }, []);

  const pushSheetHistory = useCallback((changes: SheetHistoryChange[]) => {
    pushHistoryEntry({ valueChanges: changes, formatChanges: [], viewChanges: [] });
  }, [pushHistoryEntry]);

  const pushFormatHistory = useCallback((changes: PlanningFormatHistoryChange[]) => {
    pushHistoryEntry({ valueChanges: [], formatChanges: changes, viewChanges: [] });
  }, [pushHistoryEntry]);

  const pushViewHistory = useCallback((changes: SheetViewHistoryChange[]) => {
    pushHistoryEntry({ valueChanges: [], formatChanges: [], viewChanges: changes });
  }, [pushHistoryEntry]);

  const pushViewStateHistory = useCallback((before: PlanningViewStatePatch, after: PlanningViewStatePatch) => {
    if (Object.keys(after).length === 0) return;
    pushViewHistory([{ kind: "viewState", before, after }]);
  }, [pushViewHistory]);

  useEffect(() => {
    if (!onViewHistoryRecorderReady) return;
    onViewHistoryRecorderReady(pushViewStateHistory);
    return () => onViewHistoryRecorderReady(null);
  }, [onViewHistoryRecorderReady, pushViewStateHistory]);

  useEffect(() => {
    if (!onFormatHistoryRecorderReady) return;
    onFormatHistoryRecorderReady(pushFormatHistory);
    return () => onFormatHistoryRecorderReady(null);
  }, [onFormatHistoryRecorderReady, pushFormatHistory]);

  // Row-level figures a finished save changes (Inbound Qty, Containers List,
  // Remaining). They wait for the same render as the quantities below: set as
  // each save answered, every one of them rebuilt all the rows while the next
  // cells were being typed.
  const pendingRowOverrideUpdatesRef = useRef<Array<(current: Map<string, Partial<DemandRow>>) => Map<string, Partial<DemandRow>>>>([]);
  const flushQtyRenderSync = useCallback(() => {
    if (qtyRenderSyncTimerRef.current !== null) window.clearTimeout(qtyRenderSyncTimerRef.current);
    qtyRenderSyncTimerRef.current = null;
    const overrides = qtyOverridesRef.current;
    const chains = chainMapRef.current;
    const rowUpdates = pendingRowOverrideUpdatesRef.current;
    pendingRowOverrideUpdatesRef.current = [];
    qtyOverridesFromRef.current.add(overrides);
    chainMapFromRef.current.add(chains);
    setQtyOverrides(overrides);
    setChainMap(chains);
    if (rowUpdates.length) setRowOverrides((current) => rowUpdates.reduce((next, update) => update(next), current));
  }, []);

  const setSort = useCallback((next: GridSort) => {
    // Sort on the latest edits even if the 900 ms timer has already fired
    // and its transition has not committed yet.
    flushQtyRenderSync();
    setSortApplyCount((count) => count + 1);
    onSortChange?.(next);
  }, [flushQtyRenderSync, onSortChange]);

  const scheduleQtyRenderSync = useCallback(() => {
    if (qtyRenderSyncTimerRef.current !== null) window.clearTimeout(qtyRenderSyncTimerRef.current);
    const run = () => {
      // Not while a quantity is being typed: this render recomputes totals
      // and column definitions over every row. The edited cells are
      // already right (refreshCells); the rest catches up at the next pause.
      if (activeQtyEditorKey !== null) {
        qtyRenderSyncTimerRef.current = window.setTimeout(run, 900);
        return;
      }
      startTransition(flushQtyRenderSync);
    };
    qtyRenderSyncTimerRef.current = window.setTimeout(run, 900);
  }, [flushQtyRenderSync]);

  useEffect(() => () => {
    if (qtyRenderSyncTimerRef.current !== null) window.clearTimeout(qtyRenderSyncTimerRef.current);
  }, []);

  const containers = useMemo(() => {
    const filtered = data.containers
      .map((container) => container.container_id !== undefined && etaOverrides.has(container.container_id)
        ? { ...container, eta: etaOverrides.get(container.container_id)! }
        : container)
      .filter((container) => container.status === "baseline" || !hiddenContainers.has(container.name));

    const baseline = filtered.filter((container) => container.status === "baseline");
    const ordered = filtered
      .filter((container) => container.status !== "baseline")
      .sort((a, b) => {
        const aTime = a.eta ? new Date(a.eta).getTime() : Number.POSITIVE_INFINITY;
        const bTime = b.eta ? new Date(b.eta).getTime() : Number.POSITIVE_INFINITY;
        return aTime !== bTime ? aTime - bTime : a.name.localeCompare(b.name);
      });
    return [...baseline, ...ordered];
  }, [data.containers, etaOverrides, hiddenContainers]);

  // A stored filter can name a column this view does not have: another
  // category's column, or a container that has since shipped. Those are
  // ignored rather than dropped — switching back brings them with it — but a
  // filter nobody can see must not be quietly narrowing the grid.
  const columnKeyIsInView = useCallback((key: string) => {
    if (isFormulaId(key)) return formulaConfig.some((c) => c.id === key && c.enabled);
    const separator = key.indexOf("::");
    if (separator >= 0) return containers.some((container) => container.name === key.slice(0, separator));
    return ALL_COLS.some((column) => column.id === key && columnAppliesToCategories(column.id, categoryFilter));
  }, [categoryFilter, containers, formulaConfig]);

  const sort = useMemo(
    () => (storedSort && columnKeyIsInView(storedSort.key) ? storedSort : null),
    [columnKeyIsInView, storedSort],
  );

  const columnFilters = useMemo(() => {
    if (storedColumnFilters.size === 0) return storedColumnFilters;
    const containerNames = new Set(containers.map((container) => container.name));
    const baseColumnIds = new Set(ALL_COLS
      .filter((column) => columnAppliesToCategories(column.id, categoryFilter))
      .map((column) => column.id));
    for (const column of formulaConfig) if (column.enabled) baseColumnIds.add(column.id);
    const active = new Map<string, ColumnFilter>();
    for (const [key, filter] of storedColumnFilters) {
      const separator = key.indexOf("::");
      const usable = separator < 0
        ? baseColumnIds.has(key)
        : containerNames.has(key.slice(0, separator));
      if (usable) active.set(key, filter);
    }
    return active;
  }, [categoryFilter, containers, formulaConfig, storedColumnFilters]);

  // Raw, comparable value for a container sub-column, mirroring the "merged"
  // object each cell already builds from base data + qty override + chain
  // calc. "Rem. Qty" reads the ROW rather than the container on purpose —
  // that matches its cell renderer in columns.ts, which does the same.
  const containerSubColumnValue = useCallback((containerName: string, subId: string, row: DemandRow): unknown => {
    const key = `${row.sku}::${containerName}`;
    const raw = row.containers?.[containerName];
    const chain = chainMap.get(row.sku)?.get(containerName);
    const override = qtyOverrides.get(key);
    const merged = { ...raw, ...override, ...chain };
    switch (subId) {
      case "remaining": return remQtyShown(
        row,
        conQtyParts(raw, override),
        containers.find((container) => container.name === containerName)?.status === "baseline",
      );
      case "inb_qty": return conQtyShown(row, conQtyParts(raw, override));
      case "oo": return Math.round(merged.open_orders || 0);
      case "avail": return merged.avail_qty ?? null;
      case "est": return Math.round(merged.est_sales ?? 0) || 0;
      case "cbo": return Math.round(merged.backorder || 0);
      case "carry": return merged.carryover ?? null;
      case "life": return merged.inv_life ?? null;
      case "esod": return merged.est_sod ?? null;
      case "psod": return merged.plan_sod ?? null;
      case "ccbm": {
        const qty = merged.inbound_qty ?? 0;
        const cbmUnit = row.cbm_per_unit ?? 0;
        return qty && cbmUnit ? Math.round(qty * cbmUnit * 100) / 100 : null;
      }
      default: return null;
    }
  }, [chainMap, containers, qtyOverrides]);

  const formulaRows = useMemo(() => new Map(data.rows.map((row): [string, DemandRow] => [row.sku, {
    ...row,
    ...(rowOverrides.get(row.sku) ?? {}),
    ...(cbmOverrides.has(row.sku) ? { cbm_per_unit: cbmOverrides.get(row.sku) } : {}),
    workflow_note: skuWorkNotes[row.sku] ?? row.workflow_note,
    workflow_note_2: skuWorkNotes2[row.sku] ?? row.workflow_note_2,
    workflow_note_3: skuWorkNotes3[row.sku] ?? row.workflow_note_3,
  }])), [cbmOverrides, data.rows, rowOverrides, skuWorkNotes, skuWorkNotes2, skuWorkNotes3]);
  // The preview reads the edited T.Avg. Rebuilding from data.rows after Apply
  // used the rate from page load instead. Reuse the merged rows, including
  // filtered-out SKUs, without rebuilding every chain on a note or qty save.
  const chainRowsRef = useRef(formulaRows);
  useLayoutEffect(() => {
    chainRowsRef.current = formulaRows;
  }, [formulaRows]);

  const formulaFields = useMemo(() => [
    ...ALL_COLS.filter((c) => isFormulaBaseField(c.id)).map((c) => ({ id: c.id, label: c.label.replace(/\n/g, " ") })),
    ...formulaConfig.filter((c) => c.enabled).map((c) => ({ id: c.id, label: c.name })),
    ...data.containers.flatMap((container) => CON_SUBCOLS.map((c) => ({ id: `${container.name}::${c.id}`, label: `${container.name} / ${c.label.replace(/\n/g, " ")}` }))),
  ], [data.containers, formulaConfig]);
  const readFormulaValue = useCallback((sku: string, field: string): FormulaValue | undefined => {
    const row = formulaRows.get(sku);
    if (!row) return undefined;
    const separator = field.indexOf("::");
    if (separator >= 0) {
      const name = field.slice(0, separator), sub = field.slice(separator + 2);
      if (!data.containers.some((c) => c.name === name) || !CON_SUBCOLS.some((c) => c.id === sub)) return undefined;
      if (!containerDetailsLoaded) return null;
      return containerSubColumnValue(name, sub, row) as FormulaValue;
    }
    return formulaBaseValue(row, field);
  }, [containerDetailsLoaded, containerSubColumnValue, data.containers, formulaRows]);
  const formulaEvaluator = useMemo(() => createFormulaEvaluator(formulaConfig, formulaRows.keys(), readFormulaValue), [formulaConfig, formulaRows, readFormulaValue]);
  const formulaPreview = useCallback((sku: string, id: FormulaId, formula: string) => {
    const config = formulaConfig.map((c) => c.id === id ? { ...c, overrides: { ...c.overrides, [sku]: formula } } : c);
    return createFormulaEvaluator(config, formulaRows.keys(), readFormulaValue).evaluate(sku, id);
  }, [formulaConfig, formulaRows, readFormulaValue]);

  const showFormulaDependencies = useCallback((sku: string | null, columnId: string | null) => {
    const previous = formulaDependencyRefs.current;
    const next = new Map<string, number>();
    if (sku && columnId && isFormulaId(columnId)) {
      const column = formulaConfig.find((candidate) => candidate.id === columnId);
      if (column) {
        collectFormulaCellReferences(formulaForCell(column, sku), sku).forEach((reference, index) => {
          if (formulaRows.has(reference.sku) && formulaFieldIdsRef.current.has(reference.field)) {
            next.set(`${reference.sku}::${reference.field}`, index);
          }
        });
      }
    }
    formulaDependencyRefs.current = next;
    if (previous.size === 0 && next.size === 0) return;
    const api = gridRef.current?.api;
    if (!api || api.isDestroyed()) return;
    const affected = new Set([...previous.keys(), ...next.keys()]);
    const columnIds = new Set<string>();
    for (const key of affected) {
      const separator = key.indexOf("::");
      if (separator < 0) continue;
      columnIds.add(key.slice(separator + 2));
    }
    api.refreshCells({
      columns: [...columnIds],
      force: true,
    });
  }, [formulaConfig, formulaRows]);
  useEffect(() => {
    const active = selectedCellsRef.current.size === 1 ? activeSelectedCellRef.current : null;
    showFormulaDependencies(active?.rowId ?? null, active?.columnId ?? null);
  }, [showFormulaDependencies]);

  const columnMenuValue = useCallback((key: string, row: DemandRow): unknown => {
    if (isFormulaId(key)) {
      const result = formulaEvaluator.evaluate(row.sku, key);
      return result.error ?? result.value;
    }
    const parsed = parseColumnMenuKey(key);
    return parsed.kind === "base" ? baseColumnValue(parsed.id, row) : containerSubColumnValue(parsed.container, parsed.sub, row);
  }, [containerSubColumnValue, formulaEvaluator]);

  /**
   * What a column filter reads. The same as `columnMenuValue`, except Con. Qty:
   * an empty cell is a blank here and a typed 0 is 0, as the cell shows them.
   * Sorting and formulas go on reading both as the number 0.
   */
  const columnFilterValue = useCallback((key: string, row: DemandRow): unknown => {
    const parsed = isFormulaId(key) ? null : parseColumnMenuKey(key);
    if (parsed?.kind === "con" && parsed.sub === "inb_qty") {
      const raw = row.containers?.[parsed.container];
      const override = qtyOverrides.get(`${row.sku}::${parsed.container}`);
      return conQtyFilterValue(conQtyShown(row, conQtyParts(raw, override)), override?.zero_mark ?? raw?.zero_mark);
    }
    return columnMenuValue(key, row);
  }, [columnMenuValue, qtyOverrides]);

  const columnMenuAccessors = useCallback((keys: Iterable<string>): Record<string, (row: DemandRow) => unknown> =>
    Object.fromEntries([...new Set(keys)].map((key) => [key, (row: DemandRow) => columnFilterValue(key, row)])),
  [columnFilterValue]);

  /**
   * Converts pre-`hidden` column filters, once there are rows to invert them
   * against. Those filters stored the values to KEEP, which made them a
   * snapshot of the population they were built over — the reason a backorder
   * filter and a SKU filter together dropped rows neither one excluded.
   *
   * Inverting needs the unfiltered population (`data.rows`), and a container
   * sub-column's value comes from the chain, so a filter on one has to wait
   * for the details to load or it would freeze a grid full of zeroes.
   */
  useEffect(() => {
    if (data.rows.length === 0) return;
    const legacyKeys = [...storedColumnFilters]
      .filter(([, filter]) => filter.mode === "values" && filter.legacyKept)
      .map(([key]) => key);
    if (legacyKeys.length === 0) return;
    if (legacyKeys.some((key) => key.includes("::")) && !containerDetailsLoaded) return;

    const migrated = migrateLegacyValueFilters(
      storedColumnFilters,
      data.rows,
      columnMenuAccessors(storedColumnFilters.keys()),
    );
    if (migrated !== storedColumnFilters) onColumnFiltersChange?.(migrated);
  }, [columnMenuAccessors, containerDetailsLoaded, data.rows, onColumnFiltersChange, storedColumnFilters]);

  const columnMenuLabel = useCallback((key: string, row: DemandRow): string => {
    const value = columnFilterValue(key, row);
    return value === null || value === undefined ? "" : String(value);
  }, [columnFilterValue]);

  // Default white/tint backgrounds stay out of the Sheets-style menu. Edited
  // ADS is the exception: its automatic red is meaningful user state and must
  // be filterable just like an explicitly assigned fill.
  const columnMenuFillColor = useCallback((key: string, row: DemandRow): string => {
    const parsed = parseColumnMenuKey(key);
    if (parsed.kind === "base") {
      const automatic = changedAdsFill(parsed.id, row as unknown as Record<string, unknown>);
      if (automatic) return automatic;
    }
    const cellKey = cellColorKey(row.sku, key);
    const explicit = cellColors[cellKey];
    if (explicit) return explicit;
    if (parsed.kind === "base") {
      return columnColors[parsed.id]?.cell ?? "";
    }
    const sharedColumnId = `con:${parsed.sub}`;
    return columnColors[key]?.cell
      ?? columnColors[sharedColumnId]?.cell
      ?? "";
  }, [cellColors, columnColors]);

  const columnMenuTextColor = useCallback((key: string, row: DemandRow): string => {
    const parsed = parseColumnMenuKey(key);
    const cellKey = cellColorKey(row.sku, key);
    const explicit = cellTextFormats[cellKey]?.color;
    if (explicit) return explicit;
    if (parsed.kind === "base") return columnTextFormats[parsed.id]?.cell?.color ?? "";
    return columnTextFormats[key]?.cell?.color
      ?? columnTextFormats[`con:${parsed.sub}`]?.cell?.color
      ?? "";
  }, [cellTextFormats, columnTextFormats]);

  const columnMenuFillColorAccessors = useCallback((keys: Iterable<string>): Partial<Record<string, (row: DemandRow) => string>> =>
    Object.fromEntries([...new Set(keys)].map((key) => [key, (row: DemandRow) => columnMenuFillColor(key, row)])),
  [columnMenuFillColor]);

  const columnMenuTextColorAccessors = useCallback((keys: Iterable<string>): Partial<Record<string, (row: DemandRow) => string>> =>
    Object.fromEntries([...new Set(keys)].map((key) => [key, (row: DemandRow) => columnMenuTextColor(key, row)])),
  [columnMenuTextColor]);

  // Every filter above the column headers, applied but not yet sorted. This is
  // the population a column's own Filter submenu computes its distinct values
  // against (minus that column's own filter — see columnValuesForOpenKey).
  const bespokeFilteredRows = useMemo(() => {
    const query = search.toLowerCase();
    const filtered = data.rows.filter((row) => {
      if (!matchesCategorySelection(row, categoryFilter)) return false;
      // `urgencyFilter` became an array when the toolbar filters went
      // multi-select, and an empty array is truthy — so `!urgencyFilter` was
      // always false and this guard never ran. A row carrying a back order is
      // kept regardless: it is unmet demand, and a SKU that has been out of
      // stock long enough to accumulate one is exactly the SKU with no sales
      // in any window. A row planned at its Min Sales floor is kept too: the
      // floor is usually registered precisely because the SKU has no sales,
      // and hiding it would hide a SKU that is being planned for.
      if (!showZeroSales && urgencyBands(urgencyFilter).length === 0 && (row.back ?? 0) >= 0 && !row.total_avg_curr_min_applied &&
        !row.west_90d && !row.west_60d && !row.west_30d && !row.west_15d && !row.west_7d &&
        !row.east_90d && !row.east_60d && !row.east_30d && !row.east_15d && !row.east_7d) return false;
      if (!matchesSalesStatusSelection(row, salesStatusFilter)) return false;
      if (!matchesFloorMatTypeSelection(row, floorMatTypeFilter)) return false;
      if (!skuMatchesPartFilters(row, skuPartFilters)) return false;
      if (query && !row.sku.toLowerCase().includes(query) && !(row.containers_list ?? "").toLowerCase().includes(query)) return false;
      return matchesUrgencySelection(row, urgencyFilter);
    });
    return filtered.map((row) => {
      const merged: DemandRow = {
        ...row,
        ...(rowOverrides.get(row.sku) ?? {}),
        ...(cbmOverrides.has(row.sku) ? { cbm_per_unit: cbmOverrides.get(row.sku) } : {}),
        workflow_note: skuWorkNotes[row.sku] ?? null,
        workflow_note_2: skuWorkNotes2[row.sku] ?? null,
        workflow_note_3: skuWorkNotes3[row.sku] ?? null,
      };
      merged.stock_mode = "available";
      return merged;
    });
  }, [categoryFilter, cbmOverrides, data.rows, floorMatTypeFilter, salesStatusFilter, rowOverrides, search, showZeroSales, skuPartFilters, skuWorkNotes, skuWorkNotes2, skuWorkNotes3, urgencyFilter]);

  // Column filters are judged when Apply is pressed, not as values change
  // (planning team, 2026-12-17). Each row's pass / fail is kept here from the
  // moment it is first judged, so a row being worked on stays on the list when
  // an edit moves one of its figures past the filter: deleting a quantity
  // under an Inv. Life filter used to drop the row at once. A new Map, and so
  // a fresh judgement on current values, comes with: Apply (the same filter
  // pressed again included), a filter added, changed, cleared or undone,
  // another tab, and a reload of the data (Sync, As of, Apply to Live).
  //
  // It replaces the per-column exception list this grid kept before, which
  // only covered the column that was edited, and which pressing Apply on an
  // unchanged filter did not clear.
  const activeFilterKeys = [...columnFilters.keys()].sort().join("\n");
  const scenarioId = scenario?.id ?? null;
  const filterDecisions = useMemo(
    () => new Map<string, boolean>(),
    // The dependencies are the list of what judges the rows again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [storedColumnFilters, activeFilterKeys, filterApplyCount, scenarioId, scenarioOverlay, data.rows],
  );
  const chainSettled = chainComputedFor !== null
    && chainComputedFor.rows === data.rows
    && chainComputedFor.detailsLoaded === containerDetailsLoaded;

  const visibleRows = useMemo(
    () => (columnFilters.size === 0 ? bespokeFilteredRows : filterRowsKeepingDecisions(
      bespokeFilteredRows,
      filterDecisions,
      (row) => row.sku,
      (rows) => applyColumnFilters(
        rows,
        columnFilters,
        columnMenuAccessors(columnFilters.keys()),
        undefined,
        columnMenuFillColorAccessors(columnFilters.keys()),
        columnMenuTextColorAccessors(columnFilters.keys()),
      ),
      chainSettled,
    )),
    [bespokeFilteredRows, chainSettled, columnFilters, columnMenuAccessors, columnMenuFillColorAccessors, columnMenuTextColorAccessors, filterDecisions],
  );

  // The right-clicked column's distinct values, computed from every OTHER
  // active column filter but not its own — the sequential behaviour
  // Sheets/Excel use, so the checkbox list still shows values this column's
  // own filter has already hidden rather than only the ones left over.
  const columnValuesForOpenKey = useMemo((): DistinctValue[] => {
    if (!filterOpenKey) return [];
    const relevantKeys = new Set([...columnFilters.keys(), filterOpenKey]);
    return distinctColumnValuesExcluding(
      bespokeFilteredRows,
      columnFilters,
      columnMenuAccessors(relevantKeys),
      Object.fromEntries([...relevantKeys].map((key) => [key, (row: DemandRow) => columnMenuLabel(key, row)])),
      filterOpenKey,
      pick("(공백)", "(Blank)"),
      undefined,
      columnMenuFillColorAccessors(relevantKeys),
      columnMenuTextColorAccessors(relevantKeys),
    );
  }, [filterOpenKey, bespokeFilteredRows, columnFilters, columnMenuAccessors, columnMenuFillColorAccessors, columnMenuLabel, columnMenuTextColorAccessors, pick]);

  // Same sequential idea as `columnValuesForOpenKey`, but the swatch list
  // Sort by color / Filter by color show — distinct colors actually present
  // in this column, most-used first.
  const columnFillColorsForOpenKey = useMemo((): DistinctColor[] => {
    if (!filterOpenKey) return [];
    const relevantKeys = new Set([...columnFilters.keys(), filterOpenKey]);
    return distinctColumnColorsExcluding(
      bespokeFilteredRows,
      columnFilters,
      columnMenuAccessors(relevantKeys),
      filterOpenKey,
      (row) => columnMenuFillColor(filterOpenKey, row),
      undefined,
      columnMenuFillColorAccessors(relevantKeys),
      columnMenuTextColorAccessors(relevantKeys),
    );
  }, [filterOpenKey, bespokeFilteredRows, columnFilters, columnMenuAccessors, columnMenuFillColor, columnMenuFillColorAccessors, columnMenuTextColorAccessors]);

  const columnTextColorsForOpenKey = useMemo((): DistinctColor[] => {
    if (!filterOpenKey) return [];
    const relevantKeys = new Set([...columnFilters.keys(), filterOpenKey]);
    return distinctColumnColorsExcluding(
      bespokeFilteredRows,
      columnFilters,
      columnMenuAccessors(relevantKeys),
      filterOpenKey,
      (row) => columnMenuTextColor(filterOpenKey, row),
      undefined,
      columnMenuFillColorAccessors(relevantKeys),
      columnMenuTextColorAccessors(relevantKeys),
    );
  }, [filterOpenKey, bespokeFilteredRows, columnFilters, columnMenuAccessors, columnMenuFillColorAccessors, columnMenuTextColor, columnMenuTextColorAccessors]);

  // Snapshot only the values used to order SKUs. Editing an earlier
  // container changes later Inv. Life figures without moving the rows.
  // Include filtered-out SKUs so clearing a search restores the same order.
  // The sort object is also reconstructed when unrelated filters change.
  const sortRule = JSON.stringify(sort);
  const liveSortValue = useCallback((row: DemandRow) => sort && columnMenuValue(sort.key, row), [sort, columnMenuValue]);
  const sortValue = useMemo(() => {
    if (!sort || sort.kind === "color" || !chainSettled) return null;
    const { key } = sort;
    if (!key.includes("::") && !isFormulaId(key) && key !== "inb_qty" && key !== "inb_lst") return null;
    const values = new Map<string, unknown>();
    for (const row of formulaRows.values()) values.set(row.sku, columnMenuValue(key, row));
    return (row: DemandRow) => values.get(row.sku);
    // Re-sample on sort, tab switch and data load, never on an edited value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sortRule, sortApplyCount, scenarioId, scenarioOverlay, data.rows, chainSettled]) ?? liveSortValue;

  const sortedRows = useMemo(() => {
    if (!sort) return visibleRows;
    if (sort.kind === "color") {
      const target = sort.color;
      const colorAccessor = sort.colorType === "text" ? columnMenuTextColor : columnMenuFillColor;
      return [...visibleRows].sort((a, b) => {
        const aMatch = colorAccessor(sort.key, a) === target;
        const bMatch = colorAccessor(sort.key, b) === target;
        if (aMatch === bMatch) return 0;
        return aMatch ? -1 : 1;
      });
    }
    if (sort.kind === "sales-group") {
      return [...visibleRows].sort(createSalesGroupComparator<DemandRow>({
        getStatus: (row) => row.sales_status,
        getValue: sortValue,
        order: sort.order,
      }));
    }
    return [...visibleRows].sort((a, b) => compareSortValues(sortValue(a), sortValue(b), sort.dir));
  }, [visibleRows, sort, columnMenuFillColor, columnMenuTextColor, sortValue]);

  useEffect(() => {
    onFilteredRowsChange(visibleRows);
  }, [onFilteredRowsChange, visibleRows]);

  const rowsInDisplayOrder = useCallback((): DemandRow[] => {
    const rows: DemandRow[] = [];
    gridRef.current?.api.forEachNodeAfterFilterAndSort((node) => {
      if (node.data) rows.push(node.data);
    });
    return rows.length > 0 ? rows : visibleRows;
  }, [visibleRows]);

  function openContainerPlanning(container: ContainerMeta) {
    if (!container.container_id) {
      window.alert(pick("이 컨테이너는 아직 저장된 컨테이너 ID가 없습니다.", "This container does not have a saved container ID yet."));
      return;
    }

    const url = withBasePath(`/planning/container-planning?containerId=${encodeURIComponent(String(container.container_id))}`);
    window.open(url, "_blank", "noopener,noreferrer");
  }

  useEffect(() => {
    const element = gridHostRef.current;
    if (!element) return;

    const updateWidth = () => setGridWidth(element.clientWidth);
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const dragState = columnDragAutoScrollRef.current;
    const handleMouseMove = (event: MouseEvent) => {
      dragState.clientX = event.clientX;
      dragState.clientY = event.clientY;
    };
    const stopAutoScroll = () => {
      dragState.active = false;
      if (dragState.frame !== null) window.cancelAnimationFrame(dragState.frame);
      dragState.frame = null;
    };
    const tick = () => {
      dragState.frame = null;
      if (!dragState.active) return;
      const host = gridHostRef.current;
      const centerViewport = host?.querySelector<HTMLElement>(".ag-center-cols-viewport");
      const horizontalViewport = host?.querySelector<HTMLElement>(".ag-body-horizontal-scroll-viewport");
      if (host && centerViewport) {
        const rect = centerViewport.getBoundingClientRect();
        const edgeSize = Math.min(96, Math.max(48, rect.width * 0.14));
        let delta = 0;
        if (dragState.clientX > rect.right - edgeSize) {
          const ratio = Math.min(1, (dragState.clientX - (rect.right - edgeSize)) / edgeSize);
          delta = Math.ceil(4 + ratio * 24);
        } else if (dragState.clientX < rect.left + edgeSize) {
          const ratio = Math.min(1, ((rect.left + edgeSize) - dragState.clientX) / edgeSize);
          delta = -Math.ceil(4 + ratio * 24);
        }

        if (delta !== 0) {
          const candidates = [horizontalViewport, centerViewport, host].filter((element): element is HTMLElement => Boolean(element));
          const scrollTarget = candidates.reduce((best, element) => {
            const overflow = element.scrollWidth - element.clientWidth;
            const bestOverflow = best.scrollWidth - best.clientWidth;
            return overflow > bestOverflow ? element : best;
          }, candidates[0]);
          const before = scrollTarget.scrollLeft;
          scrollTarget.scrollLeft += delta;
          if (scrollTarget.scrollLeft !== before) {
            const pointerTarget = document.elementFromPoint(dragState.clientX, dragState.clientY);
            pointerTarget?.dispatchEvent(new MouseEvent("mousemove", {
              bubbles: true,
              buttons: 1,
              clientX: dragState.clientX,
              clientY: dragState.clientY,
            }));
          }
        }
      }
      dragState.frame = window.requestAnimationFrame(tick);
    };
    columnDragAutoScrollTickRef.current = tick;
    window.addEventListener("mousemove", handleMouseMove, true);
    window.addEventListener("mouseup", stopAutoScroll, true);
    window.addEventListener("blur", stopAutoScroll);
    return () => {
      stopAutoScroll();
      window.removeEventListener("mousemove", handleMouseMove, true);
      window.removeEventListener("mouseup", stopAutoScroll, true);
      window.removeEventListener("blur", stopAutoScroll);
    };
  }, []);

  useEffect(() => {
    if (!groupVis.con) return;
    // The hook waits for the current summary and deduplicates requests.
    const frame = window.requestAnimationFrame(onLoadContainerDetails);
    return () => window.cancelAnimationFrame(frame);
  }, [groupVis.con, onLoadContainerDetails]);

  // CON_SUBCOLS is already in rendered order (CBM first), so hidden-run
  // detection below can index straight into it.
  const conCandidates = useMemo(
    () => CON_SUBCOLS.filter((column) => conSubColumnAppliesToCategories(column.id, categoryFilter)),
    [categoryFilter],
  );

  // Persist the container ID so a rename keeps the pin, and reusing a name
  // for a later shipment never silently transfers it to the new container.
  const referenceColumns = useMemo(() => {
    const widths = new Map<string, number>();
    const pins = new Set(pinnedContainerColumns);
    if (groupVis.con && pins.size) {
      for (const container of containers) {
        if (!container.container_id || container.status === "baseline") continue;
        for (const column of conCandidates) {
          if (!pins.has(`${container.container_id}::${column.id}`)) continue;
          const id = `${container.name}::${column.id}`;
          if (hiddenContainerColumns.has(id) || columnVis[`con:${column.id}`] === false) continue;
          widths.set(id, Math.max(104, columnWidths[id] ?? containerColumnWidth(column)));
        }
      }
    }
    return widths;
  }, [columnVis, columnWidths, conCandidates, containers, groupVis.con, hiddenContainerColumns, pinnedContainerColumns]);

  const menuColumn = columnMenu && parseColumnMenuKey(columnMenu.key);
  const menuContainer = menuColumn?.kind === "con"
    ? containers.find(c => c.status !== "baseline" && c.name === menuColumn.container)
    : null;
  const menuPin = menuContainer?.container_id && menuColumn?.kind === "con"
    ? `${menuContainer.container_id}::${menuColumn.sub}`
    : null;

  // Sub-column visibility (`con:<id>`) has no per-container override, so this
  // is computed once and reused identically inside every container's own
  // column group below.
  const conHiddenRuns = useMemo(() => {
    const runs: { hiddenIds: string[]; hiddenLabels: string[]; startIndex: number }[] = [];
    let pending: typeof conCandidates = [];
    let startIndex = -1;
    const flush = () => {
      if (!pending.length) return;
      runs.push({
        hiddenIds: pending.map((c) => c.id),
        hiddenLabels: pending.map((c) => c.label.replace("\n", " ")),
        startIndex,
      });
      pending = [];
    };
    conCandidates.forEach((column, index) => {
      if (columnVis[`con:${column.id}`] === false) {
        if (!pending.length) startIndex = index;
        pending.push(column);
        return;
      }
      flush();
    });
    flush();
    return runs;
  }, [conCandidates, columnVis]);

  // Same anchoring idea as `baseRestoreMarkers`, but global (sub-column
  // visibility has no per-container override) — reused identically inside
  // every container's own column group below.
  const conRestoreMarkers = useMemo(() => {
    const left = new Map<string, HideGapRestoreInfo>();
    const right = new Map<string, HideGapRestoreInfo>();
    for (const run of conHiddenRuns) {
      const onRestore = () => {
        const physicalColumnIds = run.hiddenIds.map((id) => `con:${id}`);
        pushViewHistory([{ kind: "columnVisibility", baseColumnIds: physicalColumnIds, physicalColumnIds: [] }]);
        physicalColumnIds.forEach((id) => onHideColumn?.(id));
      };
      const afterId = conCandidates[run.startIndex + run.hiddenIds.length]?.id;
      if (afterId) { left.set(afterId, { hiddenLabels: run.hiddenLabels, onRestore }); continue; }
      const beforeId = conCandidates[run.startIndex - 1]?.id;
      if (beforeId) right.set(beforeId, { hiddenLabels: run.hiddenLabels, onRestore });
    }
    return { left, right };
  }, [conCandidates, conHiddenRuns, onHideColumn, pushViewHistory]);

  // CBM is the container's load, so it is summed over every loaded SKU and
  // does not move with the filters. The other totals follow the visible rows.
  const containerCbmTotalsAllRows = useMemo(
    () => containerCbmTotals(data.rows, containers.map((container) => container.name), qtyOverrides, cbmOverrides),
    [cbmOverrides, containers, data.rows, qtyOverrides],
  );

  const containerColumnTotals = useMemo(() => {
    const totals = new Map<string, ContainerColumnTotals>();
    for (const container of containers) {
      const containerTotals: ContainerColumnTotals = {
        // Plus what the container holds in categories this view does not load.
        ccbm: (containerCbmTotalsAllRows.get(container.name) ?? 0) + (container.other_category_cbm ?? 0),
        inb_qty: 0,
        remaining: 0,
        mistake: 0,
        oo: 0,
        avail: 0,
        carry: 0,
      };
      for (const row of visibleRows) {
        const key = `${row.sku}::${container.name}`;
        const raw = row.containers?.[container.name];
        const override = qtyOverrides.get(key);
        const derived = chainMap.get(row.sku)?.get(container.name);
        // What the cells show: for Floor Mat, new production under Con. Qty and
        // the remaining stock used here under Rem. Qty.
        containerTotals.inb_qty! += conQtyShown(row, conQtyParts(raw, override));
        if (splitsRemainingFromConQty(row)) {
          containerTotals.remaining! += remQtyShown(row, conQtyParts(raw, override), container.status === "baseline");
        } else {
          containerTotals.remaining! += row.remaining ?? 0;
          containerTotals.mistake! += row.mistake ?? 0;
        }
        containerTotals.oo! += derived?.open_orders ?? raw?.open_orders ?? 0;
        containerTotals.avail! += derived?.avail_qty ?? override?.avail_qty ?? raw?.avail_qty ?? 0;
        containerTotals.carry! += derived?.carryover ?? raw?.carryover ?? 0;
      }
      totals.set(container.name, containerTotals);
    }
    return totals;
  }, [chainMap, containerCbmTotalsAllRows, containers, qtyOverrides, visibleRows]);

  const inventoryColumnTotals = useMemo(() => {
    const totals = new Map<string, number>();
    for (const column of ALL_COLS) {
      if (column.grp !== "stock") continue;
      totals.set(column.id, visibleRows.reduce((sum, row, index) => {
        const value = column.val(row, index, urgStatus(row));
        return sum + (typeof value === "number" && Number.isFinite(value) ? value : 0);
      }, 0));
    }
    // Back, in Basic Info, gets a total the same way (planning team,
    // 2026-12-28). Its cell value is markup for a negative number, so it is
    // summed from the row.
    totals.set("back", visibleRows.reduce((sum, row) => sum + (row.back ?? 0), 0));
    return totals;
  }, [visibleRows]);

  useEffect(() => {
    if (!containerDetailsLoaded) return;
    setChainReadyAfterLoad(false);
    // Seed qtyOverrides with DB values so the grid displays them immediately.
    // Only sets keys not already overridden by the user.
    //
    // `data` is already the active tab's own quantities — the dashboard
    // projects a scenario's overlay onto it before the grid ever sees it — so
    // this seeds the tab, not Live. The tab-switch effect below owns the
    // scenario case outright, and running both would let a half-loaded overlay
    // leave the previous tab's numbers behind.
    if (scenarioRef.current) return;
    setQtyOverrides((prev) => {
      const next = new Map(prev);
      for (const row of data.rows) {
        for (const [containerName, cd] of Object.entries(row.containers ?? {})) {
          if (!cd || (cd.inbound_qty ?? 0) <= 0) continue;
          const key = `${row.sku}::${containerName}`;
          if (!next.has(key)) {
            next.set(key, {
              inbound_qty: cd.inbound_qty ?? null,
              avail_qty: cd.inbound_qty ?? null,
              cbm: cd.cbm ?? null,
              item_id: cd.item_id ?? undefined,
              cbm_unit: cd.cbm_unit ?? undefined,
            });
          }
        }
      }
      return next;
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [containerDetailsLoaded]);

  /**
   * Rebuilds the quantity and ETA overrides for whichever tab is now active.
   *
   * Runs once per tab, not per edit: the dashboard replaces `scenarioOverlay`
   * only when a tab is loaded, so a keystroke never lands back here.
   *
   * `data` already carries the active tab's quantities (the dashboard projects
   * the overlay onto it), so the first pass below seeds the tab's own numbers,
   * not Live's. The overlay is then applied again on top: it is the authority
   * on cells `data` has nothing for, and a stored qty of 0 — "this tab ships
   * none of this SKU in that container" — has to survive rather than be
   * skipped the way an absent/empty cell is.
   */
  const seededScenarioRef = useRef<string | null | undefined>(undefined);
  /**
   * Live's quantities and ETAs as they stood when Live was last left.
   *
   * `data` is what the page loaded; an edit on Live is saved to the server and
   * shown from `qtyOverrides`, and never written back into `data`. Rebuilding
   * Live from `data` alone on the way back therefore dropped every quantity
   * entered since the page loaded: enter a quantity, Copy Live, return to Live,
   * and the cell was empty until a refresh. A scenario tab has no such gap,
   * because its overlay is fetched again each time it is opened.
   */
  const liveSessionRef = useRef<{
    qty: Map<string, QtyOverride>;
    serverItemIds: Map<string, number>;
    etas: Map<number, string>;
  } | null>(null);
  useEffect(() => {
    // A reload brings Live's quantities fresh from the server.
    if (!containerDetailsLoaded) liveSessionRef.current = null;
  }, [containerDetailsLoaded]);
  useEffect(() => {
    if (!containerDetailsLoaded) return;
    const tabKey = scenario?.id ?? null;
    // A scenario tab is not ready until its overlay has arrived, or the grid
    // would briefly show Live's numbers under the new tab's name.
    if (tabKey !== null && scenarioOverlay === null) return;
    if (seededScenarioRef.current === tabKey) return;
    if (seededScenarioRef.current === null) {
      liveSessionRef.current = {
        qty: new Map(qtyOverridesRef.current),
        serverItemIds: qtyServerItemIdsRef.current,
        etas: etaOverrides,
      };
    }
    const liveSession = tabKey === null ? liveSessionRef.current : null;
    if (tabKey === null) liveSessionRef.current = null;
    seededScenarioRef.current = tabKey;

    const byContainerId = new Map<string, ContainerMeta>();
    for (const container of data.containers) {
      if (container.container_id !== undefined) byContainerId.set(String(container.container_id), container);
    }

    const seeded = new Map<string, QtyOverride>();
    for (const row of data.rows) {
      for (const [containerName, cd] of Object.entries(row.containers ?? {})) {
        if (!cd || (cd.inbound_qty ?? 0) <= 0) continue;
        seeded.set(`${row.sku}::${containerName}`, {
          inbound_qty: cd.inbound_qty ?? null,
          avail_qty: cd.inbound_qty ?? null,
          cbm: cd.cbm ?? null,
          item_id: cd.item_id ?? undefined,
          cbm_unit: cd.cbm_unit ?? undefined,
          allocated_remaining_qty: cd.allocated_remaining_qty ?? null,
        });
      }
    }

    for (const item of scenarioOverlay?.items ?? []) {
      const container = byContainerId.get(item.container_id);
      if (!container) continue;
      const key = `${item.master_sku}::${container.name}`;
      const base = seeded.get(key);
      const cbmUnit = base?.cbm_unit
        ?? data.rows.find((row) => row.sku === item.master_sku)?.cbm_per_unit
        ?? 0;
      seeded.set(key, {
        inbound_qty: item.qty === 0 ? null : item.qty,
        avail_qty: item.qty === 0 ? null : item.qty,
        cbm: item.qty === 0 ? null : item.qty * cbmUnit,
        cbm_unit: cbmUnit,
        // Item ids belong to the real plan; a scenario cell has none.
        item_id: undefined,
        allocated_remaining_qty: base?.allocated_remaining_qty ?? null,
        zero_mark: item.qty === 0 && item.zero_mark === true,
      });
    }

    const etas = new Map<number, string>(liveSession?.etas);
    for (const override of scenarioOverlay?.containers ?? []) {
      if (override.eta_date) etas.set(Number(override.container_id), override.eta_date);
    }

    // Back on Live: what was entered there since the page loaded goes on top
    // of `data`, cleared cells included.
    for (const [key, override] of liveSession?.qty ?? []) seeded.set(key, override);

    qtyOverridesRef.current = seeded;
    lastChainedQtyOverridesRef.current = seeded;
    // Server item ids and edit history both belong to the tab being left.
    // Live's ids come back with it: without them the next edit of a cell
    // created this session would insert a second item instead of updating.
    qtyServerItemIdsRef.current = liveSession?.serverItemIds ?? new Map();
    sheetUndoStackRef.current = [];
    sheetRedoStackRef.current = [];
    setQtyOverrides(seeded);
    setEtaOverrides(etas);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [containerDetailsLoaded, scenario?.id, scenarioOverlay]);

  // Floor mat set pairing for the quantities on screen, edits and scenario
  // overlays included. Published for the column definitions and for
  // computeContainerChain during render, the way setPlanningAnchor() is: both
  // read it synchronously while producing this render's values.
  const floorMatView = useMemo(() => buildFloorMatView(
    data.rows,
    containers.slice(1).map((container) => container.name),
    (row, containerName) => {
      const override = qtyOverrides.get(`${row.sku}::${containerName}`);
      return override !== undefined ? override.inbound_qty ?? 0 : row.containers?.[containerName]?.inbound_qty ?? 0;
    },
  ), [containers, data.rows, qtyOverrides]);
  setFloorMatView(floorMatView);
  const floorMatComponentUses = useMemo(() => countFloorMatComponentUses(data.rows), [data.rows]);
  setFloorMatComponentUses(floorMatComponentUses);
  const lastChainedFloorMatViewRef = useRef<FloorMatView | null>(null);

  useEffect(() => {
    // When container columns are requested, the summary has no quantities.
    // Wait for details instead of calculating every SKU twice on first load.
    if (groupVis.con && !containerDetailsLoaded) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const currentOverrides = qtyOverridesRef.current;
      const nextChainMap = new Map(
        Array.from(chainRowsRef.current, ([sku, row]) => [sku, computeContainerChain(row, containers, currentOverrides, seasonalFactors)] as const),
      );
      lastChainedQtyOverridesRef.current = currentOverrides;
      chainMapRef.current = nextChainMap;
      setChainMap(nextChainMap);
      setChainComputedFor({ rows: data.rows, detailsLoaded: containerDetailsLoaded });
      setChainReadyAfterLoad(true);
    });
    return () => { cancelled = true; };
  }, [containerDetailsLoaded, containers, data.rows, groupVis.con, seasonalFactors]);

  // Quantity edits affect only their SKU chain. Recomputing every row after
  // each keystroke made Con. Qty edits increasingly slow on large datasets.
  useEffect(() => {
    const previous = lastChainedQtyOverridesRef.current;
    const previousView = lastChainedFloorMatViewRef.current;
    if (previous === qtyOverrides && previousView === floorMatView) return;
    // A quantity typed while this render was on its way: the refs already
    // hold it and its chain, and the render that brings it is scheduled.
    // Comparing against this older map would compute that SKU without it.
    if (qtyOverridesFromRef.current.has(qtyOverrides) && qtyOverridesRef.current !== qtyOverrides) return;

    const changedSkus = new Set<string>();
    if (previous !== qtyOverrides) {
      for (const [key, value] of qtyOverrides) {
        if (previous.get(key) !== value) changedSkus.add(key.slice(0, key.indexOf("::")));
      }
      for (const key of previous.keys()) {
        if (!qtyOverrides.has(key)) changedSkus.add(key.slice(0, key.indexOf("::")));
      }
    }
    // Editing a 1st / 2nd Row component's quantity changes the sets its
    // masters gain, and with them those masters' chains, although their own
    // quantities did not change.
    if (previousView !== floorMatView) {
      for (const [sku, master] of floorMatView?.result.masters ?? []) {
        const before = previousView?.result.masters.get(sku);
        if (!before || before.added.length !== master.added.length || before.added.some((value, index) => value !== master.added[index])) {
          changedSkus.add(sku);
        }
      }
      for (const sku of previousView?.result.masters.keys() ?? []) {
        if (!floorMatView?.result.masters.has(sku)) changedSkus.add(sku);
      }
    }
    lastChainedQtyOverridesRef.current = qtyOverrides;
    lastChainedFloorMatViewRef.current = floorMatView;
    if (!changedSkus.size) return;

    const rowsBySku = chainRowsRef.current;
    setChainMap((current) => {
      const next = new Map(current);
      for (const sku of changedSkus) {
        const row = rowsBySku.get(sku);
        if (row) next.set(sku, computeContainerChain(row, containers, qtyOverrides, seasonalFactors));
      }
      chainMapRef.current = next;
      return next;
    });
  }, [containers, floorMatView, qtyOverrides, seasonalFactors]);

  useEffect(() => {
    const api = gridRef.current?.api;
    if (!api) return;
    api.refreshCells({ force: true });
    api.refreshHeader();
  }, [cbmOverrides, cellColors, chainMap, columnColors, floorMatView, qtyOverrides, rowOverrides]);

  useEffect(() => {
    columnWidthsRef.current = columnWidths;
  }, [columnWidths]);

  const refreshFullSelectionColumns = useCallback((logicalIds: Set<string>) => {
    if (!logicalIds.size) return;
    const api = gridRef.current?.api;
    if (!api) return;
    const columns = (api.getColumns() ?? []).filter(
      (column) => matchesAnyLogicalColumnId(column.getColId(), logicalIds),
    );
    if (columns.length) api.refreshCells({ columns, force: true });
  }, []);

  /** Drops the cell selection, the way clicking a column header in a
   *  spreadsheet replaces whatever was selected before. Without this a stale
   *  cell selection outlives the header click and keeps winning the clipboard,
   *  so Ctrl+C copies the old cell instead of the column just picked. */
  const clearCellSelection = useCallback(() => {
    const cleared = selectedCellsRef.current;
    if (cleared.size === 0) return;
    selectedCellsRef.current = new Set();
    showFormulaDependencies(null, null);
    cellSelectionAnchorRef.current = null;
    const api = gridRef.current?.api;
    if (api) {
      const columnIds = new Set<string>();
      for (const key of cleared) {
        const separator = key.indexOf("::");
        if (separator >= 0) columnIds.add(key.slice(separator + 2));
      }
      const columns = (api.getColumns() ?? []).filter((column) => columnIds.has(column.getColId()));
      if (columns.length) api.refreshCells({ columns, force: true });
    }
    startTransition(() => onCellSelectionChange?.([]));
  }, [onCellSelectionChange, showFormulaDependencies]);

  const subscribeSelection = useCallback((listener: () => void) => {
    selectionListenersRef.current.add(listener);
    return () => selectionListenersRef.current.delete(listener);
  }, []);

  const notifySelectionChanged = useCallback(() => {
    for (const listener of selectionListenersRef.current) listener();
  }, []);

  const headerSelectionRange = useCallback((anchorId: string, columnId: string) => {
    const containerRange = anchorId.startsWith("container:") && columnId.startsWith("container:");
    const mixedContainerLevels = anchorId.startsWith("container:") !== columnId.startsWith("container:");
    if (mixedContainerLevels) return [columnId];

    const displayedLeafOrder: string[] = [];
    for (const column of gridRef.current?.api.getAllDisplayedColumns() ?? []) {
      const physicalId = column.getColId();
      if (physicalId.includes("hidegap:")) continue;
      if (!displayedLeafOrder.includes(physicalId)) displayedLeafOrder.push(physicalId);
    }
    const order = containerRange
      ? [
          ...containers.filter((container) => container.status === "baseline" && !hiddenBases.has("Base")),
          ...containers.filter((container) => container.status !== "baseline"),
        ].map((container) => `container:${container.name}`)
      : displayedLeafOrder.length ? displayedLeafOrder : [
          ...ALL_COLS
            .filter((column) => (column.grp === "fix" || groupVis[column.grp]) && columnVis[column.id] !== false)
            .map((column) => column.id),
          ...(groupVis.con
            ? containers.flatMap((container) => conCandidates
                .filter((column) => columnVis[`con:${column.id}`] !== false)
                .map((column) => `${container.name}::${column.id}`))
            : []),
        ];
    const anchorIndex = order.indexOf(anchorId);
    const columnIndex = order.indexOf(columnId);
    if (anchorIndex < 0 || columnIndex < 0) return [columnId];
    return order.slice(Math.min(anchorIndex, columnIndex), Math.max(anchorIndex, columnIndex) + 1);
  }, [columnVis, conCandidates, containers, groupVis, hiddenBases]);

  const handleColumnHeaderSelectFast = useCallback((columnId: string, modifiers: SelectionModifiers) => {
    const current = selectedColumnIdsRef.current;
    let next: Set<string>;
    if (modifiers.replace) {
      next = new Set([columnId]);
      lastHeaderSelectionRef.current = columnId;
    } else if (modifiers.range && lastHeaderSelectionRef.current) {
      const range = headerSelectionRange(lastHeaderSelectionRef.current, columnId);
      next = modifiers.toggle ? new Set([...current, ...range]) : new Set(range);
    } else {
      next = new Set(current);
      if (next.has(columnId)) next.delete(columnId);
      else {
        if (!modifiers.toggle) next.clear();
        next.add(columnId);
        lastHeaderSelectionRef.current = columnId;
      }
    }
    const clearedFullColumns = new Set(selectedFullColumnIdsRef.current);
    clearCellSelection();
    selectedColumnIdsRef.current = next;
    selectedFullColumnIdsRef.current = new Set();
    notifySelectionChanged();
    refreshFullSelectionColumns(clearedFullColumns);
    startTransition(() => onColumnHeaderSelect?.(columnId, modifiers.toggle || modifiers.range, [...next]));
  }, [clearCellSelection, headerSelectionRange, notifySelectionChanged, onColumnHeaderSelect, refreshFullSelectionColumns]);

  const handleFullColumnSelectFast = useCallback((columnId: string, modifiers: SelectionModifiers) => {
    const previous = new Set(selectedFullColumnIdsRef.current);
    let next: Set<string>;
    if (modifiers.replace) {
      next = new Set([columnId]);
      lastFullColumnSelectionRef.current = columnId;
    } else if (modifiers.range && lastFullColumnSelectionRef.current) {
      const range = headerSelectionRange(lastFullColumnSelectionRef.current, columnId);
      next = modifiers.toggle ? new Set([...previous, ...range]) : new Set(range);
    } else {
      next = new Set(previous);
      if (next.has(columnId)) next.delete(columnId);
      else {
        if (!modifiers.toggle) next.clear();
        next.add(columnId);
        lastFullColumnSelectionRef.current = columnId;
      }
    }
    clearCellSelection();
    selectedColumnIdsRef.current = new Set();
    selectedFullColumnIdsRef.current = next;
    notifySelectionChanged();
    refreshFullSelectionColumns(new Set([...previous, ...next]));
    startTransition(() => onFullColumnSelect?.(columnId, modifiers.toggle || modifiers.range, [...next]));
  }, [clearCellSelection, headerSelectionRange, notifySelectionChanged, onFullColumnSelect, refreshFullSelectionColumns]);

  useEffect(() => {
    const nextHeaders = new Set(selectedColumnIds);
    const nextFullColumns = new Set(selectedFullColumnIds);
    const headerChanged = nextHeaders.size !== selectedColumnIdsRef.current.size
      || [...nextHeaders].some((id) => !selectedColumnIdsRef.current.has(id));
    const fullChanged = nextFullColumns.size !== selectedFullColumnIdsRef.current.size
      || [...nextFullColumns].some((id) => !selectedFullColumnIdsRef.current.has(id));
    if (!headerChanged && !fullChanged) return;

    const affectedFullColumns = new Set([...selectedFullColumnIdsRef.current, ...nextFullColumns]);
    selectedColumnIdsRef.current = nextHeaders;
    selectedFullColumnIdsRef.current = nextFullColumns;
    notifySelectionChanged();
    if (fullChanged) refreshFullSelectionColumns(affectedFullColumns);
  }, [notifySelectionChanged, refreshFullSelectionColumns, selectedColumnIds, selectedFullColumnIds]);

  const refreshChangedCells = useCallback((previous: Set<string>, next: Set<string>) => {
    const api = gridRef.current?.api;
    if (!api) return;
    const changed = new Set<string>();
    for (const key of previous) if (!next.has(key)) changed.add(key);
    for (const key of next) if (!previous.has(key)) changed.add(key);
    if (!changed.size) return;

    // A cell's selection border depends on whether its neighbors are also
    // selected, so a cell that stays selected still needs repainting when a
    // neighbor's selection state flips (e.g. the previous edge of a drag
    // range, once the range grows past it, must drop the border it no
    // longer needs). Widen the refresh to include each changed cell's four
    // neighbors, not just the cells whose own membership changed.
    const columns = api.getAllDisplayedColumns();
    const columnIndexById = new Map(columns.map((column, index) => [column.getColId(), index]));
    const toRefresh = new Set<string>(changed);
    for (const key of changed) {
      const separator = key.indexOf("::");
      if (separator < 0) continue;
      const rowId = key.slice(0, separator);
      const columnId = key.slice(separator + 2);
      const rowNode = api.getRowNode(rowId) ?? api.getRenderedNodes().find((node) => node.data?.sku === rowId);
      const rowIndex = rowNode?.rowIndex ?? null;
      if (rowIndex !== null) {
        const aboveRowId = api.getDisplayedRowAtIndex(rowIndex - 1)?.data?.sku;
        const belowRowId = api.getDisplayedRowAtIndex(rowIndex + 1)?.data?.sku;
        if (aboveRowId) toRefresh.add(cellColorKey(aboveRowId, columnId));
        if (belowRowId) toRefresh.add(cellColorKey(belowRowId, columnId));
      }
      const columnIndex = columnIndexById.get(columnId);
      if (columnIndex !== undefined) {
        const leftColumnId = columns[columnIndex - 1]?.getColId();
        const rightColumnId = columns[columnIndex + 1]?.getColId();
        if (leftColumnId) toRefresh.add(cellColorKey(rowId, leftColumnId));
        if (rightColumnId) toRefresh.add(cellColorKey(rowId, rightColumnId));
      }
    }

    const rowNodesByColumn = new Map<string, Set<NonNullable<ReturnType<typeof api.getRowNode>>>>();
    for (const key of toRefresh) {
      const separator = key.indexOf("::");
      if (separator < 0) continue;
      const rowId = key.slice(0, separator);
      const columnId = key.slice(separator + 2);
      const rowNode = api.getRowNode(rowId)
        ?? api.getRenderedNodes().find((node) => node.data?.sku === rowId);
      if (!rowNode || !api.getColumn(columnId)) continue;
      const rowNodes = rowNodesByColumn.get(columnId) ?? new Set();
      rowNodes.add(rowNode);
      rowNodesByColumn.set(columnId, rowNodes);
    }
    for (const [columnId, rowNodes] of rowNodesByColumn) {
      api.refreshCells({ columns: [columnId], rowNodes: [...rowNodes], force: true });
    }
  }, []);

  const selectSingleGridCell = useCallback((rowIndex: number, columnId: string, fromClick = false) => {
    const api = gridRef.current?.api;
    const rowNode = api?.getDisplayedRowAtIndex(rowIndex);
    const column = api?.getColumn(columnId);
    const rowId = rowNode?.data?.sku;
    if (!api || !rowNode || !column || !rowId) return;

    const previous = selectedCellsRef.current;
    const key = `${rowId}::${columnId}`;
    const next = new Set([key]);
    selectedCellsRef.current = next;
    activeSelectedCellRef.current = { rowId, columnId };
    cellSelectionAnchorRef.current = { rowIndex, columnId };
    refreshChangedCells(previous, next);
    if (!fromClick) {
      api.ensureIndexVisible(rowIndex);
      api.ensureColumnVisible(column);
      api.setFocusedCell(rowIndex, column);
    }
    rowNode.setSelected(true, true);

    const selection: SelectedAgCell = {
      rowId,
      columnId,
      label: `${rowId} / ${column.getColDef().headerName ?? columnId}`,
    };
    startTransition(() => {
      onCellSelectionChange?.([key]);
      onAgCellSelected?.(selection);
    });
  }, [onAgCellSelected, onCellSelectionChange, refreshChangedCells]);

  const shouldPreserveContextSelection = useCallback(() => (
    selectedColumnIdsRef.current.size > 1
      || selectedFullColumnIdsRef.current.size > 1
      || selectedCellsRef.current.size > 1
  ), []);

  const extendSheetCellSelection = useCallback((
    direction: ArrowKey,
    toDataBoundary = false,
  ) => {
    const api = gridRef.current?.api;
    const active = activeSelectedCellRef.current;
    if (!api || !active) return false;
    const currentRowIndex = api.getRowNode(active.rowId)?.rowIndex;
    if (currentRowIndex === null || currentRowIndex === undefined) return false;
    let nextRowIndex = currentRowIndex;
    let nextColumnId = active.columnId;

    if (direction === "ArrowUp" || direction === "ArrowDown") {
      if (direction === "ArrowDown" && toDataBoundary) {
        const column = api.getColumn(active.columnId);
        if (!column) return false;
        const values = Array.from({ length: api.getDisplayedRowCount() }, (_, rowIndex) => {
          const rowNode = api.getDisplayedRowAtIndex(rowIndex);
          return rowNode ? api.getCellValue({ colKey: column, rowNode }) : null;
        });
        nextRowIndex = findSheetDownBoundary(values, currentRowIndex);
      } else {
        nextRowIndex += direction === "ArrowUp" ? -1 : 1;
      }
    } else {
      const displayedColumns = api.getAllDisplayedColumns();
      const currentColumnIndex = displayedColumns.findIndex((column) => column.getColId() === active.columnId);
      const nextColumn = displayedColumns[currentColumnIndex + (direction === "ArrowLeft" ? -1 : 1)];
      if (currentColumnIndex < 0 || !nextColumn) return false;
      nextColumnId = nextColumn.getColId();
    }
    if (nextRowIndex < 0 || nextRowIndex >= api.getDisplayedRowCount()) return false;

    const anchor = cellSelectionAnchorRef.current ?? { rowIndex: currentRowIndex, columnId: active.columnId };
    const cells = selectedCellsBetweenPosition(api, nextRowIndex, nextColumnId, anchor);
    const nextRow = api.getDisplayedRowAtIndex(nextRowIndex)?.data;
    if (!cells.length || !nextRow) return false;

    const previous = selectedCellsRef.current;
    const next = new Set(cells.map((cell) => `${cell.rowId}::${cell.columnId}`));
    selectedCellsRef.current = next;
    activeSelectedCellRef.current = { rowId: nextRow.sku, columnId: nextColumnId };
    cellSelectionAnchorRef.current = anchor;
    refreshChangedCells(previous, next);
    api.ensureIndexVisible(nextRowIndex);
    api.ensureColumnVisible(nextColumnId);
    api.setFocusedCell(nextRowIndex, nextColumnId);
    startTransition(() => {
      onCellSelectionChange?.([...next]);
      onAgCellSelected?.({ ...cells[0], cells });
    });
    return true;
  }, [onAgCellSelected, onCellSelectionChange, refreshChangedCells]);

  const navigateActiveGridCell = useCallback((direction: ArrowKey) => {
    const api = gridRef.current?.api;
    const active = activeSelectedCellRef.current;
    if (!api || !active) return false;
    const currentRowIndex = api.getRowNode(active.rowId)?.rowIndex;
    if (currentRowIndex === null || currentRowIndex === undefined) return false;
    const next = adjacentGridCell(api, currentRowIndex, active.columnId, direction);
    if (!next) return false;
    selectSingleGridCell(next.rowIndex, next.columnId);
    return true;
  }, [selectSingleGridCell]);

  // Modifier-assisted or existing multi-selections survive a right-click,
  // including when the clicked cell is outside the selected range.
  const handleQtyContextMenu = useCallback((
    rowIndex: number,
    columnId: string,
    x: number,
    y: number,
    preserveSelection: boolean,
  ) => {
    const api = gridRef.current?.api;
    const rowId = api?.getDisplayedRowAtIndex(rowIndex)?.data?.sku;
    if (!preserveSelection && !shouldPreserveContextSelection()
      && rowId && !selectedCellsRef.current.has(`${rowId}::${columnId}`)) {
      selectSingleGridCell(rowIndex, columnId);
    }
    setQtyCtxMenu({ x, y });
  }, [selectSingleGridCell, shouldPreserveContextSelection]);

  const getActiveCellEditor = useCallback(() => {
    const active = activeSelectedCellRef.current;
    if (!active) return null;
    return qtyEditorRegistry.get(qtyEditorKey(active.rowId, active.columnId)) ?? null;
  }, []);

  const scheduleDragSelectionNotification = useCallback((cells: SelectedAgCell[]) => {
    pendingDragSelectionRef.current = cells;
    if (dragSelectionFrameRef.current !== null) return;
    dragSelectionFrameRef.current = window.requestAnimationFrame(() => {
      dragSelectionFrameRef.current = null;
      const pending = pendingDragSelectionRef.current;
      pendingDragSelectionRef.current = null;
      if (!pending?.length) return;
      startTransition(() => {
        onCellSelectionChange?.(pending.map((cell) => `${cell.rowId}::${cell.columnId}`));
        onAgCellSelected?.({ ...pending[0], cells: pending });
      });
    });
  }, [onAgCellSelected, onCellSelectionChange]);

  const handleQtyEditRequest = useCallback(() => {
    if (!dragMovedRef.current) return true;
    dragMovedRef.current = false;
    return false;
  }, []);

  // Copy/paste/fill-handle share this: the selected cells' rows and columns,
  // ordered the way they're actually displayed (not insertion order), so a
  // pasted block lands in the same shape it was copied from.
  const getSelectionBoundsOrdered = useCallback((): { rowIds: string[]; columnIds: string[] } | null => {
    const api = gridRef.current?.api;
    if (!api || selectedCellsRef.current.size === 0) return null;
    const rowIdSet = new Set<string>();
    const columnIdSet = new Set<string>();
    for (const key of selectedCellsRef.current) {
      const separator = key.indexOf("::");
      if (separator < 0) continue;
      rowIdSet.add(key.slice(0, separator));
      columnIdSet.add(key.slice(separator + 2));
    }
    const rowIds = [...rowIdSet]
      .map((id) => ({ id, index: api.getRowNode(id)?.rowIndex ?? -1 }))
      .filter((entry) => entry.index >= 0)
      .sort((a, b) => a.index - b.index)
      .map((entry) => entry.id);
    const displayedColumns = api.getAllDisplayedColumns();
    const columnOrderIndex = new Map(displayedColumns.map((column, index) => [column.getColId(), index]));
    const columnIds = [...columnIdSet]
      .filter((id) => columnOrderIndex.has(id))
      .sort((a, b) => (columnOrderIndex.get(a) ?? 0) - (columnOrderIndex.get(b) ?? 0));
    if (!rowIds.length || !columnIds.length) return null;
    return { rowIds, columnIds };
  }, []);

  // Prefer the exact underlying value for the few cells users actually edit
  // (qty/cbm/note survive a copy → paste round trip as real numbers/text);
  // fall back to whatever text AG Grid rendered for everything else.
  const getCellCopyValue = useCallback((rowId: string, columnId: string): string => {
    const api = gridRef.current?.api;
    const row = api?.getRowNode(rowId)?.data;
    if (row) {
      if (isFormulaId(columnId)) {
        // The system clipboard should contain what the calculation cell shows,
        // so it can be pasted into numeric fields such as Con. Qty. The
        // expression itself is carried separately in SheetClipboardPayload and
        // is only used when the destination is another formula cell.
        const result = formulaEvaluator.evaluate(rowId, columnId);
        return String(result.error ?? (
          typeof result.value === "boolean"
            ? String(result.value).toUpperCase()
            : result.value ?? ""
        ));
      }
      if (columnId === "sku") return row.sku;
      if (columnId === "cbm") return row.cbm_per_unit ? row.cbm_per_unit.toFixed(6) : "";
      if (isTotalAvgColumn(columnId)) return String(row[totalAvgField(columnId)] ?? "");
      if (columnId === "workflow_note") return row.workflow_note ?? "";
      if (columnId === "workflow_note_2") return row.workflow_note_2 ?? "";
      if (columnId === "workflow_note_3") return row.workflow_note_3 ?? "";
      if (columnId.endsWith("::inb_qty")) {
        const containerName = columnId.slice(0, -"::inb_qty".length);
        const raw = row.containers?.[containerName];
        const override = qtyOverridesRef.current.get(`${row.sku}::${containerName}`);
        const cell = conQtyParts(raw, override);
        // What the cell shows, so a copy pastes back as the same entry: a
        // typed 0 as 0, an empty cell as nothing.
        return conQtyCellText(conQtyShown(row, cell), override?.zero_mark ?? raw?.zero_mark);
      }
    }
    // Ask the grid for the value before reading the DOM: only rendered rows
    // have cells, and copying a whole column reaches far past them.
    const rowNode = api?.getRowNode(rowId);
    if (api && rowNode) {
      const value = api.getCellValue<CellContent>({ rowNode, colKey: columnId });
      if (value !== null && value !== undefined) {
        // Columns that render markup (the status pill, the SKU dot) carry it
        // in the value itself; a spreadsheet wants the text that markup shows.
        if (typeof value === "object" && "html" in value) {
          return value.html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
        }
        return String(value);
      }
    }
    const host = gridHostRef.current;
    if (!host) return "";
    const rowEl = host.querySelector<HTMLElement>(`[row-id="${cssEscapeAttr(rowId)}"]`);
    const cellEl = rowEl?.querySelector<HTMLElement>(`[col-id="${cssEscapeAttr(columnId)}"]`);
    return cellEl?.textContent?.trim() ?? "";
  }, [formulaEvaluator]);


  const hideColumnsFromMenu = useCallback((menuColumnKey: string) => {
    const clickedSelectionKey = menuColumnKey;
    let selectedHideKeys: Set<string> | null = null;

    if (selectedColumnIdsRef.current.has(clickedSelectionKey)) {
      selectedHideKeys = new Set(selectedColumnIdsRef.current);
    } else if (selectedFullColumnIdsRef.current.has(clickedSelectionKey)) {
      selectedHideKeys = new Set(selectedFullColumnIdsRef.current);
    } else {
      const cellColumnKeys = new Set<string>();
      for (const cellKey of selectedCellsRef.current) {
        const separator = cellKey.indexOf("::");
        if (separator < 0) continue;
        cellColumnKeys.add(cellKey.slice(separator + 2));
      }
      if (cellColumnKeys.has(clickedSelectionKey)) selectedHideKeys = cellColumnKeys;
    }

    const requestedKeys = [...(selectedHideKeys ?? new Set([clickedSelectionKey]))]
      .filter((columnId) => !columnId.startsWith("container:"));
    const requestedPhysicalKeys = requestedKeys.filter((columnId) => columnId.includes("::"));
    const physicalKeys = requestedPhysicalKeys.filter((columnId) => {
      const column = gridRef.current?.api.getColumn(columnId);
      const displayedSiblings = column?.getParent()?.getDisplayedLeafColumns() ?? [];
      const selectedSiblingCount = displayedSiblings.filter((sibling) => requestedPhysicalKeys.includes(sibling.getColId())).length;
      // Keep one visible child so the container header and its restore arrow
      // always have a real column to anchor to.
      if (selectedSiblingCount < displayedSiblings.length) return true;
      return column !== displayedSiblings.at(-1);
    });
    const hideKeys = [...new Set(requestedKeys.filter((columnId) => !columnId.includes("::")).map(hideKeyForColumnMenuKey))]
      .filter((columnId) => !columnId.startsWith("container:") && columnVis[columnId] !== false);
    if (!hideKeys.length && !physicalKeys.length) return;

    pushViewHistory([{
      kind: "columnVisibility",
      baseColumnIds: hideKeys,
      physicalColumnIds: physicalKeys,
    }]);
    if (onHideColumns) onHideColumns(hideKeys);
    else for (const columnId of hideKeys) onHideColumn?.(columnId);
    if (physicalKeys.length) onToggleContainerColumns?.(physicalKeys);

    selectedCellsRef.current = new Set();
    selectedColumnIdsRef.current = new Set();
    selectedFullColumnIdsRef.current = new Set();
    cellSelectionAnchorRef.current = null;
    lastHeaderSelectionRef.current = null;
    lastFullColumnSelectionRef.current = null;
    notifySelectionChanged();
    startTransition(() => onCellSelectionChange?.([]));
  }, [columnVis, notifySelectionChanged, onCellSelectionChange, onHideColumn, onHideColumns, onToggleContainerColumns, pushViewHistory]);

  const hideGroupColumns = useCallback((columnIds: string[]) => {
    const visibleColumnIds = columnIds.filter((columnId) => columnVis[columnId] !== false);
    if (!visibleColumnIds.length) return;
    pushViewHistory([{
      kind: "columnVisibility",
      baseColumnIds: visibleColumnIds,
      physicalColumnIds: [],
    }]);
    if (onHideColumns) onHideColumns(visibleColumnIds);
    else for (const columnId of visibleColumnIds) onHideColumn?.(columnId);
  }, [columnVis, onHideColumn, onHideColumns, pushViewHistory]);

  const applyColumnFilterWithHistory = useCallback((key: string, nextFilter: ColumnFilter | null) => {
    // Apply always judges the rows again, on the values as they are now. A
    // quantity typed in the last second is still only in the refs (see
    // scheduleQtyRenderSync), so it is brought into state with the Apply.
    if (qtyRenderSyncTimerRef.current !== null) flushQtyRenderSync();
    setFilterApplyCount((count) => count + 1);
    const previousFilter = columnFilters.get(key) ?? null;
    if (columnFilterEquals(previousFilter, nextFilter)) return;
    pushViewHistory([{
      kind: "filter",
      key,
      before: previousFilter,
      after: nextFilter,
    }]);
    setColumnFilters((current) => {
      const next = new Map(current);
      if (nextFilter === null) next.delete(key);
      else next.set(key, nextFilter);
      return next;
    });
  }, [columnFilters, flushQtyRenderSync, pushViewHistory, setColumnFilters]);

  // One entry for the lot, so Ctrl+Z puts every filter back in a single step.
  const clearColumnFilters = useCallback(() => {
    if (storedColumnFilters.size === 0) return;
    pushViewHistory([...storedColumnFilters].map(([key, filter]) => ({
      kind: "filter" as const,
      key,
      before: filter,
      after: null,
    })));
    onColumnFiltersChange?.(new Map());
  }, [onColumnFiltersChange, pushViewHistory, storedColumnFilters]);

  useEffect(() => {
    onColumnFilterCountChange?.(columnFilters.size);
  }, [columnFilters, onColumnFilterCountChange]);

  useEffect(() => () => {
    if (dragSelectionFrameRef.current !== null) window.cancelAnimationFrame(dragSelectionFrameRef.current);
  }, []);

  useEffect(() => {
    cellColorsRef.current = cellColors;
  }, [cellColors]);

  useEffect(() => {
    columnTextFormatsRef.current = columnTextFormats;
    cellTextFormatsRef.current = cellTextFormats;
    const api = gridRef.current?.api;
    if (!api) return;
    // Text formatting does not change column structure. Refresh the rendered
    // cells/header in place instead of rebuilding every column definition.
    api.refreshCells({ force: true });
    api.refreshHeader();
  }, [cellTextFormats, columnTextFormats]);

  useEffect(() => {
    gridRef.current?.api?.refreshHeader();
  }, [gridWidth]);

  useEffect(() => {
    const finishDragSelection = () => {
      dragCellAnchorRef.current = null;
    };
    window.addEventListener("pointerup", finishDragSelection);
    window.addEventListener("pointercancel", finishDragSelection);
    window.addEventListener("mouseup", finishDragSelection);
    window.addEventListener("blur", finishDragSelection);
    return () => {
      window.removeEventListener("pointerup", finishDragSelection);
      window.removeEventListener("pointercancel", finishDragSelection);
      window.removeEventListener("mouseup", finishDragSelection);
      window.removeEventListener("blur", finishDragSelection);
    };
  }, []);

  const updateEta = useCallback(async (container: ContainerMeta, eta: string) => {
    if (!canEditPlanning || !eta || !container.container_id) return;
    // On a scenario tab the new ETA is the tab's own; the container keeps the
    // date everyone else sees until the tab is applied to Live.
    const response = scenario
      ? await fetch(apiPath(`/api/planning/scenarios/${scenario.id}/items`), {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...DEMAND_PLANNING_MUTATION_HEADER },
        body: JSON.stringify({ containers: [{ container_id: container.container_id, eta_date: eta }] }),
      })
      : await fetch(apiPath(`/api/containers?id=${container.container_id}`), {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...DEMAND_PLANNING_MUTATION_HEADER },
        body: JSON.stringify({ eta }),
      });
    // The server's reason is shown when it gives one: Workbench refusing the
    // container is something the planner has to act on.
    const result = await response.json().catch(() => null) as { success?: boolean; error?: string; data?: unknown } | null;
    if (!response.ok || !result?.success) {
      toast.error(pick("ETA 변경에 실패했습니다.", "Failed to update ETA."), {
        description: typeof result?.error === "string" ? result.error : undefined,
      });
      return;
    }
    if (!scenario) warnIfNotInWorkbench(result.data, pick);
    setEtaOverrides((current) => new Map(current).set(container.container_id!, eta));
    // The page orders the columns. It is told which tab the date belongs to,
    // so a scenario's ETA never reaches Live's.
    onContainerEtaChange?.({ id: container.container_id, name: container.name, eta, scenarioId: scenario?.id ?? null });
    const nextContainers = containers.map((entry) => entry.container_id === container.container_id ? { ...entry, eta } : entry);
    const currentOverrides = qtyOverridesRef.current;
    setChainMap(new Map(Array.from(chainRowsRef.current, ([sku, row]) =>
      [sku, computeContainerChain(row, nextContainers, currentOverrides, seasonalFactors)] as const,
    )));
    toast.success(pick("변경되었습니다.", "Updated."));
  }, [canEditPlanning, containers, onContainerEtaChange, pick, scenario, seasonalFactors]);

  const saveTotalAvgCurrent = useCallback(async (
    row: DemandRow,
    nextOverride: number | null,
    options: { recordHistory?: boolean; columnId?: string } = {},
  ) => {
    const columnId = options.columnId ?? "tavg_c";
    const field = totalAvgField(columnId);
    const overrideField = `${field}_override` as const;
    if (!canCreatePlanning) return false;
    if (nextOverride !== null && (!Number.isFinite(nextOverride) || nextOverride < 0)) return false;
    const normalizedOverride = nextOverride === null ? null : Math.round(nextOverride * 10_000) / 10_000;
    if (normalizedOverride === (row[overrideField] ?? null)) return true;
    const response = await fetch(apiPath(`/api/planning/products/${encodeURIComponent(row.sku)}`), {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...DEMAND_PLANNING_MUTATION_HEADER },
      body: JSON.stringify({ [overrideField]: normalizedOverride }),
    });
    const json = await response.json().catch(() => null) as { success?: boolean } | null;
    if (!json?.success) return false;

    if (options.recordHistory !== false) {
      pushSheetHistory([{
        rowId: row.sku,
        columnId,
        before: row[overrideField] == null ? "" : String(row[overrideField]),
        after: normalizedOverride === null ? "" : String(normalizedOverride),
      }]);
    }

    const autoValue = row[`${field}_auto`] ?? row[field];
    // Clearing a T.Avg current override falls back to the auto value with the
    // Min Sales floor applied, the same order the server uses.
    const floored = field === "total_avg_curr"
      ? applyMinTotalAvgCurr(autoValue, row.total_avg_curr_min)
      : { value: autoValue, applied: false };
    const effectiveValue = normalizedOverride ?? floored.value;
    const minFields = field === "total_avg_curr"
      ? { total_avg_curr_min_applied: normalizedOverride === null && floored.applied }
      : {};
    const updatedRow = {
      ...(chainRowsRef.current.get(row.sku) ?? row),
      [field]: effectiveValue,
      [overrideField]: normalizedOverride,
      ...minFields,
    };
    setRowOverrides((current) => {
      const next = new Map(current);
      next.set(row.sku, {
        ...(current.get(row.sku) ?? {}),
        [field]: effectiveValue,
        [overrideField]: normalizedOverride,
        ...minFields,
      });
      return next;
    });
    const nextChain = new Map(chainMapRef.current).set(
      row.sku,
      computeContainerChain(updatedRow, containers, qtyOverridesRef.current, seasonalFactors),
    );
    chainMapRef.current = nextChain;
    setChainMap(nextChain);
    return true;
  }, [canCreatePlanning, containers, pushSheetHistory, seasonalFactors]);

  /**
   * The stored item behind a Con. Qty cell, for code that writes an override
   * over it (the automatic order calculations).
   *
   * `loadedItemId` is what the page loaded, and it is only right while nothing
   * has touched the cell since. Once the cell has an override, the override
   * says whether an item is still there: clearing the cell deletes the item
   * and leaves the override without an id. Falling back to the loaded id then
   * put the deleted item's id back, and every later edit of that cell was
   * sent to an item that no longer existed and rolled back.
   */
  const storedItemIdFor = useCallback((
    key: string,
    current: ReadonlyMap<string, QtyOverride>,
    loadedItemId: number | null | undefined,
  ): number | undefined => {
    const tracked = qtyServerItemIdsRef.current.get(key);
    if (tracked) return tracked;
    if (current.has(key)) return current.get(key)?.item_id ?? undefined;
    return loadedItemId ?? undefined;
  }, []);

  const saveQty = useCallback(async (
    row: DemandRow,
    container: ContainerMeta,
    raw: ContainerRowData,
    // The number entered in the Con. Qty cell. For Floor Mat that is new
    // production only; the remaining stock already used in this container
    // stays, so the item total (nextQty below) is the two together.
    enteredQty: number,
    // `typedZero`: the entry was a 0, not an emptied cell. The cell then goes
    // on showing 0. Nothing else changes: no item, no quantity anywhere.
    options: { recordHistory?: boolean; typedZero?: boolean } = {},
  ) => {
    if (!canEditPlanning) return false;
    if (!Number.isFinite(enteredQty) || enteredQty < 0 || !container.container_id) return false;
    const key = `${row.sku}::${container.name}`;
    const previous = qtyOverridesRef.current.get(key);
    const oldAllocatedQty = previous?.allocated_remaining_qty ?? raw.allocated_remaining_qty ?? 0;
    const nextQty = conQtyTotalFor(row, enteredQty, oldAllocatedQty);
    const itemId = previous !== undefined ? previous.item_id : raw.item_id ?? undefined;
    if (itemId) qtyServerItemIdsRef.current.set(key, itemId);
    const oldQty = previous !== undefined ? previous.inbound_qty ?? 0 : raw.inbound_qty ?? 0;
    const wasMarked = previous?.zero_mark ?? raw.zero_mark ?? false;
    const wantMark = options.typedZero === true && enteredQty === 0;
    const markChanged = wantMark !== wasMarked;
    const qtyChanged = nextQty !== oldQty && !(previous === undefined && !itemId && nextQty === 0);
    if (!qtyChanged && !markChanged) return true;
    if (options.recordHistory !== false) {
      pushSheetHistory([{
        rowId: row.sku,
        columnId: `${container.name}::inb_qty`,
        // As shown in the cell, so undo and redo re-enter the same numbers.
        before: conQtyCellText(conQtyShown(row, { inbound_qty: oldQty, allocated_remaining_qty: oldAllocatedQty }), wasMarked),
        after: conQtyCellText(enteredQty, wantMark),
      }]);
    }

    const optimisticOverride: QtyOverride = {
      inbound_qty: nextQty === 0 ? null : nextQty,
      avail_qty: nextQty === 0 ? null : nextQty,
      cbm: nextQty === 0 ? null : nextQty * (previous?.cbm_unit ?? raw.cbm_unit ?? row.cbm_per_unit ?? 0),
      cbm_unit: previous?.cbm_unit ?? raw.cbm_unit,
      item_id: nextQty === 0 ? undefined : itemId,
      allocated_remaining_qty: nextQty === 0 ? 0 : oldAllocatedQty,
      zero_mark: wantMark,
    };
    const nextOverrides = new Map(qtyOverridesRef.current).set(key, optimisticOverride);
    qtyOverridesRef.current = nextOverrides;
    lastChainedQtyOverridesRef.current = nextOverrides;
    const optimisticChainMap = new Map(chainMapRef.current).set(
      row.sku,
      computeContainerChain(chainRowsRef.current.get(row.sku) ?? row, containers, nextOverrides, seasonalFactors),
    );
    chainMapRef.current = optimisticChainMap;
    // Read the current pins from the grid even during a run of rapid edits.
    // Their getters use the chain just calculated above, ahead of the bulk refresh.
    const immediateColumns = [`${container.name}::inb_qty`, `${container.name}::remaining`];
    for (const column of gridRef.current?.api.getDisplayedLeftColumns() ?? []) {
      const id = column.getColId();
      if (id.includes("::") && !immediateColumns.includes(id)) immediateColumns.push(id);
    }
    gridRef.current?.api.refreshCells({
      rowNodes: [gridRef.current.api.getRowNode(row.sku)].filter((node) => node !== undefined),
      columns: immediateColumns,
      force: true,
    });
    scheduleQtyRenderSync();

    // Keep keyboard entry responsive: the grid is updated optimistically and
    // persistence finishes in the background. A failed request rolls back
    // only if this cell has not been edited again in the meantime.
    // Capture the destination at edit time. Reading scenarioRef later inside
    // the queue can route the write into a different tab after a fast switch.
    const targetScenario = scenarioRef.current;
    // Same for the item ids: a save that finishes after a tab switch must
    // record its id against the tab the edit was made on.
    const serverItemIds = qtyServerItemIdsRef.current;
    const persistenceKey = `${targetScenario?.id ?? "live"}::${key}`;
    const previousPersistence = qtyPersistenceQueueRef.current.get(persistenceKey) ?? Promise.resolve(previous);
    const persistence = previousPersistence.then(async (lastConfirmed) => {
      try {
        const savedMark = lastConfirmed?.zero_mark ?? raw.zero_mark ?? false;
        const savedQty = lastConfirmed === undefined ? raw.inbound_qty ?? 0 : lastConfirmed.inbound_qty ?? 0;
        type SavedItem = { success: boolean; error?: string; qty?: number; total_cbm?: number; item_id?: number; allocated_qty?: number };
        let json: SavedItem;
        // Creates the item, or replaces its quantity if the container already
        // holds the SKU.
        const createItem = (): Promise<SavedItem> => fetch(apiPath("/api/planning/containers/items"), {
          method: "POST",
          headers: { "Content-Type": "application/json", ...DEMAND_PLANNING_MUTATION_HEADER },
          body: JSON.stringify({
            container_id: container.container_id,
            master_sku: row.sku,
            qty: nextQty,
            cbm_unit: previous?.cbm_unit ?? raw.cbm_unit ?? row.cbm_per_unit ?? 0,
          }),
        }).then((response) => response.json());
        const serverItemId = serverItemIds.get(key) ?? itemId;
        if (targetScenario) {
          // A scenario tab writes only to its own overlay. The real container
          // item is left alone, so allocation syncing and the container audit
          // log stay out of it until the tab is applied to Live.
          const response = await fetch(apiPath(`/api/planning/scenarios/${targetScenario.id}/items`), {
            method: "PUT",
            headers: { "Content-Type": "application/json", ...DEMAND_PLANNING_MUTATION_HEADER },
            body: JSON.stringify({
              items: [{
                container_id: container.container_id,
                master_sku: row.sku,
                qty: nextQty,
                zero_mark: wantMark,
              }],
            }),
          });
          const saved = await response.json() as { success: boolean };
          // The overlay carries no item id and moves no allocations, so the
          // optimistic values are already the whole truth.
          json = {
            success: saved.success,
            qty: nextQty,
            total_cbm: optimisticOverride.cbm ?? undefined,
            allocated_qty: oldAllocatedQty,
          };
        } else if (!qtyChanged && nextQty === savedQty) {
          // Only the typed 0 changed: the container's items are as they were.
          json = {
            success: true,
            qty: nextQty,
            total_cbm: optimisticOverride.cbm ?? undefined,
            item_id: serverItemId,
            allocated_qty: oldAllocatedQty,
          };
        } else if (serverItemId && nextQty === 0) {
          json = await fetch(apiPath(`/api/planning/containers/items/${serverItemId}`), {
            method: "DELETE",
            headers: DEMAND_PLANNING_MUTATION_HEADER,
          }).then((response) => response.json());
        } else if (serverItemId) {
          const response = await fetch(apiPath(`/api/planning/containers/items/${serverItemId}`), {
            method: "PATCH",
            headers: { "Content-Type": "application/json", ...DEMAND_PLANNING_MUTATION_HEADER },
            body: JSON.stringify({ qty: nextQty }),
          });
          if (response.status === 404) {
            // The item this id pointed at is gone: deleted on Container
            // Planning, by someone else, or by a save this grid did not hear
            // of. The quantity still belongs in the container, so write it by
            // container and SKU. It used to roll the cell back, every time,
            // until the page was reloaded.
            serverItemIds.delete(key);
            json = await createItem();
          } else {
            json = await response.json();
          }
        } else if (nextQty > 0) {
          json = await createItem();
        } else {
          json = { success: true, qty: 0, allocated_qty: 0 };
        }
        if (!json.success) throw new Error(json.error || "Failed to save Con. Qty");
        // The typed 0 is stored apart from the items (a tab stores it with its
        // own quantity, above). The quantity is saved by now, so a failure
        // here takes back the 0 alone and leaves the cell as saved.
        if (!targetScenario && wantMark !== savedMark) {
          const marked = await fetch(apiPath("/api/planning/containers/zero-marks"), {
            method: "PUT",
            headers: { "Content-Type": "application/json", ...DEMAND_PLANNING_MUTATION_HEADER },
            body: JSON.stringify({
              container_id: container.container_id,
              marks: [{ master_sku: row.sku, marked: wantMark }],
            }),
          }).then((response) => response.json() as Promise<{ success?: boolean }>).catch(() => null);
          if (!marked?.success) {
            toast.error(pick("입력한 0을 저장하지 못했습니다.", "The 0 was not saved."), { id: "con-qty-zero-mark-failed" });
            optimisticOverride.zero_mark = savedMark;
            if (qtyOverridesRef.current.get(key) === optimisticOverride) {
              gridRef.current?.api.refreshCells({
                rowNodes: [gridRef.current.api.getRowNode(row.sku)].filter((node) => node !== undefined),
                columns: immediateColumns,
                force: true,
              });
            }
          }
        }
        if (nextQty === 0) serverItemIds.delete(key);
        else if (json.item_id ?? serverItemId) serverItemIds.set(key, (json.item_id ?? serverItemId)!);
        const nextAllocatedQty = nextQty === 0 ? 0 : (json.allocated_qty ?? oldAllocatedQty);
        const confirmedOverride: QtyOverride = {
          ...optimisticOverride,
          inbound_qty: nextQty === 0 ? null : (json.qty ?? nextQty),
          avail_qty: nextQty === 0 ? null : (json.qty ?? nextQty),
          cbm: nextQty === 0 ? null : (json.total_cbm ?? optimisticOverride.cbm),
          item_id: nextQty === 0 ? undefined : (json.item_id ?? serverItemId),
          allocated_remaining_qty: nextAllocatedQty,
        };
        // Keep the response for rollback even when a newer edit owns the cell.
        if (qtyOverridesRef.current.get(key) !== optimisticOverride) return confirmedOverride;
        // A successful delete is already fully represented by the optimistic
        // value, so avoid a second expensive grid render for every deleted cell.
        if (nextQty !== 0) {
          const displayValueChanged = confirmedOverride.inbound_qty !== optimisticOverride.inbound_qty
            || confirmedOverride.cbm !== optimisticOverride.cbm;
          const chainValueChanged = confirmedOverride.allocated_remaining_qty !== optimisticOverride.allocated_remaining_qty
            || confirmedOverride.inbound_qty !== optimisticOverride.inbound_qty;
          let confirmed = qtyOverridesRef.current;
          if (displayValueChanged) {
            confirmed = new Map(confirmed).set(key, confirmedOverride);
            qtyOverridesRef.current = confirmed;
            lastChainedQtyOverridesRef.current = confirmed;
            gridRef.current?.api.refreshCells({
              rowNodes: [gridRef.current.api.getRowNode(row.sku)].filter((node) => node !== undefined),
              columns: immediateColumns,
              force: true,
            });
            scheduleQtyRenderSync();
          } else {
            // Server IDs and allocation metadata are needed by the next edit,
            // but do not require rebuilding hundreds of AG Grid columns.
            Object.assign(optimisticOverride, confirmedOverride);
          }
          if (chainValueChanged) {
            chainMapRef.current = new Map(chainMapRef.current).set(
              row.sku,
              computeContainerChain(chainRowsRef.current.get(row.sku) ?? row, containers, confirmed, seasonalFactors),
            );
            gridRef.current?.api.refreshCells({
              rowNodes: [gridRef.current.api.getRowNode(row.sku)].filter((node) => node !== undefined),
              columns: immediateColumns,
              force: true,
            });
            scheduleQtyRenderSync();
          }
        }

        if (container.status === "shipped" || container.status === "packing_received") {
          pendingRowOverrideUpdatesRef.current.push((current) => {
            const next = new Map(current);
            const currentRow = current.get(row.sku) ?? {};
            const currentTotal = currentRow.total_inbound_qty ?? row.total_inbound_qty ?? 0;
            const currentList = currentRow.containers_list ?? row.containers_list ?? "";
            const entries = currentList.split(", ").filter(Boolean).filter((entry) => !entry.startsWith(`${container.name} (`));
            if (nextQty > 0) entries.push(`${container.name} (${nextQty})`);
            // On top of what the row already carries: set alone, this took a
            // manual T. Avg and the Remaining figure off the screen until the
            // page was reloaded.
            next.set(row.sku, {
              ...currentRow,
              total_inbound_qty: Math.max(0, currentTotal - oldQty + nextQty),
              containers_list: entries.join(", ") || null,
            });
            return next;
          });
        }
        if (nextAllocatedQty !== oldAllocatedQty) {
          pendingRowOverrideUpdatesRef.current.push((current) => {
            const next = new Map(current);
            const currentRow = current.get(row.sku) ?? {};
            const currentRemaining = currentRow.remaining ?? row.remaining ?? 0;
            next.set(row.sku, {
              ...currentRow,
              remaining: Math.max(0, currentRemaining - (nextAllocatedQty - oldAllocatedQty)),
            });
            return next;
          });
        }
        // The timer set when the cell was edited may have run before this
        // save answered.
        if (pendingRowOverrideUpdatesRef.current.length) scheduleQtyRenderSync();
        return confirmedOverride;
      } catch (error) {
        // The cell goes back to what it was, which on its own looks like the
        // edit was never made. A save Workbench refuses carries the reason.
        // One toast id, so a run of failed cells does not stack up.
        toast.error(pick("수량을 저장하지 못했습니다.", "The quantity was not saved."), {
          id: "con-qty-save-failed",
          description: error instanceof Error && error.message !== "Failed to save Con. Qty" ? error.message : undefined,
        });
        // A Live save that fails after Live was left: take the quantity back
        // out of what Live will show on return.
        const parked = targetScenario ? undefined : liveSessionRef.current?.qty;
        if (parked?.get(key) === optimisticOverride) {
          if (lastConfirmed === undefined) parked.delete(key);
          else parked.set(key, lastConfirmed);
        }
        if (qtyOverridesRef.current.get(key) !== optimisticOverride) return lastConfirmed;
        const rolledBack = new Map(qtyOverridesRef.current);
        if (lastConfirmed === undefined) rolledBack.delete(key);
        else rolledBack.set(key, lastConfirmed);
        qtyOverridesRef.current = rolledBack;
        lastChainedQtyOverridesRef.current = rolledBack;
        const rolledBackChainMap = new Map(chainMapRef.current).set(
          row.sku,
          computeContainerChain(chainRowsRef.current.get(row.sku) ?? row, containers, rolledBack, seasonalFactors),
        );
        chainMapRef.current = rolledBackChainMap;
        gridRef.current?.api.refreshCells({
          rowNodes: [gridRef.current.api.getRowNode(row.sku)].filter((node) => node !== undefined),
          columns: immediateColumns,
          force: true,
        });
        scheduleQtyRenderSync();
        return lastConfirmed;
      }
    });
    qtyPersistenceQueueRef.current.set(persistenceKey, persistence);
    void persistence.finally(() => {
      if (qtyPersistenceQueueRef.current.get(persistenceKey) === persistence) qtyPersistenceQueueRef.current.delete(persistenceKey);
    });
    return true;
  }, [canEditPlanning, containers, pick, pushSheetHistory, scheduleQtyRenderSync, seasonalFactors]);

const saveMemo = useCallback(async (row: DemandRow, memo: string): Promise<void> => {
    if (!canEditPlanning || !onSkuCellNoteChange) return;
    await onSkuCellNoteChange(row.sku, memo);
    // rowOverrides만 업데이트 — refreshCells 호출 안 함 (팝업 열린 상태 유지)
    setRowOverrides((cur) => {
      const map = new Map(cur);
      map.set(row.sku, { ...(cur.get(row.sku) ?? {}), memo });
      return map;
    });
  }, [canEditPlanning, onSkuCellNoteChange]);

  const saveWorkNote = useCallback(async (
    row: DemandRow,
    note: string,
    slot: 1 | 2 | 3 = 1,
    options: { recordHistory?: boolean } = {},
  ): Promise<boolean> => {
    if (!canEditPlanning || !onSkuWorkNoteChange) return false;
    const normalizedNote = note.trim().replace(/\s*[\r\n]+\s*/g, " ");
    await onSkuWorkNoteChange(row.sku, normalizedNote, slot);
    const columnId = slot === 2 ? "workflow_note_2" : slot === 3 ? "workflow_note_3" : "workflow_note";
    if (options.recordHistory !== false) {
      const before = slot === 2 ? row.workflow_note_2 ?? "" : slot === 3 ? row.workflow_note_3 ?? "" : row.workflow_note ?? "";
      pushSheetHistory([{ rowId: row.sku, columnId, before, after: normalizedNote }]);
    }
    return true;
  }, [canEditPlanning, onSkuWorkNoteChange, pushSheetHistory]);

  // Paste and fill both need to know, for an arbitrary "rowId::columnId" key,
  // whether it's one of the few genuinely-editable cells (Con. Qty, CBM,
  // Note) and what to call to write it — everything else is read-only and
  // silently skipped rather than rejected, so a pasted block over a mixed
  // selection still fills in whatever it can.
  const resolveEditableTarget = useCallback((rowId: string, columnId: string): EditableCellTarget | null => {
    if (!canEditPlanning) return null;
    const api = gridRef.current?.api;
    const row = api?.getRowNode(rowId)?.data;
    if (!row) return null;
    // CBM is Workbench's and is edited there: the cell is read-only here.
    if (isTotalAvgColumn(columnId)) return canCreatePlanning ? { kind: "tavg", row, columnId } : null;
    if (columnId === "workflow_note") return { kind: "note", row, slot: 1 };
    if (columnId === "workflow_note_2") return { kind: "note", row, slot: 2 };
    if (columnId === "workflow_note_3") return { kind: "note", row, slot: 3 };
    if (columnId.endsWith("::inb_qty")) {
      const containerName = columnId.slice(0, -"::inb_qty".length);
      const container = containers.find((item) => item.name === containerName);
      // Final (packing_received) remains editable; only containers that have
      // already shipped are locked against Con. Qty changes.
      if (!container || container.status === "baseline" || container.status === "shipped" || !container.container_id) return null;
      const raw = row.containers?.[containerName] ?? {
        item_id: null, cbm_unit: null, inbound_qty: null, open_orders: 0, avail_qty: null,
        allocated_remaining_qty: null, est_sales: 0, backorder: 0, carryover: null, eta: container.eta,
        inv_life: null, est_sod: null, plan_sod: null, cbm: 0,
      };
      return { kind: "qty", row, container, raw };
    }
    return null;
  }, [canEditPlanning, canCreatePlanning, containers]);

  const applyValueToTarget = useCallback(async (
    target: EditableCellTarget,
    rawText: string,
    options: { recordSheetHistory?: boolean } = {},
  ): Promise<boolean> => {
    if (target.kind === "note") {
      return saveWorkNote(target.row, rawText, target.slot, { recordHistory: options.recordSheetHistory });
    }
    const trimmed = rawText.trim();
    if (target.kind === "tavg") {
      const value = trimmed === "" ? null : Number(trimmed.replace(/,/g, ""));
      if (value !== null && (!Number.isFinite(value) || value < 0)) return false;
      return saveTotalAvgCurrent(target.row, value, { columnId: target.columnId, recordHistory: options.recordSheetHistory });
    }
    const numeric = trimmed === "" ? 0 : Number(trimmed.replace(/,/g, ""));
    if (!Number.isFinite(numeric) || numeric < 0) return false;
    return saveQty(target.row, target.container, target.raw, Math.round(numeric), {
      recordHistory: options.recordSheetHistory,
      // "" empties the cell (Delete, a pasted blank); "0" is a typed 0.
      typedZero: trimmed !== "",
    });
  }, [saveQty, saveTotalAvgCurrent, saveWorkNote]);

  const applyClipboardOperation = useCallback(async (
    operations: Array<{ target: EditableCellTarget; value: string }>,
    formatChanges: PlanningFormatHistoryChange[] = [],
  ) => {
    const changes: SheetHistoryChange[] = [];
    const validOperations: Array<{ target: EditableCellTarget; value: string }> = [];
    const seenKeys = new Set<string>();
    for (const { target, value } of operations) {
      const columnId = target.kind === "qty"
        ? `${target.container.name}::inb_qty`
        : target.kind === "tavg"
          ? target.columnId
          : target.slot === 2 ? "workflow_note_2" : target.slot === 3 ? "workflow_note_3" : "workflow_note";
      const key = `${target.row.sku}::${columnId}`;
      if (seenKeys.has(key)) continue;

      let before: string;
      let after: string;
      if (target.kind === "note") {
        after = value.trim().replace(/\s*[\r\n]+\s*/g, " ");
        if (after.length > 200) continue;
        before = target.slot === 2
          ? target.row.workflow_note_2 ?? ""
          : target.slot === 3 ? target.row.workflow_note_3 ?? "" : target.row.workflow_note ?? "";
      } else if (target.kind === "tavg") {
        const numeric = value.trim() === "" ? null : Number(value.trim().replace(/,/g, ""));
        if (numeric !== null && (!Number.isFinite(numeric) || numeric < 0)) continue;
        after = numeric === null ? "" : String(numeric);
        const previous = target.row[`${totalAvgField(target.columnId)}_override`];
        before = previous == null ? "" : String(previous);
      } else {
        const numeric = value.trim() === "" ? 0 : Number(value.trim().replace(/,/g, ""));
        if (!Number.isFinite(numeric) || numeric < 0) continue;
        // As the cell reads, so undo and redo re-enter the same thing: ""
        // for an empty cell, "0" for a typed 0.
        after = conQtyCellText(Math.round(numeric), value.trim() !== "");
        const qtyKey = `${target.row.sku}::${target.container.name}`;
        const override = qtyOverridesRef.current.get(qtyKey);
        before = conQtyCellText(
          conQtyShown(target.row, conQtyParts(target.raw, override)),
          override?.zero_mark ?? target.raw.zero_mark,
        );
      }
      seenKeys.add(key);
      changes.push({ rowId: target.row.sku, columnId, before, after });
      validOperations.push({ target, value: after });
    }
    const results = await Promise.allSettled(
      validOperations.map(({ target, value }) => applyValueToTarget(target, value, { recordSheetHistory: false })),
    );
    const successfulValueChanges = changes.filter((_change, index) => {
      const result = results[index];
      return result?.status === "fulfilled" && result.value;
    });
    if (formatChanges.length) onApplyFormatHistoryChanges?.(formatChanges, "redo");
    pushHistoryEntry({ valueChanges: successfulValueChanges, formatChanges, viewChanges: [] });
    return results;
  }, [applyValueToTarget, onApplyFormatHistoryChanges, pushHistoryEntry]);

  // Formula cells selected in the grid, grouped by formula column. A row only
  // counts when it is in the formula scope, the same rule as the mousedown hook.
  const collectSelectedFormulaRows = useCallback((): Map<FormulaId, string[]> => {
    const rowsByColumn = new Map<FormulaId, string[]>();
    for (const selectedKey of selectedCellsRef.current) {
      const separator = selectedKey.indexOf("::");
      if (separator < 0) continue;
      const sku = selectedKey.slice(0, separator);
      const field = selectedKey.slice(separator + 2);
      if (!isFormulaId(field) || !formulaRows.has(sku)) continue;
      rowsByColumn.set(field, [...(rowsByColumn.get(field) ?? []), sku]);
    }
    return rowsByColumn;
  }, [formulaRows]);

  // Delete on a formula cell blanks its SKU expression, as clearing a sheet
  // cell does. Without this the cell keeps its old result, often 0.
  const clearSelectedFormulaCells = useCallback((): boolean => {
    if (!formulaEditingEnabled) return false;
    const rowsByColumn = collectSelectedFormulaRows();
    if (!rowsByColumn.size) return false;
    onFormulaConfigChange(formulaConfig.map((column) => {
      const rows = rowsByColumn.get(column.id);
      if (!rows) return column;
      const overrides = { ...column.overrides };
      for (const sku of rows) overrides[sku] = "";
      return { ...column, overrides };
    }));
    return true;
  }, [collectSelectedFormulaRows, formulaConfig, formulaEditingEnabled, onFormulaConfigChange]);

  // Delete/Backspace clears Con. Qty, notes, and a T. Avg manual override.
  // CBM remains protected from accidental bulk deletion.
  const collectDeletableTargets = useCallback((): EditableCellTarget[] => {
    const targets: EditableCellTarget[] = [];
    for (const selectedKey of selectedCellsRef.current) {
      const separator = selectedKey.indexOf("::");
      if (separator < 0) continue;
      const editTarget = resolveEditableTarget(
        selectedKey.slice(0, separator),
        selectedKey.slice(separator + 2),
      );
      if (editTarget?.kind === "qty" || editTarget?.kind === "note" || editTarget?.kind === "tavg") targets.push(editTarget);
    }
    return targets;
  }, [resolveEditableTarget]);

  // Shared by the Delete/Backspace shortcut below and the Edit menu's Delete
  // item — same action, two triggers.
  const performDelete = useCallback((): boolean => {
    const clearedFormulas = clearSelectedFormulaCells();
    if (!canEditPlanning || clearingSelectedEditableCellsRef.current) return clearedFormulas;
    const targets = collectDeletableTargets();
    if (!targets.length) return clearedFormulas;
    clearingSelectedEditableCellsRef.current = true;
    void applyClipboardOperation(targets.map((target) => ({ target, value: "" })))
      .finally(() => {
        clearingSelectedEditableCellsRef.current = false;
      });
    return true;
  }, [applyClipboardOperation, canEditPlanning, clearSelectedFormulaCells, collectDeletableTargets]);

  useEffect(() => {
    const handleSelectedEditableCellDelete = (event: KeyboardEvent) => {
      if (event.key !== "Delete" && event.key !== "Backspace") return;
      const focusEl = event.target as HTMLElement | null;
      if (focusEl?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (!performDelete()) return;
      event.preventDefault();
      event.stopPropagation();
    };

    window.addEventListener("keydown", handleSelectedEditableCellDelete, true);
    return () => window.removeEventListener("keydown", handleSelectedEditableCellDelete, true);
  }, [performDelete]);

  useEffect(() => {
    const handleSheetSelectionKeyboard = (event: KeyboardEvent) => {
      if (event.altKey || activeQtyEditorKey) return;
      const focusEl = event.target as HTMLElement | null;
      const active = activeSelectedCellRef.current;
      if (!active || !selectedCellsRef.current.has(`${active.rowId}::${active.columnId}`)) return;

      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key === "ArrowDown") {
        // Formula editing leaves focus in an input. This shortcut means "extend
        // the sheet selection", so leave reference-picking/editing mode before
        // handling it instead of letting the input swallow the key.
        if (focusEl?.closest("input[aria-label='Formula'], input[aria-label='수식']")) {
          gridRef.current?.api.stopEditing();
          focusEl.blur();
        } else if (focusEl?.closest("input, textarea, select, [contenteditable='true']")) {
          return;
        }
        if (!extendSheetCellSelection("ArrowDown", true)) return;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (focusEl?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (event.ctrlKey || event.metaKey) return;

      if (isArrowKey(event.key)) {
        // Range selection must also work while renderers are being recreated.
        const moved = event.shiftKey ? extendSheetCellSelection(event.key) : navigateActiveGridCell(event.key);
        if (!moved) return;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (!canEditPlanning) return;
      const editor = getActiveCellEditor();
      if (!editor) return;
      if (event.key === "F2") {
        editor.open();
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key === "Enter") {
        if (!navigateActiveGridCell("ArrowDown")) return;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const replacementValue = editor.kind === "qty"
        ? (/^\d$/.test(event.key) ? event.key : null)
        : editor.kind === "tavg"
          ? (/^[\d.]$/.test(event.key) ? event.key : null)
          : event.key.length === 1 ? event.key : null;
      if (replacementValue === null) return;
      editor.open(replacementValue);
      event.preventDefault();
      event.stopPropagation();
    };

    window.addEventListener("keydown", handleSheetSelectionKeyboard, true);
    return () => window.removeEventListener("keydown", handleSheetSelectionKeyboard, true);
  }, [canEditPlanning, extendSheetCellSelection, getActiveCellEditor, navigateActiveGridCell]);

  // F2 and a typed character start editing the selected formula cell. The grid
  // does not keep a focused cell after a click, so ag-grid's own key handling
  // would miss these keys.
  const pendingFormulaKeyRef = useRef<string | null>(null);
  // Arrow-key references follow the grid's displayed order, as in a spreadsheet.
  // Rows step through the displayed rows; columns step through the columns that
  // can be referenced. Returns null at the edge of the grid.
  const formulaFieldIdsRef = useRef<Set<string>>(new Set());
  formulaFieldIdsRef.current = new Set(formulaFields.map((field) => field.id));
  const formulaAddress = useCallback((sku: string, field: string): string | null => {
    const api = gridRef.current?.api;
    const row = api?.getRowNode(sku)?.rowIndex;
    const col = api?.getAllDisplayedColumns().findIndex((c) => c.getColId() === field) ?? -1;
    return row != null && col >= 0 ? `${spreadsheetColumnName(col)}${row + 1}` : null;
  }, []);
  const resolveAddresses = useCallback((text: string) => resolveFormulaAddresses(text, (address) => {
    const match = /^([A-Z]+)(\d+)$/.exec(address)!;
    const index = [...match[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
    const api = gridRef.current?.api;
    const field = api?.getAllDisplayedColumns()[index]?.getColId();
    const sku = api?.getDisplayedRowAtIndex(Number(match[2]) - 1)?.data?.sku;
    return field && sku && formulaFieldIdsRef.current.has(field) ? cellReference(sku, field) : null;
  }), []);
  const displayAddresses = useCallback((text: string, sku: string) => displayFormulaAddresses(text, sku, formulaAddress), [formulaAddress]);
  const moveFormulaReference = (from: FormulaReference, direction: FormulaReferenceDirection): FormulaReference | null => {
    const api = gridRef.current?.api;
    if (!api) return null;
    if (direction === "ArrowLeft" || direction === "ArrowRight") {
      const columns = api.getAllDisplayedColumns().map((column) => column.getColId()).filter((id) => formulaFieldIdsRef.current.has(id));
      const index = columns.indexOf(from.field);
      const nextIndex = index + (direction === "ArrowLeft" ? -1 : 1);
      return nextIndex >= 0 && nextIndex < columns.length ? { sku: from.sku, field: columns[nextIndex] } : null;
    }
    const rowIndex = api.getRowNode(from.sku)?.rowIndex;
    if (rowIndex === null || rowIndex === undefined) return null;
    const sku = api.getDisplayedRowAtIndex(rowIndex + (direction === "ArrowUp" ? -1 : 1))?.data?.sku;
    return sku ? { sku, field: from.field } : null;
  };
  // Shows the referenced cell as a spreadsheet address (e.g. C6) and outlines it.
  // Cell elements are marked directly: the highlight covers base and formula
  // columns alike, and the cell style of a base column is not ours to change.
  const [formulaReferenceAddress, setFormulaReferenceAddress] = useState<string | null>(null);
  const paintFormulaReference = (target: FormulaReference | null) => {
    const api = gridRef.current?.api;
    const host = gridHostRef.current;
    if (!api || !host) return;
    host.querySelectorAll(".planning-reference-highlight").forEach((element) => element.classList.remove("planning-reference-highlight"));
    if (!target) { setFormulaReferenceAddress(null); return; }
    const rowIndex = api.getRowNode(target.sku)?.rowIndex;
    const columnIndex = api.getAllDisplayedColumns().findIndex((column) => column.getColId() === target.field);
    if (rowIndex === null || rowIndex === undefined || columnIndex < 0) { setFormulaReferenceAddress(null); return; }
    api.ensureIndexVisible(rowIndex);
    api.ensureColumnVisible(target.field);
    setFormulaReferenceAddress(`${spreadsheetColumnName(columnIndex)}${rowIndex + 1}`);
    requestAnimationFrame(() => {
      host.querySelector(`.ag-row[row-id="${CSS.escape(target.sku)}"] [col-id="${CSS.escape(target.field)}"]`)?.classList.add("planning-reference-highlight");
    });
  };
  useEffect(() => {
    const handleFormulaCellStart = (event: KeyboardEvent) => {
      if (!formulaEditingEnabled || event.altKey || event.ctrlKey || event.metaKey) return;
      const focusEl = event.target as HTMLElement | null;
      if (focusEl?.closest("input, textarea, select, [contenteditable='true']")) return;
      const focusedCell = focusEl?.closest(".ag-cell[col-id]");
      const focusedSku = focusedCell?.closest(".ag-row[row-id]")?.getAttribute("row-id");
      const focusedField = focusedCell?.getAttribute("col-id");
      const active = focusedSku && focusedField ? { rowId: focusedSku, columnId: focusedField } : activeSelectedCellRef.current;
      if (!active || !isFormulaId(active.columnId) || !formulaRows.has(active.rowId)) return;
      const api = gridRef.current?.api;
      if (!api || api.getEditingCells().length) return;
      const typed = event.key.length === 1 ? event.key : null;
      if (event.key !== "F2" && !typed) return;
      const rowIndex = api.getRowNode(active.rowId)?.rowIndex;
      if (rowIndex === null || rowIndex === undefined) return;
      const config = formulaConfig.find((column) => column.id === active.columnId);
      const draft = typed ?? (config ? displayAddresses(formulaForCell(config, active.rowId), active.rowId) : "");
      formulaBarRef.current?.beginDraft(active.rowId, active.columnId, draft);
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener("keydown", handleFormulaCellStart, true);
    return () => window.removeEventListener("keydown", handleFormulaCellStart, true);
  }, [formulaEditingEnabled, formulaRows, formulaConfig, displayAddresses]);

  /** What a copy acts on. Clicking a column's spreadsheet letter selects the
   *  column without selecting any cell — nothing to copy, as far as the cell
   *  selection knows — so that case is expanded here to every row the grid is
   *  currently showing, filters and sort included, which is the column a
   *  reader means when they click its letter. */
  const getClipboardSelection = useCallback((): {
    rowIds: string[];
    columnIds: string[];
    includes: (key: string) => boolean;
  } | null => {
    if (selectedCellsRef.current.size > 0) {
      const bounds = getSelectionBoundsOrdered();
      return bounds ? { ...bounds, includes: (key: string) => selectedCellsRef.current.has(key) } : null;
    }
    const api = gridRef.current?.api;
    if (!api) return null;
    // Either way of picking a column counts as a selection to copy: the column
    // letter above the header selects the whole column, and clicking the
    // header itself selects it for colouring. Both read as "this column is
    // selected", so Ctrl+C should mean the same thing for each.
    const selectedColumns = selectedFullColumnIdsRef.current.size > 0
      ? selectedFullColumnIdsRef.current
      : selectedColumnIdsRef.current;
    if (selectedColumns.size === 0) return null;
    const columnIds = api.getAllDisplayedColumns()
      .map((column) => column.getColId())
      .filter((columnId) => matchesAnyLogicalColumnId(columnId, selectedColumns));
    if (!columnIds.length) return null;
    const rowIds: string[] = [];
    api.forEachNodeAfterFilterAndSort((node) => {
      if (node.data && !node.rowPinned) rowIds.push(node.data.sku);
    });
    if (!rowIds.length) return null;
    return { rowIds, columnIds, includes: () => true };
  }, [getSelectionBoundsOrdered]);

  const getSelectedCellsTsv = useCallback((): string | null => {
    const selection = getClipboardSelection();
    if (!selection) return null;
    const { rowIds, columnIds, includes } = selection;
    return rowIds.map((rowId) => columnIds.map((columnId) => {
      const key = `${rowId}::${columnId}`;
      return includes(key) ? getCellCopyValue(rowId, columnId) : "";
    }).join("\t")).join("\n");
  }, [getCellCopyValue, getClipboardSelection]);

  const getSelectedClipboardPayload = useCallback((): SheetClipboardPayload | null => {
    const selection = getClipboardSelection();
    const text = getSelectedCellsTsv();
    const api = gridRef.current?.api;
    if (!selection || text === null || !api) return null;
    return {
      text,
      formats: selection.rowIds.map((rowId) => {
        const row = api.getRowNode(rowId)?.data;
        return selection.columnIds.map((columnId) => {
          if (!row || !selection.includes(`${rowId}::${columnId}`)) return null;
          return {
            background: columnMenuFillColor(columnId, row) || null,
            textColor: columnMenuTextColor(columnId, row) || null,
          };
        });
      }),
      formulas: selection.rowIds.map((rowId) => selection.columnIds.map((columnId) => {
        if (!selection.includes(`${rowId}::${columnId}`) || !isFormulaId(columnId)) return null;
        const column = formulaConfig.find((candidate) => candidate.id === columnId);
        return column ? { formula: formulaForCell(column, rowId), sourceSku: rowId } : null;
      })),
    };
  }, [columnMenuFillColor, columnMenuTextColor, formulaConfig, getClipboardSelection, getSelectedCellsTsv]);

  const buildCellFormatChanges = useCallback((targets: Array<{
    rowId: string;
    columnId: string;
    format: SheetClipboardFormat;
  }>): PlanningFormatHistoryChange[] => {
    const changes: PlanningFormatHistoryChange[] = [];
    const seen = new Set<string>();
    for (const { rowId, columnId, format } of targets) {
      const key = `${rowId}::${columnId}`;
      if (seen.has(key)) continue;
      seen.add(key);

      changes.push({
        kind: "cell-background",
        key,
        before: cellColorsRef.current[key] ?? null,
        after: format.background,
      });

      const beforeTextFormat = cellTextFormatsRef.current[key] ?? null;
      const nextTextFormat = { ...(beforeTextFormat ?? {}) };
      if (format.textColor) nextTextFormat.color = format.textColor;
      else delete nextTextFormat.color;
      changes.push({
        kind: "cell-text-format",
        key,
        before: beforeTextFormat,
        after: Object.keys(nextTextFormat).length ? nextTextFormat : null,
      });
    }
    return changes;
  }, []);

  const hasEffectiveFormatChanges = useCallback((changes: PlanningFormatHistoryChange[]) =>
    changes.some((change) => JSON.stringify(change.before) !== JSON.stringify(change.after)), []);

  const selectionHasCuttableFormat = useCallback(() => [...selectedCellsRef.current].some((key) =>
    Boolean(cellColorsRef.current[key] || cellTextFormatsRef.current[key]?.color)), []);

  // Shared by the Ctrl+X/C/V shortcuts below and the Cut/Copy/Paste
  // right-click menu (ClipboardContextMenu) — same action, two triggers.
  const performCopy = useCallback(async () => {
    const payload = getSelectedClipboardPayload();
    if (!payload) return;
    await copyText(payload.text)
      .then(() => { sheetClipboardRef.current = payload; })
      .catch(() => toast.error(pick("클립보드에 복사하지 못했습니다.", "Could not copy to the clipboard.")));
  }, [getSelectedClipboardPayload, pick]);

  const performCut = useCallback(async () => {
    if (!canEditPlanning && !formulaEditingEnabled) return;
    const payload = getSelectedClipboardPayload();
    if (!payload) return;
    const hasFormulaTargets = formulaEditingEnabled && collectSelectedFormulaRows().size > 0;
    const operations: Array<{ target: EditableCellTarget; value: string }> = [];
    const formatTargets: Array<{ rowId: string; columnId: string; format: SheetClipboardFormat }> = [];
    for (const key of selectedCellsRef.current) {
      const separator = key.indexOf("::");
      if (separator < 0) continue;
      const rowId = key.slice(0, separator);
      const columnId = key.slice(separator + 2);
      const target = resolveEditableTarget(rowId, columnId);
      if (target) operations.push({ target, value: "" });
      formatTargets.push({ rowId, columnId, format: { background: null, textColor: null } });
    }
    const formatChanges = buildCellFormatChanges(formatTargets);
    if (!operations.length && !hasEffectiveFormatChanges(formatChanges) && !hasFormulaTargets) return;
    await copyText(payload.text)
      .then(() => {
        sheetClipboardRef.current = payload;
        if (hasFormulaTargets) clearSelectedFormulaCells();
        return applyClipboardOperation(operations, formatChanges);
      })
      .catch(() => toast.error(pick("클립보드에 복사하지 못했습니다.", "Could not copy to the clipboard.")));
  }, [applyClipboardOperation, buildCellFormatChanges, canEditPlanning, clearSelectedFormulaCells, collectSelectedFormulaRows, formulaEditingEnabled, getSelectedClipboardPayload, hasEffectiveFormatChanges, pick, resolveEditableTarget]);

  const performPaste = useCallback(async (clipboardText?: string) => {
    if (!canEditPlanning && !formulaEditingEnabled) return;
    const bounds = getSelectionBoundsOrdered();
    if (!bounds) return;
    const api = gridRef.current?.api;
    if (!api) return;

    let text = clipboardText;
    if (text === undefined) {
      try {
        text = await navigator.clipboard.readText();
      } catch {
        toast.error(pick("클립보드 내용을 읽지 못했습니다.", "Could not read the clipboard."));
        return;
      }
    }
    const copiedPayload = sheetClipboardRef.current?.text === text ? sheetClipboardRef.current : null;
    if (!text && !copiedPayload) return;
    const lines = text.replace(/\r/g, "").split("\n");
    if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
    const grid = lines.map((line) => line.split("\t"));
    const isSingleValue = grid.length === 1 && grid[0].length === 1;
    const copiedFormats = copiedPayload?.formats ?? null;
    const copiedFormulas = copiedPayload?.formulas ?? null;

    const operations: Array<{ target: EditableCellTarget; value: string }> = [];
    const formatTargets: Array<{ rowId: string; columnId: string; format: SheetClipboardFormat }> = [];
    const displayedRows: string[] = [];
    api.forEachNodeAfterFilterAndSort((node) => {
      if (node.data && !node.rowPinned) displayedRows.push(node.data.sku);
    });
    const formulaOverrides = new Map<FormulaId, Record<string, string>>();
    const pasteValue = (
      rowId: string,
      columnId: string,
      value: string,
      copiedFormula: SheetClipboardFormula | null,
    ) => {
      if (isFormulaId(columnId)) {
        const column = formulaConfig.find((candidate) => candidate.id === columnId);
        if (!formulaEditingEnabled || !column?.enabled || !formulaRows.has(rowId)) return;
        const overrides = formulaOverrides.get(columnId) ?? { ...column.overrides };
        overrides[rowId] = copiedFormula
          ? shiftFormulaRows(copiedFormula.formula, copiedFormula.sourceSku, rowId, displayedRows)
          : resolveAddresses(value);
        formulaOverrides.set(columnId, overrides);
        return;
      }
      const editTarget = resolveEditableTarget(rowId, columnId);
      if (editTarget) operations.push({ target: editTarget, value });
    };
    if (isSingleValue) {
      const value = grid[0][0];
      const copiedFormat = copiedFormats?.[0]?.[0] ?? null;
      const copiedFormula = copiedFormulas?.[0]?.[0] ?? null;
      for (const key of selectedCellsRef.current) {
        const separator = key.indexOf("::");
        if (separator < 0) continue;
        const rowId = key.slice(0, separator);
        const columnId = key.slice(separator + 2);
        pasteValue(rowId, columnId, value, copiedFormula);
        if (copiedFormat) formatTargets.push({ rowId, columnId, format: copiedFormat });
      }
    } else {
      const displayedColumns = api.getAllDisplayedColumns();
      const startColIndex = displayedColumns.findIndex((column) => column.getColId() === bounds.columnIds[0]);
      const startRowIndex = api.getRowNode(bounds.rowIds[0])?.rowIndex ?? -1;
      if (startColIndex < 0 || startRowIndex < 0) return;
      grid.forEach((line, rowOffset) => {
        const rowNode = api.getDisplayedRowAtIndex(startRowIndex + rowOffset);
        const rowId = rowNode?.data?.sku;
        if (!rowId) return;
        line.forEach((value, colOffset) => {
          const column = displayedColumns[startColIndex + colOffset];
          if (!column) return;
          const columnId = column.getColId();
          pasteValue(rowId, columnId, value, copiedFormulas?.[rowOffset]?.[colOffset] ?? null);
          const copiedFormat = copiedFormats?.[rowOffset]?.[colOffset] ?? null;
          if (copiedFormat) formatTargets.push({ rowId, columnId, format: copiedFormat });
        });
      });
    }
    if (formulaOverrides.size) {
      onFormulaConfigChange(formulaConfig.map((column) => {
        const overrides = formulaOverrides.get(column.id);
        return overrides ? { ...column, overrides } : column;
      }));
    }
    await applyClipboardOperation(operations, buildCellFormatChanges(formatTargets));
  }, [applyClipboardOperation, buildCellFormatChanges, canEditPlanning, formulaConfig, formulaEditingEnabled, formulaRows, getSelectionBoundsOrdered, onFormulaConfigChange, pick, resolveAddresses, resolveEditableTarget]);

  const fillDownFormulaSelection = useCallback((columnId?: FormulaId) => {
    if (!formulaEditingEnabled) return 0;
    const bounds = getSelectionBoundsOrdered();
    if (!bounds) return 0;
    const displayedRows: string[] = [];
    gridRef.current?.api.forEachNodeAfterFilterAndSort((node) => {
      if (node.data && !node.rowPinned) displayedRows.push(node.data.sku);
    });
    const result = fillDownFormulas(formulaConfig, bounds.rowIds, columnId ? [columnId] : bounds.columnIds, selectedCellsRef.current,
      (formula, source, target) => shiftFormulaRows(formula, source, target, displayedRows));
    if (result.count) onFormulaConfigChange(result.config);
    return result.count;
  }, [formulaEditingEnabled, formulaConfig, getSelectionBoundsOrdered, onFormulaConfigChange]);

  const performFillDown = useCallback(() => {
    if (!canEditPlanning) return false;
    const bounds = getSelectionBoundsOrdered();
    if (!bounds || bounds.rowIds.length < 2) return false;
    const filledFormulas = fillDownFormulaSelection();

    const operations: Array<{ target: EditableCellTarget; value: string }> = [];
    for (const columnId of bounds.columnIds) {
      const sourceRowId = bounds.rowIds.find((rowId) => selectedCellsRef.current.has(`${rowId}::${columnId}`));
      if (!sourceRowId) continue;
      const sourceValue = getCellCopyValue(sourceRowId, columnId);
      let passedSource = false;
      for (const rowId of bounds.rowIds) {
        if (!selectedCellsRef.current.has(`${rowId}::${columnId}`)) continue;
        if (!passedSource) {
          passedSource = rowId === sourceRowId;
          continue;
        }
        const target = resolveEditableTarget(rowId, columnId);
        if (target) operations.push({ target, value: sourceValue });
      }
    }
    if (operations.length) void applyClipboardOperation(operations);
    return operations.length > 0 || filledFormulas > 0;
  }, [applyClipboardOperation, canEditPlanning, fillDownFormulaSelection, getCellCopyValue, getSelectionBoundsOrdered, resolveEditableTarget]);

  useEffect(() => {
    const handleCopy = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "c") return;
      const focusEl = event.target as HTMLElement | null;
      if (focusEl?.closest("input, textarea, select, [contenteditable='true']")) return;
      const tsv = getSelectedCellsTsv();
      if (tsv === null) return;
      event.preventDefault();
      void performCopy();
    };
    window.addEventListener("keydown", handleCopy, true);
    return () => window.removeEventListener("keydown", handleCopy, true);
  }, [getSelectedCellsTsv, performCopy]);

  useEffect(() => {
    const handleCut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "x") return;
      const focusEl = event.target as HTMLElement | null;
      if (focusEl?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (!canEditPlanning && !formulaEditingEnabled) return;
      let hasEditableTarget = false;
      for (const key of selectedCellsRef.current) {
        const separator = key.indexOf("::");
        if (separator < 0) continue;
        if (resolveEditableTarget(key.slice(0, separator), key.slice(separator + 2))) {
          hasEditableTarget = true;
          break;
        }
      }
      const hasFormulaTarget = formulaEditingEnabled && collectSelectedFormulaRows().size > 0;
      if (!hasEditableTarget && !hasFormulaTarget && !selectionHasCuttableFormat()) return;
      event.preventDefault();
      event.stopPropagation();
      void performCut();
    };
    window.addEventListener("keydown", handleCut, true);
    return () => window.removeEventListener("keydown", handleCut, true);
  }, [canEditPlanning, collectSelectedFormulaRows, formulaEditingEnabled, performCut, resolveEditableTarget, selectionHasCuttableFormat]);

  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      const focusEl = event.target as HTMLElement | null;
      if (focusEl?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (!canEditPlanning && !formulaEditingEnabled) return;
      const bounds = getSelectionBoundsOrdered();
      if (!bounds) return;
      const text = event.clipboardData?.getData("text/plain");
      if (text === undefined) return;
      event.preventDefault();
      void performPaste(text);
    };
    // ClipboardEvent carries the pasted text directly. This avoids the
    // permission-sensitive navigator.clipboard.readText() path used by the
    // toolbar/context-menu action and makes Ctrl/Cmd+V reliable on a selected
    // grid cell without entering edit mode first.
    window.addEventListener("paste", handlePaste, true);
    return () => window.removeEventListener("paste", handlePaste, true);
  }, [canEditPlanning, formulaEditingEnabled, getSelectionBoundsOrdered, performPaste]);

  useEffect(() => {
    const handleFillDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "d") return;
      const focusEl = event.target as HTMLElement | null;
      if (focusEl?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (!performFillDown()) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", handleFillDown, true);
    return () => window.removeEventListener("keydown", handleFillDown, true);
  }, [performFillDown]);

  const applySheetHistoryEntry = useCallback(async (entry: SheetHistoryEntry, direction: "undo" | "redo") => {
    for (const change of entry.viewChanges) {
      if (change.kind === "viewState") {
        onApplyViewStatePatch?.(direction === "undo" ? change.before : change.after);
        continue;
      }
      if (change.kind === "filter") {
        const value = direction === "undo" ? change.before : change.after;
        setColumnFilters((current) => {
          const next = new Map(current);
          if (value === null) next.delete(change.key);
          else next.set(change.key, value);
          return next;
        });
        continue;
      }
      for (const columnId of change.baseColumnIds) onHideColumn?.(columnId);
      if (change.physicalColumnIds.length) onToggleContainerColumns?.(change.physicalColumnIds);
    }
    const results = await Promise.all(entry.valueChanges.map((change) => {
      const target = resolveEditableTarget(change.rowId, change.columnId);
      if (!target) return Promise.resolve(false);
      const value = direction === "undo" ? change.before : change.after;
      return applyValueToTarget(target, value, { recordSheetHistory: false });
    }));
    if (!results.every(Boolean)) return false;
    if (entry.formatChanges.length) {
      if (!onApplyFormatHistoryChanges) return false;
      onApplyFormatHistoryChanges(entry.formatChanges, direction);
    }
    return true;
  }, [applyValueToTarget, onApplyFormatHistoryChanges, onApplyViewStatePatch, onHideColumn, onToggleContainerColumns, resolveEditableTarget, setColumnFilters]);

  // Shared by the Ctrl+Z/Y shortcut below and the Edit menu's Undo/Redo items
  // — same action, two triggers. Returns whether an entry was actually
  // popped (and thus whether the caller should preventDefault), independent
  // of whether applying it eventually succeeds.
  const runSheetHistoryStep = useCallback((direction: "undo" | "redo"): boolean => {
    if (sheetHistoryBusyRef.current) return false;
    const source = direction === "undo" ? sheetUndoStackRef.current : sheetRedoStackRef.current;
    const nextEntry = source.at(-1);
    if (nextEntry && (nextEntry.valueChanges.length > 0 || nextEntry.formatChanges.length > 0) && !canEditPlanning) return false;
    const entry = source.pop();
    if (!entry) return false;

    sheetHistoryBusyRef.current = true;
    void applySheetHistoryEntry(entry, direction)
      .then((success) => {
        if (success) {
          const destination = direction === "undo" ? sheetRedoStackRef : sheetUndoStackRef;
          destination.current = [...destination.current.slice(-(MAX_SHEET_HISTORY - 1)), entry];
        } else {
          source.push(entry);
        }
      })
      .finally(() => {
        sheetHistoryBusyRef.current = false;
      });
    return true;
  }, [applySheetHistoryEntry, canEditPlanning]);

  const performUndo = useCallback(() => { runSheetHistoryStep("undo"); }, [runSheetHistoryStep]);
  const performRedo = useCallback(() => { runSheetHistoryStep("redo"); }, [runSheetHistoryStep]);

  useEffect(() => {
    const handleSheetHistoryShortcut = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      const direction = key === "y" || (key === "z" && event.shiftKey) ? "redo" : key === "z" ? "undo" : null;
      if (!direction) return;
      const focusEl = event.target as HTMLElement | null;
      if (focusEl?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (!runSheetHistoryStep(direction)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", handleSheetHistoryShortcut, true);
    return () => window.removeEventListener("keydown", handleSheetHistoryShortcut, true);
  }, [runSheetHistoryStep]);

  const autoFill = useCallback(async (
    container: ContainerMeta,
    containerIndex: number,
    force = false,
  ): Promise<void> => {
    if (!canEditPlanning) return;
    if (!container.container_id) return;
    const prevContainer = containers[containerIndex - 1];
    if (!prevContainer) return;
    const nextContainer = containers[containerIndex + 1];
    const nextGapDays = nextContainer
      ? Math.round((new Date(nextContainer.eta).getTime() - new Date(container.eta).getTime()) / 86400000)
      : 0;
    // SC: gap before = days from prev container arrival to this container arrival
    const gapBeforeDays = Math.round(
      (new Date(container.eta).getTime() - new Date(prevContainer.eta).getTime()) / 86400000
    );
    const seasonFactor = seasonalFactorForEta(container.eta, seasonalFactors);

    // CBM already consumed by SKUs that already have Con Qty (skipped in force mode)
    let usedCbm = 0;
    const skuInputs: SkuOrderInput[] = visibleRows
      .filter((r) => {
        const cat = (r.category_code ?? "").toLowerCase();
        if (!checkedBaseCategories(categoryFilter).some((c) => c === cat)) return false;
        // CBM stays a hard gate — the server drops an item without one
        // anyway. Velocity does not: a back order is demand already placed,
        // and the SKUs carrying one are the ones whose sales went to zero
        // because they were out of stock.
        if ((r.cbm_per_unit ?? 0) <= 0) return false;
        if (r.total_avg_curr <= 0 && (r.back ?? 0) >= 0) return false;
        const key = `${r.sku}::${container.name}`;
        const override = qtyOverrides.get(key);
        const existingQty = override !== undefined ? override.inbound_qty ?? 0 : r.containers?.[container.name]?.inbound_qty ?? 0;
        if (!force && existingQty > 0) {
          const cbmUnit = override?.cbm_unit
            ?? r.containers?.[container.name]?.cbm_unit
            ?? r.cbm_per_unit
            ?? 0;
          usedCbm += existingQty * cbmUnit;
          return false; // skip — already has Con Qty
        }
        // Checked after the Con Qty branch so a manually entered quantity on
        // any status still counts against the container's CBM.
        return isAutoOrderSalesStatus(r);
      })
      .map((row) => {
        const isSC = row.category_code === "SC";
        const activeGradient = isSC && gradientSC.length > 0 ? gradientSC : gradient;
        const adjDaily = row.total_avg_curr * seasonFactor;
        const tier = getTier(adjDaily, activeGradient);
        const prev = chainMap.get(row.sku)?.get(prevContainer.name);
        const prevCarryover = prev?.carryover ?? 0;
        // SC Python: pre-deduct gap sales from carryover to get actual stock at this container's arrival
        const remainingAtArrival = isSC
          ? Math.max(0, prevCarryover - adjDaily * gapBeforeDays)
          : prevCarryover;
        return {
          sku: row.sku,
          adj_daily: adjDaily,
          cbm_per_unit: row.cbm_per_unit ?? 0,
          moq: row.moq ?? 1,
          order_multiple: row.order_multiple ?? 1,
          remaining_at_arrival: remainingAtArrival,
          backorder_at_arrival: prev?.backorder ?? 0,
          tier_bonus: tier.bonus,
          use_gap_days: !isSC,
          fixed_target_days: row.replacing_soon_days ?? null,
        };
      });

    const remainingCap = force ? container.cbm_cap : Math.max(0, container.cbm_cap - usedCbm);
    const base = findOptimalBaseTarget(skuInputs, remainingCap, nextGapDays);
    const orders = generateOrders(skuInputs, base, nextGapDays);
    if (orders.length === 0) return;

    if (force) {
      // Local-only update — do not save to DB; user must click Save
      const rowMap = new Map(visibleRows.map((r) => [r.sku, r]));
      setQtyOverrides((cur) => {
        const next = new Map(cur);
        for (const order of orders) {
          const key = `${order.sku}::${container.name}`;
          const raw = rowMap.get(order.sku);
          const cbmUnit = raw?.containers?.[container.name]?.cbm_unit ?? raw?.cbm_per_unit ?? 0;
          next.set(key, {
            inbound_qty: order.qty,
            avail_qty: order.qty,
            cbm: order.qty * cbmUnit,
            cbm_unit: cbmUnit,
            item_id: storedItemIdFor(key, cur, raw?.containers?.[container.name]?.item_id),
            allocated_remaining_qty: raw?.containers?.[container.name]?.allocated_remaining_qty ?? null,
          });
        }
        return next;
      });
      setDirtyContainers((s) => new Set(s).add(container.name));
      return;
    }

    // The optimizer runs here either way; only where the numbers land differs.
    // On a scenario tab they go into that tab's overlay, leaving the real
    // container untouched.
    if (scenario) {
      const res = await fetch(apiPath(`/api/planning/scenarios/${scenario.id}/items`), {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...DEMAND_PLANNING_MUTATION_HEADER },
        body: JSON.stringify({
          items: orders.map((o) => ({
            container_id: container.container_id,
            master_sku: o.sku,
            qty: o.qty,
          })),
        }),
      });
      const saved = await res.json() as { success: boolean };
      if (!saved.success) return;

      const rowMap = new Map(visibleRows.map((r) => [r.sku, r]));
      setQtyOverrides((cur) => {
        const next = new Map(cur);
        for (const order of orders) {
          const raw = rowMap.get(order.sku);
          const cbmUnit = raw?.containers?.[container.name]?.cbm_unit ?? raw?.cbm_per_unit ?? 0;
          next.set(`${order.sku}::${container.name}`, {
            inbound_qty: order.qty,
            avail_qty: order.qty,
            cbm: order.qty * cbmUnit,
            cbm_unit: cbmUnit,
            item_id: undefined,
            allocated_remaining_qty: raw?.containers?.[container.name]?.allocated_remaining_qty ?? null,
          });
        }
        return next;
      });
      return;
    }

    const res = await fetch(apiPath(`/api/planning/containers/${container.container_id}/auto-fill`), {
      method: "POST",
      headers: { "Content-Type": "application/json", ...DEMAND_PLANNING_MUTATION_HEADER },
      body: JSON.stringify({ items: orders.map((o) => ({ sku: o.sku, qty: o.qty })) }),
    });
    const json = await res.json() as { success: boolean; items?: Array<{ sku: string; item_id: number; qty: number; cbm_unit: number; total_cbm: number; allocated_qty: number }> };
    if (!json.success || !json.items) return;

    const rowMap = new Map(visibleRows.map((r) => [r.sku, r]));
    setQtyOverrides((cur) => {
      const next = new Map(cur);
      for (const item of json.items ?? []) {
        const key = `${item.sku}::${container.name}`;
        const raw = rowMap.get(item.sku)?.containers?.[container.name];
        next.set(key, {
          inbound_qty: item.qty,
          avail_qty: item.qty,
          cbm: item.total_cbm,
          cbm_unit: item.cbm_unit,
          item_id: item.item_id,
          allocated_remaining_qty: raw?.allocated_remaining_qty ?? null,
        });
      }
      return next;
    });
  }, [canEditPlanning, categoryFilter, containers, chainMap, visibleRows, gradient, gradientSC, qtyOverrides, scenario, seasonalFactors, storedItemIdFor]);

  const targetCandidateRows = useCallback((): DemandRow[] => {
    const checked = checkedBaseCategories(categoryFilter);
    return rowsInDisplayOrder().filter((row) => {
      const cat = (row.category_code ?? "").toLowerCase();
      if (!checked.some((c) => c === cat)) return false;
      if (!isAutoOrderSalesStatus(row)) return false;
      if ((row.cbm_per_unit ?? 0) <= 0) return false;
      if (row.total_avg_curr <= 0 && (row.back ?? 0) >= 0) return false;
      return true;
    });
  }, [categoryFilter, rowsInDisplayOrder]);

  const autoOrderRowsWithoutCbm = useCallback((): DemandRow[] => {
    const checked = checkedBaseCategories(categoryFilter);
    return rowsInDisplayOrder().filter((row) => {
      const cat = (row.category_code ?? "").toLowerCase();
      return checked.some((c) => c === cat)
        && isAutoOrderSalesStatus(row)
        && (row.cbm_per_unit ?? 0) <= 0
        && row.total_avg_curr > 0;
    });
  }, [categoryFilter, rowsInDisplayOrder]);

  const calculateTargetOrders = useCallback((
    container: ContainerMeta,
    containerIndex: number,
    resolveTarget: (row: DemandRow) => ResolvedSalesTarget,
    capacityMode: CapacityMode,
    options: TargetOrderOptions = {},
  ): TargetOrderPreview => {
    const rounding = options.rounding ?? SKU_ORDER_ROUNDING;
    const onlySkus = options.onlySkus ?? null;
    const prevContainer = containers[containerIndex - 1];
    const capacityCbm = Number(container.cbm_cap) || 0;
    if (!prevContainer) return emptyTargetOrderPreview(capacityCbm);

    const seasonFactor = seasonalFactorForEta(container.eta, seasonalFactors);
    const gapBeforeDays = Math.round(
      (new Date(container.eta).getTime() - new Date(prevContainer.eta).getTime()) / 86400000
    );
    const qtyInContainer = (row: DemandRow, target: ContainerMeta) => {
      const override = qtyOverrides.get(`${row.sku}::${target.name}`);
      const cell = row.containers?.[target.name];
      const qty = override !== undefined ? override.inbound_qty ?? 0 : cell?.inbound_qty ?? 0;
      const cbmUnit = override?.cbm_unit ?? cell?.cbm_unit ?? row.cbm_per_unit ?? 0;
      return { qty, cbmUnit };
    };
    const existingQtyInContainer = (row: DemandRow) => qtyInContainer(row, container);

    // The calculator owns the candidate SKUs' quantities in this container:
    // its result replaces whatever is there, including clearing it. Every
    // other SKU's quantity (other categories, Part / SWC / Hold, rows hidden
    // by a filter) stays and takes its share of the capacity first. Both used
    // to be ignored, so applying added on top of what was already planned and
    // pushed the container past its capacity.
    //
    // With `onlySkus` (the fixed-target dialog's "selected SKUs only") the
    // candidates outside the selection are other SKUs in that sense too:
    // their quantities stay and count toward the capacity.
    const rows = onlySkus
      ? targetCandidateRows().filter((row) => onlySkus.has(row.sku))
      : targetCandidateRows();
    const candidateSkus = new Set(rows.map((row) => row.sku));
    let fixedCbm = 0;
    for (const row of data.rows) {
      if (candidateSkus.has(row.sku)) continue;
      const { qty, cbmUnit } = existingQtyInContainer(row);
      if (qty > 0) fixedCbm += qty * cbmUnit;
    }

    const backordersOnly = { skuCount: 0, orderedSkuCount: 0, qty: 0 };
    const backordersOnlySkus = new Set<string>();
    const candidates: TargetOrderCandidate[] = rows.map((row) => {
      const adjDaily = row.total_avg_curr * seasonFactor;
      const prev = chainMap.get(row.sku)?.get(prevContainer.name);
      // Sets this container's own 1st / 2nd Row components make: inflow the
      // grid adds to the master's Con. Qty, so it is not ordered again.
      const looseSets = looseSetsOrdered(row.sku, container.name);
      // What the grid's chain holds for this container before its own
      // quantity, and the sales it then takes out of it (Est. Sales). The
      // order has to cover both to leave the target inventory life as Carry
      // over. This used to stop at 0 stock (max(0, carryover - gap sales)),
      // so a SKU that sells out before the container lands was ordered its
      // target days alone, and the grid took the sales on the way out of
      // that: a 90-day target read 40 to 76 days (floor mats, 2026-12-04).
      // Fabric 03 is unchanged, since its Est. Sales stop at the stock.
      const prevCarryover = prev?.carryover ?? 0;
      const beforeOwnQty = (prevCarryover > 0 ? prevCarryover : -(prev?.backorder ?? 0)) + looseSets;
      const estimatedSales = sheetContainerEstimatedSales(
        row.sku, gapBeforeDays, row.total_avg_curr ?? 0, seasonFactor, beforeOwnQty, looseSets,
      );
      // Replacing Soon SKUs are fixed at their registered inventory life,
      // whatever the fixed target or sales-range target would give.
      const target: ResolvedSalesTarget = row.replacing_soon_days != null
        ? { targetDays: row.replacing_soon_days, backordersOnly: false }
        : resolveTarget(row);
      let fixedNeed: number | null = null;
      if (target.backordersOnly) {
        // Genuine back orders: the recorded ones (the Back column), less what
        // earlier containers and this container's loose sets already bring.
        // With stock on hand the grid counts a recorded back order as
        // covered, so nothing is owed. Nothing estimated sales build up.
        const onHand = (row.total_stock ?? 0) + (row.back ?? 0);
        let owed = onHand > 0 ? 0 : Math.max(0, -(row.back ?? 0));
        for (const earlier of containers.slice(1, containerIndex)) {
          owed -= qtyInContainer(row, earlier).qty + looseSetsOrdered(row.sku, earlier.name);
        }
        fixedNeed = Math.max(0, owed - looseSets);
        backordersOnly.skuCount += 1;
        backordersOnlySkus.add(row.sku);
      }
      return {
        key: row.sku,
        adjDaily,
        targetDays: target.targetDays,
        backorder: 0,
        remainingAtArrival: beforeOwnQty - estimatedSales,
        ...orderUnitsFor(row.moq, row.order_multiple, rounding),
        cbmUnit: row.cbm_per_unit ?? 0,
        fixedNeed,
      };
    });
    const plan = planTargetOrders(
      candidates,
      capacityMode === "fit" ? Math.max(0, capacityCbm - fixedCbm) : null,
    );

    const orders: TargetOrder[] = [];
    const results: TargetSkuResult[] = [];
    const clears: DemandRow[] = [];
    const shortfalls: TargetShortfall[] = [];
    let replacedSkuCount = 0;
    const replacingSoon: TargetOrderPreview["replacingSoon"] = {
      skuCount: 0, orderedSkuCount: 0, qty: 0, cbm: 0, commonTargetDays: null,
    };
    rows.forEach((row, index) => {
      const qty = plan.qtyByKey.get(row.sku) ?? 0;
      const cbmUnit = row.cbm_per_unit ?? 0;
      const hadQty = existingQtyInContainer(row).qty > 0;
      if (hadQty) replacedSkuCount += 1;
      if (row.replacing_soon_days != null) {
        // Only quote a day count when it applies to every Replacing Soon SKU.
        if (replacingSoon.skuCount === 0) replacingSoon.commonTargetDays = row.replacing_soon_days;
        else if (replacingSoon.commonTargetDays !== row.replacing_soon_days) replacingSoon.commonTargetDays = null;
        replacingSoon.skuCount += 1;
      }
      const candidate = candidates[index];
      // The grid's own Inv. Life for this container: Carry over (never below
      // 0) over the seasonal daily rate. Carry over is what was there before
      // the container's own quantity, less Est. Sales, plus the quantity.
      results.push({
        sku: row.sku,
        avgDaily: row.total_avg_curr ?? 0,
        targetDays: backordersOnlySkus.has(row.sku) ? Number.NaN : candidate.targetDays,
        daysBefore: inventoryLifeDays(Math.max(0, candidate.remainingAtArrival), row.total_avg_curr ?? 0, seasonFactor),
        daysAfter: inventoryLifeDays(Math.max(0, candidate.remainingAtArrival + qty), row.total_avg_curr ?? 0, seasonFactor),
        qty,
      });
      const reason = plan.shortfallByKey.get(row.sku);
      if (reason) {
        shortfalls.push({
          sku: row.sku,
          reason,
          avgDaily: row.total_avg_curr ?? 0,
          targetDays: backordersOnlySkus.has(row.sku) ? Number.NaN : candidate.targetDays,
          plannedDays: candidate.adjDaily > 0
            ? Math.max(0, candidate.remainingAtArrival + qty) / candidate.adjDaily
            : null,
          qty,
        });
      }
      if (qty <= 0) {
        if (hadQty) clears.push(row);
        return;
      }
      orders.push({ row, qty, cbmUnit });
      if (backordersOnlySkus.has(row.sku)) {
        backordersOnly.orderedSkuCount += 1;
        backordersOnly.qty += qty;
      }
      if (row.replacing_soon_days != null) {
        replacingSoon.orderedSkuCount += 1;
        replacingSoon.qty += qty;
        replacingSoon.cbm += qty * cbmUnit;
      }
    });
    // A SKU with no CBM per unit cannot be placed in a container at all, so
    // it never was a candidate. Listed, because it looks like a missed order.
    for (const row of autoOrderRowsWithoutCbm()) {
      shortfalls.push({
        sku: row.sku,
        reason: "no_cbm",
        avgDaily: row.total_avg_curr ?? 0,
        targetDays: row.replacing_soon_days ?? resolveTarget(row).targetDays,
        plannedDays: null,
        qty: 0,
      });
    }

    const totalQty = orders.reduce((sum, order) => sum + order.qty, 0);
    const totalCbm = fixedCbm + orders.reduce((sum, order) => sum + order.qty * order.cbmUnit, 0);
    return {
      orders,
      results,
      clears,
      replacedSkuCount,
      skuCount: orders.length,
      totalQty,
      totalCbm,
      capacityCbm,
      fixedCbm,
      excessCbm: Math.max(0, totalCbm - capacityCbm),
      requiredSkuCount: plan.required.skuCount,
      requiredQty: plan.required.qty,
      requiredCbm: fixedCbm + plan.required.cbm,
      targetScale: plan.targetScale,
      replacingSoon,
      backordersOnly,
      shortfalls,
    };
  }, [autoOrderRowsWithoutCbm, chainMap, containers, data.rows, qtyOverrides, seasonalFactors, targetCandidateRows]);

  const applyTargetOrders = useCallback((container: ContainerMeta, preview: TargetOrderPreview): void => {
    if (!canEditPlanning) return;
    setQtyOverrides((current) => {
      const next = new Map(current);
      for (const { row, qty, cbmUnit } of preview.orders) {
        const key = `${row.sku}::${container.name}`;
        next.set(key, {
          inbound_qty: qty,
          avail_qty: qty,
          cbm: qty * cbmUnit,
          cbm_unit: cbmUnit,
          item_id: storedItemIdFor(key, current, row.containers?.[container.name]?.item_id),
          allocated_remaining_qty: row.containers?.[container.name]?.allocated_remaining_qty ?? null,
        });
      }
      for (const row of preview.clears) {
        const key = `${row.sku}::${container.name}`;
        next.set(key, {
          inbound_qty: null,
          avail_qty: null,
          cbm: null,
          cbm_unit: current.get(key)?.cbm_unit ?? row.containers?.[container.name]?.cbm_unit ?? row.cbm_per_unit ?? null,
          item_id: storedItemIdFor(key, current, row.containers?.[container.name]?.item_id),
          allocated_remaining_qty: null,
          clear_on_save: true,
        });
      }
      return next;
    });
    setDirtyContainers((current) => new Set(current).add(container.name));
  }, [canEditPlanning, storedItemIdFor]);

  const autoFill2 = useCallback((
    container: ContainerMeta,
    containerIndex: number,
    targetDays: number,
    capacityMode: CapacityMode,
    options: TargetOrderOptions = {},
  ): void => {
    applyTargetOrders(
      container,
      calculateTargetOrders(container, containerIndex, () => ({ targetDays, backordersOnly: false }), capacityMode, options),
    );
  }, [applyTargetOrders, calculateTargetOrders]);

  const autoFill3 = useCallback((
    container: ContainerMeta,
    containerIndex: number,
    tiers: TargetTierSettings,
    capacityMode: CapacityMode,
  ): void => {
    applyTargetOrders(
      container,
      calculateTargetOrders(
        container,
        containerIndex,
        (row) => salesTargetForAverage(row.total_avg_curr ?? 0, tiers[targetTierGroupForRow(row)]),
        capacityMode,
      ),
    );
  }, [applyTargetOrders, calculateTargetOrders]);

  // Selected SKUs the calculation can plan: the selection can hold rows that
  // are no candidate (Hold, no sales, another category).
  const fixedTargetSelectedCount = useMemo(() => {
    const selected = fixedTargetDialog?.selectedSkus;
    if (!selected || selected.size === 0) return 0;
    return targetCandidateRows().filter((row) => selected.has(row.sku)).length;
  }, [fixedTargetDialog, targetCandidateRows]);

  const fixedTargetOptions = useMemo<TargetOrderOptions>(() => ({
    rounding: fixedTargetRounding,
    onlySkus: fixedTargetScope === "selected" && fixedTargetSelectedCount > 0
      ? fixedTargetDialog?.selectedSkus ?? null
      : null,
  }), [fixedTargetDialog, fixedTargetRounding, fixedTargetScope, fixedTargetSelectedCount]);

  const fixedTargetPreview = useMemo<TargetOrderPreview>(() => {
    if (!fixedTargetDialog) {
      return emptyTargetOrderPreview();
    }
    return calculateTargetOrders(
      fixedTargetDialog.container,
      fixedTargetDialog.containerIndex,
      () => ({ targetDays: fixedTargetDialog.targetDays, backordersOnly: false }),
      fixedTargetCapacityMode,
      fixedTargetOptions,
    );
  }, [calculateTargetOrders, fixedTargetCapacityMode, fixedTargetDialog, fixedTargetOptions]);

  const backfill3Preview = useMemo<TargetOrderPreview>(() => {
    if (!backfill3Dialog) {
      return emptyTargetOrderPreview();
    }
    return calculateTargetOrders(
      backfill3Dialog.container,
      backfill3Dialog.containerIndex,
      (row) => salesTargetForAverage(row.total_avg_curr ?? 0, backfill3Tiers[targetTierGroupForRow(row)]),
      backfill3CapacityMode,
    );
  }, [backfill3CapacityMode, backfill3Dialog, backfill3Tiers, calculateTargetOrders]);

  const backfill3Groups = useMemo<Array<{ group: TargetTierGroup; skuCount: number }>>(() => {
    if (!backfill3Dialog) return [];
    const counts = new Map<TargetTierGroup, number>();
    for (const row of targetCandidateRows()) {
      const group = targetTierGroupForRow(row);
      counts.set(group, (counts.get(group) ?? 0) + 1);
    }
    const groups = TARGET_TIER_GROUPS
      .filter((group) => counts.has(group))
      .map((group) => ({ group, skuCount: counts.get(group) ?? 0 }));
    return groups.length > 0 ? groups : [{ group: "other", skuCount: 0 }];
  }, [backfill3Dialog, targetCandidateRows]);

  // Per group and per sales range: how many SKUs fall in it and how much of
  // the preview's quantity / CBM it accounts for, so editing a range shows
  // whether it actually moves the estimate.
  const backfill3Breakdown = useMemo<Partial<Record<TargetTierGroup, TargetGroupBreakdown>>>(() => {
    if (!backfill3Dialog) return {};
    const result: Partial<Record<TargetTierGroup, TargetGroupBreakdown>> = {};
    const cellFor = (row: DemandRow) => {
      const group = targetTierGroupForRow(row);
      const tiers = backfill3Tiers[group];
      const entry = result[group] ??= { total: emptyBreakdownCell(), tiers: tiers.map(emptyBreakdownCell) };
      // Replacing Soon SKUs ignore the sales ranges, so they count toward the
      // group total but not toward any range.
      const tierIndex = row.replacing_soon_days != null ? -1 : tierIndexForAverage(row.total_avg_curr ?? 0, tiers);
      return { entry, tierCell: tierIndex >= 0 ? entry.tiers[tierIndex] : null };
    };
    for (const row of targetCandidateRows()) {
      const { entry, tierCell } = cellFor(row);
      entry.total.skuCount += 1;
      if (tierCell) tierCell.skuCount += 1;
    }
    for (const { row, qty, cbmUnit } of backfill3Preview.orders) {
      const { entry, tierCell } = cellFor(row);
      for (const cell of tierCell ? [entry.total, tierCell] : [entry.total]) {
        cell.orderedSkuCount += 1;
        cell.qty += qty;
        cell.cbm += qty * cbmUnit;
      }
    }
    return result;
  }, [backfill3Dialog, backfill3Preview, backfill3Tiers, targetCandidateRows]);


  const buildContainerSaveSummary = useCallback((container: ContainerMeta): string => {
    const rowsBySku = new Map(data.rows.map((row) => [row.sku, row]));
    const lines: string[] = [];
    let totalQty = 0;
    let totalCbm = 0;

    for (const [key, val] of qtyOverrides.entries()) {
      if (!key.endsWith(`::${container.name}`)) continue;
      const qty = val.inbound_qty ?? 0;
      const sku = key.slice(0, -(container.name.length + 2));
      const row = rowsBySku.get(sku);
      const currentQty = row?.containers?.[container.name]?.inbound_qty ?? 0;
      if (qty <= 0) {
        if (val.clear_on_save && currentQty > 0) lines.push(`${sku}: ${currentQty} -> 0 (삭제)`);
        continue;
      }
      const cbmUnit = val.cbm_unit ?? row?.cbm_per_unit ?? 0;
      const cbm = val.cbm ?? qty * cbmUnit;
      const delta = qty - currentQty;

      totalQty += qty;
      totalCbm += cbm;
      lines.push(`${sku}: ${currentQty} -> ${qty} (${delta >= 0 ? "+" : ""}${delta}), CBM ${cbm.toFixed(6)}`);
    }

    if (lines.length === 0) {
      return `${container.name}\n\n저장할 Backfill 수량이 없습니다.\n그래도 변경 상태를 완료 처리하시겠습니까?`;
    }

    return [
      `${container.name} Backfill 저장 전 확인`,
      "",
      `업데이트 SKU: ${lines.length}개`,
      `총 Con. Qty: ${totalQty.toLocaleString()}`,
      `총 CBM: ${totalCbm.toFixed(6)}`,
      "",
      "상세 변경:",
      ...lines,
      "",
      "위 내용으로 저장하시겠습니까?",
    ].join("\n");
  }, [data.rows, qtyOverrides]);

  const saveContainer = useCallback(async (container: ContainerMeta): Promise<void> => {
    if (!canEditPlanning || !container.container_id) return;
    setSavingContainers((s) => new Set(s).add(container.name));
    let saved = false;
    try {
      const items: Array<{ sku: string; qty: number }> = [];
      // Quantities an automatic order calculation cleared. On the live
      // container the stored item is removed; on a scenario tab it becomes an
      // explicit 0 ("ship none of this here").
      const clears: Array<{ sku: string; itemId?: number }> = [];
      for (const [key, val] of qtyOverrides.entries()) {
        if (!key.endsWith(`::${container.name}`)) continue;
        const sku = key.slice(0, -(container.name.length + 2));
        if ((val.inbound_qty ?? 0) > 0) items.push({ sku, qty: val.inbound_qty! });
        else if (val.clear_on_save) clears.push({ sku, itemId: val.item_id ?? qtyServerItemIdsRef.current.get(key) });
      }
      if (items.length === 0 && clears.length === 0) return;
      if (scenario) {
        const response = await fetch(apiPath(`/api/planning/scenarios/${scenario.id}/items`), {
          method: "PUT",
          headers: { "Content-Type": "application/json", ...DEMAND_PLANNING_MUTATION_HEADER },
          body: JSON.stringify({
            items: [...items, ...clears.map((clear) => ({ sku: clear.sku, qty: 0 }))].map((item) => ({
              container_id: container.container_id,
              master_sku: item.sku,
              qty: item.qty,
            })),
          }),
        });
        const result = await response.json().catch(() => null) as { success?: boolean } | null;
        saved = response.ok && result?.success === true;
      } else {
        saved = true;
        if (items.length > 0) {
          const response = await fetch(apiPath(`/api/planning/containers/${container.container_id}/auto-fill`), {
            method: "POST",
            headers: { "Content-Type": "application/json", ...DEMAND_PLANNING_MUTATION_HEADER },
            body: JSON.stringify({ items }),
          });
          const result = await response.json().catch(() => null) as {
            success?: boolean;
            items?: Array<{ sku: string; item_id: number }>;
          } | null;
          saved = response.ok && result?.success === true;
          // Keep the ids of the items this save created. Without them a cell
          // emptied afterwards had no item to delete: it looked cleared and
          // came back on the next load.
          for (const item of saved ? result?.items ?? [] : []) {
            qtyServerItemIdsRef.current.set(`${item.sku}::${container.name}`, item.item_id);
          }
        }
        for (const clear of saved ? clears : []) {
          if (!clear.itemId) continue;
          const response = await fetch(apiPath(`/api/planning/containers/items/${clear.itemId}`), {
            method: "DELETE",
            headers: DEMAND_PLANNING_MUTATION_HEADER,
          });
          const result = await response.json().catch(() => null) as { success?: boolean } | null;
          if (!response.ok || result?.success !== true) { saved = false; break; }
          qtyServerItemIdsRef.current.delete(`${clear.sku}::${container.name}`);
        }
      }
    } finally {
      setSavingContainers((s) => { const n = new Set(s); n.delete(container.name); return n; });
      if (saved) {
        setDirtyContainers((s) => { const n = new Set(s); n.delete(container.name); return n; });
      }
    }
  }, [canEditPlanning, qtyOverrides, scenario]);

  // The full base-column list minus only the group-visibility filter.
  // Compact mode is deliberately NOT filtered out here: turning it on
  // (`handleCompact` in the dashboard) sets `columnVis[id] = false` for
  // every non-compact column directly, the same way individually hiding a
  // column does — so from this component's side, "hidden by the Compact
  // preset" and "hidden via the right-click menu" are the same state, and
  // both get a restore indicator. Shared by pinning and columnDefs below so
  // the two can't disagree about where a hidden run falls.
  const baseCandidates = useMemo(
    () => ALL_COLS.filter((column) => (column.grp === "fix" || groupVis[column.grp])
      && columnAppliesToCategories(column.id, categoryFilter)),
    [categoryFilter, groupVis],
  );

  const baseHiddenRuns = useMemo(() => {
    const runs: { hiddenIds: string[]; hiddenLabels: string[]; startIndex: number }[] = [];
    let pending: typeof baseCandidates = [];
    let startIndex = -1;
    const flush = () => {
      if (!pending.length) return;
      runs.push({
        hiddenIds: pending.map((c) => c.id),
        hiddenLabels: pending.map((c) => c.label.replace("\n", " ")),
        startIndex,
      });
      pending = [];
    };
    baseCandidates.forEach((column, index) => {
      if (columnVis[column.id] === false) {
        if (!pending.length) startIndex = index;
        pending.push(column);
        return;
      }
      flush();
    });
    flush();
    return runs;
  }, [baseCandidates, columnVis]);

  const pinnedBaseColumnLayout = useMemo(() => {
    // Freeze a prefix of the saved display order, not of ALL_COLS. Formula
    // columns must participate too: otherwise dragging Y into the frozen M
    // position is immediately undone when applyColumnState unpins it again.
    const candidates: Array<{ id: string; w: number }> = [
      ...baseCandidates,
      ...formulaConfig.filter((column) => column.enabled).map((column) => ({ id: column.id, w: 140 })),
    ];
    const rank = new Map(columnOrder.map((id, index) => [id, index]));
    const visibleBaseColumns = candidates
      .filter((column) => columnVis[column.id] !== false)
      .map((column, index) => ({ ...column, rank: rank.get(column.id) ?? columnOrder.length + index }))
      .sort((a, b) => a.rank - b.rank);
    const freezeIndex = visibleBaseColumns.findIndex((column) => column.id === freezeUntil);
    if (freezeIndex < 0) return { ids: [] as string[], widths: {} as Record<string, number>, width: 0 };

    const pinnedColumns = visibleBaseColumns.slice(0, freezeIndex + 1);
    const desiredWidths = Object.fromEntries(
      pinnedColumns.map((column) => [
        column.id,
        columnWidths[column.id] ?? baseColumnWidth(column),
      ] as const),
    ) as Record<string, number>;
    const desiredPinnedWidth = Object.values(desiredWidths).reduce((total, width) => total + width, 0);

    return {
      ids: pinnedColumns.map((column) => column.id),
      widths: desiredWidths,
      width: desiredPinnedWidth,
    };
  }, [baseCandidates, columnOrder, columnVis, columnWidths, formulaConfig, freezeUntil]);

  // Restore-arrow anchors: rather than reserving a column of its own, a
  // hidden run's restore arrow rides on the header of the real column right
  // after it (or, for a run with nothing after — hiding the last columns —
  // the real column right before it). At most one marker per side per real
  // column; two runs separated by exactly one visible column both anchor to
  // that column, one on each side.
  const baseRestoreMarkers = useMemo(() => {
    const left = new Map<string, HideGapRestoreInfo>();
    const right = new Map<string, HideGapRestoreInfo>();
    for (const run of baseHiddenRuns) {
      const onRestore = () => {
        pushViewHistory([{ kind: "columnVisibility", baseColumnIds: run.hiddenIds, physicalColumnIds: [] }]);
        run.hiddenIds.forEach((id) => onHideColumn?.(id));
      };
      const afterId = baseCandidates[run.startIndex + run.hiddenIds.length]?.id;
      if (afterId) { left.set(afterId, { hiddenLabels: run.hiddenLabels, onRestore }); continue; }
      const beforeId = baseCandidates[run.startIndex - 1]?.id;
      if (beforeId) right.set(beforeId, { hiddenLabels: run.hiddenLabels, onRestore });
    }
    return { left, right };
  }, [baseCandidates, baseHiddenRuns, onHideColumn, pushViewHistory]);

  const gridMinWidth = Math.max(
    gridWidth,
    pinnedBaseColumnLayout.width + [...referenceColumns.values()].reduce((sum, w) => sum + w, 0) + MIN_SCROLLABLE_CENTER_WIDTH,
  );
  const columnDefs = useMemo<Array<AgColDef<DemandRow> | ColGroupDef<DemandRow>>>(() => {
    const pinnedBaseColumnIdSet = new Set(pinnedBaseColumnLayout.ids);

    const dataForContainer = (row: DemandRow, container: ContainerMeta) => containerCellData(
      row, container, qtyOverridesRef.current.get(`${row.sku}::${container.name}`),
      row.pinned ? undefined : chainMapRef.current.get(row.sku)?.get(container.name),
    );
    const formatForCell = (params: CellClassParams<DemandRow>, key: string, columnId: string) => {
      const row = params.data;
      if (!row) return null;
      return conditionalFormatForCell(conditionalFormatRulesRef.current, key, columnId, params.value, (source) => {
        if (isFormulaId(source)) {
          if (!formulaConfig.some((column) => column.id === source && column.enabled)) return undefined;
          const result = formulaEvaluator.evaluate(row.sku, source);
          return result.error ?? result.value;
        }
        if (source === "cbm") return row.cbm_per_unit ? row.cbm_per_unit.toFixed(6) : "";
        return readFormatSource(source, row, params.node.rowIndex ?? 0, data.containers, (container) => dataForContainer(row, container));
      }, () => !row.pinned && categoryCodeForRow(row) === "CC");
    };

    const buildRealBaseColDef = (column: (typeof baseCandidates)[number]): AgColDef<DemandRow> => {
      const shouldPin = pinnedBaseColumnIdSet.has(column.id);
      const isWrappingColumn = (WRAPPING_ROW_COLUMN_IDS as readonly string[]).includes(column.id);
      const width = shouldPin
        ? pinnedBaseColumnLayout.widths[column.id]
        : columnWidths[column.id] ?? baseColumnWidth(column);
      const defaultHeaderName = column.id === "tavg_p"
        ? "T. Avg 이전"
        : column.id === "tavg_r"
          ? "T. Avg 실제"
          : column.id === "tavg_c"
            ? "T. Avg 현재"
            : column.label.replace("\n", " ");
      const headerName = isFormulaId(column.id) ? column.label : columnHeaderNames[column.id] ?? defaultHeaderName;
      return {
        colId: column.id,
        headerName,
        headerTooltip: labelWithSalesWindowWeight(column.id, column.label.replace("\n", " "), salesWindowWeights),
        width,
        minWidth: Math.min(36, column.w),
        sortable: false,
        comparator: column.sortVal
          ? (_a, _b, nodeA, nodeB) => {
              const a = nodeA.data ? column.sortVal!(nodeA.data) : null;
              const b = nodeB.data ? column.sortVal!(nodeB.data) : null;
              if (a === b) return 0;
              if (a === null || a === undefined) return -1;
              if (b === null || b === undefined) return 1;
              if (typeof a === "number" && typeof b === "number") return a - b;
              return String(a).localeCompare(String(b));
            }
          : undefined,
        pinned: shouldPin ? "left" : undefined,
        // Marked on every row height; the CSS rule that acts on it is gated by
        // the wrapper's data-row-wrap, so nothing changes at the default height.
        ...(isWrappingColumn ? { wrapText: true, cellClass: "planning-wrap-cell" } : {}),
        // The editable T.Avg renderer carries its own title; read-only users
        // get the same explanation through the grid tooltip.
        ...(column.id === "tavg_c" && !canCreatePlanning
          ? { tooltipValueGetter: (params: ITooltipParams<DemandRow>) => params.data?.total_avg_curr_min_applied
              ? minSalesAppliedTitle(params.data, pick)
              : salesHoldTitle(params.data, pick) ?? undefined }
          : {}),
        valueGetter: (params) => {
          if (!params.data) return "";
          if (column.id === "cbm") {
            return params.data.cbm_per_unit ? params.data.cbm_per_unit.toFixed(6) : "";
          }
          return column.val(params.data, params.node?.rowIndex ?? 0, urgStatus(params.data));
        },
        cellRenderer: column.id === "row_num"
          ? RowHeightHandleCellRenderer
          : column.id === "sku"
          ? SkuCellRenderer
          : column.id === "inb_lst"
            ? CopyableCellRenderer
            : isTotalAvgColumn(column.id) && canCreatePlanning
              ? TotalAvgCurrentCellRenderer
              : workNoteSlotForColumnId(column.id) !== null && canEditPlanning
                ? WorkNoteCellRenderer
                : CellRenderer,
        cellRendererParams: column.id === "row_num"
          ? {
              fallbackRowHeight: () => rowHeightRef.current,
              getResizeTargets: selectedRowResizeTargets,
              onResizeStart: () => { rowResizeActiveRef.current = true; },
              onResizeEnd: () => { rowResizeActiveRef.current = false; },
              onCommit: (skus: string[], height: number) => onRowHeightsChangeRef.current?.(skus, height),
              resizeLabel: pick("드래그하여 행 높이 조절 (선택한 행 전체)", "Drag to resize the selected rows"),
            }
          : column.id === "sku"
          ? (params: ICellRendererParams<DemandRow, CellContent>) => ({
              sku: params.data?.sku ?? "",
              memo: params.data ? (skuCellNotes[params.data.sku] ?? params.data.memo ?? null) : null,
              onMemoSave: params.data && onSkuCellNoteChange
                ? (memo: string) => saveMemo(params.data!, memo)
                : undefined,
              onCopySelection: performCopy,
            })
          : column.id === "inb_lst"
            ? (params: ICellRendererParams<DemandRow, CellContent>) => ({
                copyValue: params.data?.containers_list ?? "",
                label: "Containers List",
              })
          : isTotalAvgColumn(column.id) && canCreatePlanning
            ? (params: ICellRendererParams<DemandRow, CellContent>) => ({
                onSave: (value: number | null) => params.data
                  ? saveTotalAvgCurrent(params.data, value, { columnId: column.id })
                  : Promise.resolve(false),
                onRequestEdit: handleQtyEditRequest,
                onSelectCell: selectSingleGridCell,
              })
          : workNoteSlotForColumnId(column.id) !== null && canEditPlanning
            ? (params: ICellRendererParams<DemandRow, CellContent>) => ({
                onSave: (note: string) => params.data
                  ? saveWorkNote(params.data, note, workNoteSlotForColumnId(column.id) ?? 1)
                  : Promise.resolve(false),
                onRequestEdit: handleQtyEditRequest,
                onSelectCell: selectSingleGridCell,
              })
          : undefined,
        headerStyle: () => headerStyleForColor(columnColors[column.id]?.header, columnTextFormatsRef.current[column.id]?.header),
        headerClass: () => [
          columnTextFormatsRef.current[column.id]?.header?.color ? "planning-user-header-text-color" : "",
          baseRestoreMarkers.left.has(column.id) || baseRestoreMarkers.right.has(column.id) ? "planning-hidegap-header" : "",
        ].filter(Boolean).join(" "),
        headerComponent: SelectableHeader,
        headerComponentParams: {
          selectionId: column.id,
          isSelected: () => selectedColumnIdsRef.current.has(column.id),
          subscribeSelection,
          onSelect: handleColumnHeaderSelectFast,
          isFullColumnSelected: () => selectedFullColumnIdsRef.current.has(column.id),
          onFullColumnSelect: handleFullColumnSelectFast,
          onRename: isFormulaId(column.id)
            ? (id: string, name: string) => { if (formulaEditingEnabled) onFormulaConfigChange(formulaConfig.map((c) => c.id === id ? { ...c, name: name.trim().slice(0, 60) || c.name } : c)); }
            : onColumnHeaderRename ?? (() => {}),
          getHeaderHeight: () => headerHeightRef.current,
          onHeaderHeightCommit: (height: number) => onHeaderHeightChangeRef.current?.(height),
          headerResizeLabel: pick("드래그하여 헤더 높이 조절", "Drag to resize the header row"),
          isFiltered: columnFilters.has(column.id),
          onRightClick: (x: number, y: number) => setColumnMenu({ x, y, key: column.id, label: headerName }),
          shouldPreserveContextSelection,
          showMenuButton: false,
          restoreMarkerLeft: baseRestoreMarkers.left.get(column.id),
          restoreMarkerRight: baseRestoreMarkers.right.get(column.id),
        },
        cellClassRules: {
          "planning-status-cell": () => column.id === "status",
          "planning-conditional-format": (params) => {
            const key = cellColorKey(params.data?.sku, column.id);
            return formatForCell(params, key, column.id) !== null;
          },
          "planning-user-text-color": (params) => {
            const key = cellColorKey(params.data?.sku, column.id);
            return Boolean(cellTextFormatsRef.current[key]?.color ?? columnTextFormatsRef.current[column.id]?.cell?.color);
          },
          "planning-user-font-weight": (params) => {
            const key = cellColorKey(params.data?.sku, column.id);
            return (cellTextFormatsRef.current[key]?.bold ?? columnTextFormatsRef.current[column.id]?.cell?.bold) !== undefined;
          },
          "planning-user-font-size": (params) => {
            const key = cellColorKey(params.data?.sku, column.id);
            return (cellTextFormatsRef.current[key]?.fontSize ?? columnTextFormatsRef.current[column.id]?.cell?.fontSize) !== undefined;
          },
        },
        cellStyle: (params) => {
          const key = cellColorKey(params.data?.sku, column.id);
          const selected = selectedCellsRef.current.has(key);
          const fullColumnSelected = selectedFullColumnIdsRef.current.has(column.id);
          const textFormat = { ...(columnTextFormatsRef.current[column.id]?.cell ?? {}), ...(cellTextFormatsRef.current[key] ?? {}) };
          const conditionalFormat = formatForCell(params, key, column.id);
          const conditionalDecoration = conditionalFormat
            ? [conditionalFormat.underline ? "underline" : "", conditionalFormat.strikethrough ? "line-through" : ""].filter(Boolean).join(" ")
            : undefined;
          return {
            backgroundColor: selected
              ? SELECTED_CELL_FILL
              : conditionalFormat?.fillColor
                ? conditionalFormat.fillColor
              : changedAdsFill(column.id, params.data as unknown as Record<string, unknown>)
                ? CHANGED_ADS_FILL
              : column.id === "tavg_c" && params.data?.total_avg_curr_min_applied
                ? MIN_SALES_APPLIED_FILL
              : column.id === "tavg_c" && salesHoldFill(params.data)
                ? salesHoldFill(params.data)!
              : (column.id === "fm_front" && isSharedFloorMatComponent(params.data?.fm_set?.frontSku, "front"))
                || (column.id === "fm_rear" && isSharedFloorMatComponent(params.data?.fm_set?.rearSku, "rear"))
                // The 3rd Row cell can list several SKUs: one shared SKU marks the cell.
                || (column.id === "fm_third" && (params.data?.fm_set?.thirdRows ?? []).some((third) => isSharedFloorMatComponent(third.sku, "third")))
                ? SHARED_COMPONENT_FILL
                : cellColors[key] ?? columnColors[column.id]?.cell ?? TINT_COLORS[column.tint] ?? "#fff",
            color: conditionalFormat?.textColor ?? textFormat.color ?? "#000000",
            fontSize: conditionalFormat?.fontSize ?? textFormat.fontSize ?? 11,
            fontWeight: conditionalFormat?.bold !== undefined ? (conditionalFormat.bold ? 700 : 400) : textFormat.bold !== undefined ? (textFormat.bold ? 700 : 400) : 400,
            ...(conditionalFormat?.italic !== undefined ? { fontStyle: conditionalFormat.italic ? "italic" : "normal" } : {}),
            ...(conditionalDecoration ? { textDecoration: conditionalDecoration } : conditionalFormat && (conditionalFormat.underline === false || conditionalFormat.strikethrough === false) ? { textDecoration: "none" } : {}),
            textAlign: "center",
            ...(column.align === "num" ? { fontFamily: "ui-monospace, SFMono-Regular, Consolas, monospace" } : {}),
            ...(selected
              ? selectionEdgeStyle(params.api, params.node.rowIndex, params.data?.sku, column.id, selectedCellsRef.current)
              : formulaDependencyRefs.current.has(key)
                ? formulaReferenceEdgeStyle(formulaDependencyRefs.current.get(key))
              : fullColumnSelected
                ? { boxShadow: "inset 1px 0 #2563EB, inset -1px 0 #2563EB" }
                : {}),
          };
        },
      };
    };

    const groups: Array<AgColDef<DemandRow> | ColGroupDef<DemandRow>> = [];
    let currentGroupId: string | null = null;
    let currentGroupChildren: AgColDef<DemandRow>[] = [];

    const flushGroup = () => {
      if (currentGroupId === null || currentGroupChildren.length === 0) return;
      const groupId = currentGroupId;
      const groupColumnIds = currentGroupChildren
        .map((column) => column.colId)
        .filter((id): id is string => Boolean(id));
      // Every stock column has a total. In any other group only a column
      // that has one (Back) shows it, and the rest hold their width empty.
      const hasTotals = groupId === "stock" || groupColumnIds.some((columnId) => inventoryColumnTotals.has(columnId));
      const totalColumns: ContainerTotalColumn[] = hasTotals
        ? groupColumnIds.map((columnId) => {
            const column = baseCandidates.find((candidate) => candidate.id === columnId);
            return {
              id: columnId,
              columnId,
              width: columnWidths[columnId] ?? column?.w ?? 50,
              total: inventoryColumnTotals.get(columnId),
            };
          })
        : [];
      const groupHeaderName = columnHeaderNames[`group:${groupId}`] ?? GROUP_LABELS[groupId] ?? groupId;
      groups.push({
        groupId,
        headerName: groupHeaderName,
        headerGroupComponent: EditableGroupHeader,
        headerGroupComponentParams: {
          selectionId: `group:${groupId}`,
          onRename: onColumnHeaderRename ?? (() => {}),
          onRightClick: (x: number, y: number) => {
            setColumnMenu(null);
            setFilterOpenKey(null);
            setGroupMenu({ x, y, label: groupHeaderName, columnIds: groupColumnIds });
          },
          totalColumns,
        },
        children: currentGroupChildren,
      });
      currentGroupChildren = [];
    };

    for (const column of baseCandidates) {
      if (columnVis[column.id] === false) continue;
      if (column.grp !== currentGroupId) { flushGroup(); currentGroupId = column.grp; }
      currentGroupChildren.push(buildRealBaseColDef(column));
    }
    flushGroup();

    const formulaColumns = formulaConfig.filter((c) => c.enabled).map((c): AgColDef<DemandRow> => {
      const base = buildRealBaseColDef({
        id: c.id, label: c.name, grp: "fix", w: 140, align: "num", tint: "", gh: "gh-fix",
        val: (row) => { if (row.pinned) return ""; const result = formulaEvaluator.evaluate(row.sku, c.id); return result.error ?? (typeof result.value === "boolean" ? String(result.value).toUpperCase() : result.value ?? ""); },
      });
      return {
        ...base,
        hide: columnVis[c.id] === false,
        // F2, Enter, double-click and typing all start this editor, as in a sheet.
        editable: (params) => formulaEditingEnabled && !params.data?.pinned,
        cellEditor: FormulaCellEditor,
        cellEditorParams: {
          formulaFor: (sku: string) => displayAddresses(formulaForCell(c, sku), sku),
          addressFor: formulaAddress,
          onDraftChange: (sku: string, field: string, text: string) => formulaBarRef.current?.syncDraft(sku, field, text),
          pendingKey: () => pendingFormulaKeyRef.current,
          clearPendingKey: () => { pendingFormulaKeyRef.current = null; },
          columnId: c.id,
          moveReference: moveFormulaReference,
          onReferenceChange: paintFormulaReference,
        } as Partial<FormulaCellEditorProps>,
        valueSetter: (params) => {
          if (!formulaEditingEnabled || !params.data) return false;
          const sku = params.data.sku;
          const text = resolveAddresses(String(params.newValue ?? ""));
          onFormulaConfigChange(formulaConfig.map((column) => column.id === c.id
            ? { ...column, overrides: { ...column.overrides, [sku]: text } }
            : column));
          // The grid reads the new expression on the next render, so refresh after it.
          const { api, node } = params;
          if (node) requestAnimationFrame(() => api.refreshCells({ rowNodes: [node], columns: [c.id], force: true }));
          return true;
        },
        tooltipValueGetter: (params) => params.data && !params.data.pinned ? `${displayAddresses(formulaForCell(c, params.data.sku), params.data.sku)}${formulaEvaluator.evaluate(params.data.sku, c.id).error ? ` — ${formulaEvaluator.evaluate(params.data.sku, c.id).error}` : ""}` : "",
      };
    });
    if (formulaColumns.length) groups.push({ groupId: "custom-formulas", headerName: pick("사용자 계산", "Custom calculations"), headerGroupComponent: FormulaGroupHeader, headerClass: "planning-formula-group-header", children: formulaColumns });

    if (groupVis.con) {
      // Render order: baseline first, then all real containers.
      const renderOrder = [
        ...containers.filter((c) => c.status === "baseline"),
        ...containers.filter((c) => c.status !== "baseline"),
      ];
      for (const [containerIndex, container] of renderOrder.entries()) {
        if (container.status === "baseline" && hiddenBases.has("Base")) continue;
        const baseline = container.status === "baseline";
        const qtyEditable = canEditPlanning && !baseline && container.status !== "shipped";
        const globallyVisibleSubColumns = conCandidates.filter((column) => columnVis[`con:${column.id}`] !== false);
        const containerHiddenRuns: { hiddenIds: string[]; hiddenLabels: string[]; startIndex: number }[] = [];
        let pendingHiddenColumns: typeof globallyVisibleSubColumns = [];
        let hiddenRunStartIndex = -1;
        const flushContainerHiddenRun = () => {
          if (!pendingHiddenColumns.length) return;
          containerHiddenRuns.push({
            hiddenIds: pendingHiddenColumns.map((column) => column.id),
            hiddenLabels: pendingHiddenColumns.map((column) => column.label.replace("\n", " ")),
            startIndex: hiddenRunStartIndex,
          });
          pendingHiddenColumns = [];
        };
        globallyVisibleSubColumns.forEach((column, index) => {
          if (hiddenContainerColumns.has(`${container.name}::${column.id}`)) {
            if (!pendingHiddenColumns.length) hiddenRunStartIndex = index;
            pendingHiddenColumns.push(column);
          } else {
            flushContainerHiddenRun();
          }
        });
        flushContainerHiddenRun();
        const containerRestoreMarkers = { left: new Map<string, HideGapRestoreInfo>(), right: new Map<string, HideGapRestoreInfo>() };
        for (const run of containerHiddenRuns) {
          const onRestore = () => {
            const physicalColumnIds = run.hiddenIds.map((id) => `${container.name}::${id}`);
            pushViewHistory([{ kind: "columnVisibility", baseColumnIds: [], physicalColumnIds }]);
            onToggleContainerColumns?.(physicalColumnIds);
          };
          const afterId = globallyVisibleSubColumns[run.startIndex + run.hiddenIds.length]?.id;
          if (afterId) {
            containerRestoreMarkers.left.set(afterId, { hiddenLabels: run.hiddenLabels, onRestore });
            continue;
          }
          const beforeId = globallyVisibleSubColumns[run.startIndex - 1]?.id;
          if (beforeId) containerRestoreMarkers.right.set(beforeId, { hiddenLabels: run.hiddenLabels, onRestore });
        }

        const buildRealSubColDef = (column: (typeof conCandidates)[number]): AgColDef<DemandRow> => {
          const physicalColumnId = `${container.name}::${column.id}`;
          const sharedColumnId = `con:${column.id}`;
          return ({
          // headerClass (text-color + start/end boundary) is assigned in the
          // combined post-pass below, once each column's final index in the
          // real+indicator list is known.
          headerStyle: () => headerStyleForColor(
            columnColors[physicalColumnId]?.header ?? columnColors[sharedColumnId]?.header,
            columnTextFormatsRef.current[physicalColumnId]?.header ?? columnTextFormatsRef.current[sharedColumnId]?.header,
          ),
          colId: physicalColumnId,
          pinned: referenceColumns.has(physicalColumnId) ? "left" : null,
          lockPinned: true,
          suppressMovable: referenceColumns.has(physicalColumnId),
          headerName: columnHeaderNames[`con:${column.id}`] ?? (column.id === "oo"
            ? "Open Ord"
            : column.id === "remaining"
              ? "Rem. Qty"
              : column.label.replace("\n", " ")),
          headerTooltip: column.label.replace("\n", " "),
          headerComponent: SelectableHeader,
          headerComponentParams: {
            selectionId: physicalColumnId,
            renameId: sharedColumnId,
            isSelected: () => selectedColumnIdsRef.current.has(physicalColumnId),
            subscribeSelection,
            onSelect: handleColumnHeaderSelectFast,
            isFullColumnSelected: () => selectedFullColumnIdsRef.current.has(physicalColumnId),
            onFullColumnSelect: handleFullColumnSelectFast,
            onRename: onColumnHeaderRename ?? (() => {}),
            getHeaderHeight: () => headerHeightRef.current,
            onHeaderHeightCommit: (height: number) => onHeaderHeightChangeRef.current?.(height),
            headerResizeLabel: pick("드래그하여 헤더 높이 조절", "Drag to resize the header row"),
            isFiltered: columnFilters.has(`${container.name}::${column.id}`),
            onRightClick: (x: number, y: number) => setColumnMenu({
              x, y,
              key: `${container.name}::${column.id}`,
              label: `${container.name} · ${column.label.replace("\n", " ")}`,
            }),
            shouldPreserveContextSelection,
            restoreMarkerLeft: containerRestoreMarkers.left.get(column.id) ?? conRestoreMarkers.left.get(column.id),
            restoreMarkerRight: containerRestoreMarkers.right.get(column.id) ?? conRestoreMarkers.right.get(column.id),
          },
          sortable: false,
          width: referenceColumns.get(physicalColumnId) ?? columnWidths[physicalColumnId] ?? containerColumnWidth(column),
          valueGetter: (params) => {
            if (!params.data) return "";
            const value = dataForContainer(params.data, container);
            return column.val(value, container, params.data);
          },
          comparator: column.id === "life" || column.id === "inb_qty" || column.id === "avail" || column.id === "est" || column.id === "cbo" || column.id === "carry" || column.id === "remaining"
            ? (_a, _b, nodeA, nodeB) => {
                const getNum = (node: typeof nodeA): number => {
                  if (!node.data) return -1;
                  const key = `${node.data.sku}::${container.name}`;
                  const raw = node.data.containers?.[container.name];
                  const chain = chainMapRef.current.get(node.data.sku)?.get(container.name);
                  const override = qtyOverridesRef.current.get(key);
                  const merged = { ...raw, ...override, ...chain };
                  if (column.id === "life") return merged.inv_life ?? -1;
                  if (column.id === "inb_qty") return conQtyShown(node.data, conQtyParts(raw, override));
                  if (column.id === "avail") return merged.avail_qty ?? -1;
                  if (column.id === "est") return merged.est_sales ?? -1;
                  if (column.id === "cbo") return merged.backorder ?? -1;
                  if (column.id === "carry") return merged.carryover ?? -1;
                  if (column.id === "remaining") return remQtyShown(node.data, conQtyParts(raw, override), container.status === "baseline");
                  return -1;
                };
                return getNum(nodeA) - getNum(nodeB);
              }
            : undefined,
          cellRenderer: column.id === "inb_qty" && qtyEditable ? QtyCellRenderer : CellRenderer,
          cellRendererParams: column.id === "inb_qty" && qtyEditable ? (params: ICellRendererParams<DemandRow, CellContent>) => {
            const row = params.data;
            if (!row) return { onSave: async () => false };
            const raw = row.containers?.[container.name] ?? {
              item_id: null, cbm_unit: null, inbound_qty: null, open_orders: 0, avail_qty: null,
              allocated_remaining_qty: null, est_sales: 0, backorder: 0, carryover: null, eta: container.eta,
              inv_life: null, est_sod: null, plan_sod: null, cbm: 0,
            };
            return {
              onSave: (qty: number, typedZero: boolean) => saveQty(row, container, raw, qty, { typedZero }),
              onRequestEdit: handleQtyEditRequest,
              onSelectCell: selectSingleGridCell,
              onContextMenuRequest: handleQtyContextMenu,
            };
          } : undefined,
          cellClassRules: {
            "planning-conditional-format": (params) => {
              const columnId = `${container.name}::${column.id}`;
              const key = cellColorKey(params.data?.sku, columnId);
              return formatForCell(params, key, columnId) !== null;
            },
            "planning-user-text-color": (params) => {
              const columnId = `${container.name}::${column.id}`;
              const key = cellColorKey(params.data?.sku, columnId);
              return Boolean(cellTextFormatsRef.current[key]?.color
                ?? columnTextFormatsRef.current[physicalColumnId]?.cell?.color
                ?? columnTextFormatsRef.current[sharedColumnId]?.cell?.color);
            },
            "planning-user-font-weight": (params) => {
              const columnId = `${container.name}::${column.id}`;
              const key = cellColorKey(params.data?.sku, columnId);
              return (cellTextFormatsRef.current[key]?.bold
                ?? columnTextFormatsRef.current[physicalColumnId]?.cell?.bold
                ?? columnTextFormatsRef.current[sharedColumnId]?.cell?.bold) !== undefined;
            },
            "planning-user-font-size": (params) => {
              const columnId = `${container.name}::${column.id}`;
              const key = cellColorKey(params.data?.sku, columnId);
              return (cellTextFormatsRef.current[key]?.fontSize
                ?? columnTextFormatsRef.current[physicalColumnId]?.cell?.fontSize
                ?? columnTextFormatsRef.current[sharedColumnId]?.cell?.fontSize) !== undefined;
            },
          },
          cellStyle: (params) => {
            const columnId = `${container.name}::${column.id}`;
            const key = cellColorKey(params.data?.sku, columnId);
            const selected = selectedCellsRef.current.has(key);
            const fullColumnSelected = selectedFullColumnIdsRef.current.has(physicalColumnId);
            const textFormat = {
              ...(columnTextFormatsRef.current[sharedColumnId]?.cell ?? {}),
              ...(columnTextFormatsRef.current[physicalColumnId]?.cell ?? {}),
              ...(cellTextFormatsRef.current[key] ?? {}),
            };
            const conditionalFormat = formatForCell(params, key, columnId);
            const conditionalDecoration = conditionalFormat
              ? [conditionalFormat.underline ? "underline" : "", conditionalFormat.strikethrough ? "line-through" : ""].filter(Boolean).join(" ")
              : undefined;
            const displayedColumns = params.column.getParent()?.getDisplayedLeafColumns() ?? [];
            const isFirstDisplayedColumn = displayedColumns[0] === params.column;
            const isConQty = column.id === CON_QTY_COLUMN_ID;
            return {
              // Selection temporarily overlays every underlying tint; the
              // user's cell/column colour returns when selection is cleared.
              backgroundColor: selected
                ? SELECTED_CELL_FILL
                : conditionalFormat?.fillColor
                  ? conditionalFormat.fillColor
                : column.id === "loose" && params.data && !baseline && looseSetsOrderedIsSplit(params.data.sku, container.name)
                  ? LOOSE_SPLIT_FILL
                : cellColors[key]
                  ?? columnColors[physicalColumnId]?.cell
                  ?? columnColors[sharedColumnId]?.cell
                  ?? (baseline ? "#E2E0DC" : isConQty ? CON_QTY_TINT : TINT_COLORS[column.tint] || "#fff"),
              color: conditionalFormat?.textColor ?? textFormat.color ?? "#000000",
              fontSize: conditionalFormat?.fontSize ?? textFormat.fontSize ?? 11,
              fontWeight: conditionalFormat?.bold !== undefined ? (conditionalFormat.bold ? 700 : 400) : textFormat.bold !== undefined ? (textFormat.bold ? 700 : 400) : 400,
              ...(conditionalFormat?.italic !== undefined ? { fontStyle: conditionalFormat.italic ? "italic" : "normal" } : {}),
              ...(conditionalDecoration ? { textDecoration: conditionalDecoration } : conditionalFormat && (conditionalFormat.underline === false || conditionalFormat.strikethrough === false) ? { textDecoration: "none" } : {}),
              textAlign: "center",
              borderLeft: isFirstDisplayedColumn
                ? CONTAINER_BLOCK_RAIL
                : isConQty ? CON_QTY_RAIL : "none",
              ...(isConQty ? { borderRight: CON_QTY_RAIL } : {}),
              ...(column.align === "num" ? { fontFamily: "ui-monospace, SFMono-Regular, Consolas, monospace" } : {}),
              ...(selected
                ? selectionEdgeStyle(params.api, params.node.rowIndex, params.data?.sku, columnId, selectedCellsRef.current)
                : formulaDependencyRefs.current.has(key)
                  ? formulaReferenceEdgeStyle(formulaDependencyRefs.current.get(key))
                : fullColumnSelected
                  ? { boxShadow: "inset 1px 0 #2563EB, inset -1px 0 #2563EB", zIndex: 1 }
                  : {}),
            };
          },
        });
        };

        const visibleSubColumns = globallyVisibleSubColumns.filter(
          (column) => !hiddenContainerColumns.has(`${container.name}::${column.id}`),
        );
        const children = visibleSubColumns.map((column) => buildRealSubColDef(column));
        const totalColumns: ContainerTotalColumn[] = visibleSubColumns.map((column) => ({
          id: column.id,
          columnId: `${container.name}::${column.id}`,
          width: columnWidths[`${container.name}::${column.id}`] ?? containerColumnWidth(column),
          total: containerColumnTotals.get(container.name)?.[column.id as keyof ContainerColumnTotals],
        }));
        // Resolve boundaries from AG Grid's live displayed order. The user can
        // reorder children, so the original definition index is not a stable
        // indicator of the left or right edge of the container block.
        children.forEach((child, columnIndex) => {
          const realId = visibleSubColumns[columnIndex].id;
          const physicalColumnId = `${container.name}::${realId}`;
          child.headerClass = (params) => {
            const displayedColumns = params.column?.getParent()?.getDisplayedLeafColumns() ?? [];
            return [
              (columnTextFormatsRef.current[physicalColumnId]?.header?.color
                ?? columnTextFormatsRef.current[`con:${realId}`]?.header?.color) ? "planning-user-header-text-color" : "",
              containerRestoreMarkers.left.has(realId) || containerRestoreMarkers.right.has(realId)
                || conRestoreMarkers.left.has(realId) || conRestoreMarkers.right.has(realId) ? "planning-hidegap-header" : "",
              displayedColumns[0] === params.column ? "container-column-start" : "",
              displayedColumns.at(-1) === params.column ? "container-column-end" : "",
              realId === CON_QTY_COLUMN_ID ? "con-qty-column" : "",
            ].filter(Boolean).join(" ");
          };
        });

        const customFill = columnColors[`container:${container.name}`]?.header;
        const palette = customFill
          ? { fill: customFill, statusColor: "inherit", totalColor: "inherit" }
          : defaultContainerHeaderPalette(container);
        groups.push({
          groupId: `container-${container.name}`,
          // Native columns are kept in their container by the move handler.
          // Keep the AG group open so custom/formula columns can be placed at
          // any position inside the container.
          marryChildren: false,
          headerName: columnHeaderNames[`container:${container.name}`] ?? container.name,
          headerStyle: () => headerStyleForColor(palette.fill, columnTextFormatsRef.current[`container:${container.name}`]?.header),
          headerClass: () => columnTextFormatsRef.current[`container:${container.name}`]?.header?.color ? "planning-user-header-text-color" : "",
          headerGroupComponent: ContainerGroupHeader,
          headerGroupComponentParams: {
            palette,
            onUnpin: () => onPinnedContainerColumnsChange?.(
              (pinnedContainerColumns ?? []).filter(id => !id.startsWith(`${container.container_id}::`)),
            ),
            selectionId: `container:${container.name}`,
            isSelected: () => selectedColumnIdsRef.current.has(`container:${container.name}`),
            subscribeSelection,
            onSelect: handleColumnHeaderSelectFast,
            onRename: onColumnHeaderRename ?? (() => {}),
            onRightClick: (x: number, y: number) => {
              setColumnMenu(null);
              setGroupMenu(null);
              setFilterOpenKey(null);
              setContainerMenu({
                x,
                y,
                label: columnHeaderNames[`container:${container.name}`] ?? container.name,
                containerName: container.name,
                baseline,
              });
            },
            shouldPreserveContextSelection,
            eta: container.eta,
            baseline,
            editable: canEditPlanning,
            qtyEditable,
            status: container.status,
            workbenchStatus: container.workbench_status ?? null,
            totalColumns,
            onEtaEditRequest: (anchor: EtaPickerAnchor) => setEtaEditor({ container, anchor }),
            onAutoFill: () => {
              setAutoFillingContainers((s) => new Set(s).add(container.name));
              void autoFill(container, containerIndex, true).finally(() => {
                setAutoFillingContainers((s) => { const n = new Set(s); n.delete(container.name); return n; });
              });
            },
            onAutoFill2: (days: number) => {
              // The SKUs of the selected cells, read when the dialog opens:
              // the dialog can plan those alone.
              const selectedSkus = new Set<string>();
              for (const key of selectedCellsRef.current) {
                const separator = key.indexOf("::");
                if (separator > 0) selectedSkus.add(key.slice(0, separator));
              }
              setFixedTargetScope("all");
              setFixedTargetDialog({ container, containerIndex, targetDays: days, selectedSkus });
            },
            onAutoFill3: () => {
              setBackfill3Dialog({ container, containerIndex });
            },
            onOpenInContainerPlanning: () => openContainerPlanning(container),
            onSave: () => {
              if (!window.confirm(buildContainerSaveSummary(container))) return;
              void saveContainer(container);
            },
            onReset: () => {
              if (!window.confirm(pick(
                "이 컨테이너의 저장하지 않은 수량을 DB 저장값으로 초기화하시겠습니까?",
                "Reset this container's unsaved quantities to the saved database values?",
              ))) return;
              setQtyOverrides((prev) => {
                const next = new Map(prev);
                for (const key of next.keys()) {
                  if (key.endsWith(`::${container.name}`)) next.delete(key);
                }
                return next;
              });
              setDirtyContainers((s) => { const n = new Set(s); n.delete(container.name); return n; });
            },
            autoFilling: autoFillingContainers.has(container.name),
            autoFilling2: autoFillingContainers2.has(container.name),
autoFilling3: autoFillingContainers3.has(container.name),
            saving: savingContainers.has(container.name),
            dirty: dirtyContainers.has(container.name),
          },
          children,
        });
      }
    }
    return groups;
  }, [data.containers, formulaPanelOpen, formulaConfig, formulaEditingEnabled, formulaEvaluator, displayAddresses, onFormulaConfigChange, pushViewHistory, baseCandidates, baseRestoreMarkers, buildContainerSaveSummary, canCreatePlanning, canEditPlanning, canEditSkuNotes, cellColors, chainMap, columnColors, columnFilters, columnHeaderNames, columnVis, columnWidths, conCandidates, conRestoreMarkers, containerColumnTotals, containers, groupVis, handleColumnHeaderSelectFast, handleFullColumnSelectFast, handleQtyEditRequest, hiddenBases, hiddenContainerColumns, inventoryColumnTotals, onColumnHeaderRename, onHideColumn, onSkuCellNoteChange, onToggleContainerColumns, performCopy, pick, pinnedBaseColumnLayout, referenceColumns, pinnedContainerColumns, onPinnedContainerColumnsChange, qtyOverrides, salesWindowWeights, saveMemo, saveQty, saveTotalAvgCurrent, saveWorkNote, selectSingleGridCell, selectedRowResizeTargets, shouldPreserveContextSelection, skuCellNotes, subscribeSelection, updateEta]);

  useEffect(() => {
    conditionalFormatRulesRef.current = conditionalFormatRules;
    gridRef.current?.api?.refreshCells({ force: true });
  }, [conditionalFormatRules, data.rows, formulaConfig, skuWorkNotes, skuWorkNotes2, skuWorkNotes3]);

  useEffect(() => {
    const api = gridRef.current?.api;
    if (!api) return;

    if (columnDragRef.current.active) return;
    const columnStructure = columnDefs.map((definition) => {
      if (!("children" in definition)) return definition.colId ?? definition.field ?? "";
      return `${definition.groupId ?? ""}[${definition.children.map((child) => (
        "children" in child
          ? child.groupId ?? ""
          : child.colId ?? child.field ?? ""
      )).join(",")}]`;
    }).join("|");

    if (appliedColumnStructureRef.current !== columnStructure) {
      // Container visibility changes add/remove whole column groups. Updating the
      // React prop alone can leave a previously removed group out of the displayed
      // tree until another grid update, so apply structural changes explicitly.
      api.setGridOption("columnDefs", columnDefs);
      appliedColumnStructureRef.current = columnStructure;
    }

    const pinnedSet = new Set([...pinnedBaseColumnLayout.ids, ...referenceColumns.keys()]);
    const defaultOrder: string[] = [];
    const widthState: { colId: string; width: number }[] = [];
    const collectColumnIds = (definitions: Array<AgColDef<DemandRow> | ColGroupDef<DemandRow>>) => {
      for (const definition of definitions) {
        if ("children" in definition) {
          collectColumnIds(definition.children as Array<AgColDef<DemandRow> | ColGroupDef<DemandRow>>);
          continue;
        }
        const columnId = definition.colId ?? definition.field;
        if (!columnId) continue;
        defaultOrder.push(String(columnId));
        if (typeof definition.width === "number") widthState.push({ colId: String(columnId), width: definition.width });
      }
    };
    collectColumnIds(columnDefs);
    // `columnWidths` (loaded from localStorage/DB, or a live resize) always
    // feeds into `columnDefs`'s per-column `width`, but colId/groupId are all
    // the structure check above compares — a width-only change never flips
    // that signature, so `setGridOption` above skips it and the grid keeps
    // showing whatever width it was first initialized with. Applying widths
    // separately, every time, closes that gap without paying for a full
    // columnDefs replace on every resize.
    if (widthState.length) api.applyColumnState({ state: widthState, applyOrder: false });
    const availableIds = new Set((api.getColumns() ?? []).map((column) => column.getColId()));
    const requestedOrder = columnOrder.length ? columnOrder : defaultOrder;
    const desiredOrder = keepContainerColumnsTogether([
      ...requestedOrder.filter((id) => availableIds.has(id)),
      ...defaultOrder.filter((id) => availableIds.has(id) && !requestedOrder.includes(id)),
      ...Array.from(availableIds).filter((id) => !requestedOrder.includes(id) && !defaultOrder.includes(id)),
    ]);
    api.applyColumnState({
      state: desiredOrder.map((columnId) => ({
        colId: columnId,
        pinned: pinnedSet.has(columnId) ? "left" : null,
      })),
      applyOrder: true,
    });
  }, [columnDefs, columnOrder, pinnedBaseColumnLayout, referenceColumns]);

  // AG also receives definitions through React, independently of the effect
  // above. Keep that prop stable during a drag so a data/editor rerender cannot
  // rebuild grouped headers underneath the pointer and restore their old order.
  const renderedColumnDefsRef = useRef(columnDefs);
  if (!columnDragRef.current.active) renderedColumnDefsRef.current = columnDefs;

  const exportCurrentView = useCallback(async () => {
    const api = gridRef.current?.api;
    if (!api) return;

    const columns = api.getAllDisplayedColumns();
    const csv = api.getDataAsCsv({
      columnKeys: columns.map((column) => column.getColId()),
      exportedRows: "filteredAndSorted",
      valueFrom: "edit",
      processCellCallback: (params) => {
        // The Master SKU cell carries on-screen marks after the SKU ("+" for
        // rolled-up sales, "30d" for Replacing Soon). The workbook gets the
        // SKU alone, as a copy does, so it can be matched against other lists.
        const rowSku = (params.node?.data as DemandRow | undefined)?.sku;
        if (params.column.getColId() === "sku" && rowSku) return rowSku;
        return String(exportCellValue(params.value));
      },
      processGroupHeaderCallback: (params) => {
        const groupId = params.columnGroup.getGroupId();
        const container = groupId.startsWith("container-")
          ? containers.find((entry) => `container-${entry.name}` === groupId)
          : undefined;
        return container
          ? `${container.name} | ETA ${container.eta}`
          : params.columnGroup.getColGroupDef()?.headerName ?? "";
      },
    });
    if (!csv) return;

    const XLSX = await import("xlsx");
    const csvWorkbook = XLSX.read(csv, { type: "string", raw: true });
    const worksheet = csvWorkbook.Sheets[csvWorkbook.SheetNames[0]];
    const range = XLSX.utils.decode_range(worksheet["!ref"] ?? "A1");
    columns.forEach((column, columnIndex) => {
      const columnId = column.getColId();
      const isContainersList = columnId === "inb_lst";
      const isDate = columnId === "next_eta"
        || columnId === "sod"
        || columnId.endsWith("::esod")
        || columnId.endsWith("::psod");
      if (!isContainersList && !isDate) return;

      for (let rowIndex = 2; rowIndex <= range.e.r; rowIndex += 1) {
        const cell = worksheet[XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex })];
        if (!cell || cell.v === null || cell.v === undefined || cell.v === "") continue;
        if (isContainersList) {
          cell.t = "s";
          cell.v = String(cell.v);
          continue;
        }

        const serial = excelDateSerial(cell.v);
        if (serial === null) continue;
        cell.t = "n";
        cell.v = serial;
        cell.z = "yyyy-mm-dd";
      }
    });
    worksheet["!cols"] = columns.map((column) => ({
      wch: Math.max(8, Math.min(24, Math.ceil((column.getActualWidth() ?? 80) / 7))),
    }));
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Planning");
    // Names the file after the date being looked at, not the date it was
    // exported on — otherwise two exports of different As of dates collide.
    XLSX.writeFile(workbook, `planning_${getPlanningAnchor()}.xlsx`);
  }, [containers]);

  useEffect(() => {
    if (!onExportReady) return;
    onExportReady(exportCurrentView);
    return () => onExportReady(null);
  }, [exportCurrentView, onExportReady]);

  const getEditMenuAvailability = useCallback((): EditMenuAvailability => {
    const hasSelection = selectedCellsRef.current.size > 0;
    // A picked column is a selection for copying even though no individual
    // cell is selected — by its letter above the header, or by the header
    // itself. Kept in step with getClipboardSelection, which copies both.
    // A group header (`container:<name>`) names no column of its own, so it is
    // not something Copy can act on.
    const hasCopyableSelection = hasSelection
      || selectedFullColumnIdsRef.current.size > 0
      || [...selectedColumnIdsRef.current].some((id) => !id.startsWith("container:"));
    const undoEntry = sheetUndoStackRef.current.at(-1);
    const redoEntry = sheetRedoStackRef.current.at(-1);
    return {
      canUndo: !sheetHistoryBusyRef.current && Boolean(undoEntry) && (
        canEditPlanning || (undoEntry?.valueChanges.length === 0 && undoEntry.formatChanges.length === 0)
      ),
      canRedo: !sheetHistoryBusyRef.current && Boolean(redoEntry) && (
        canEditPlanning || (redoEntry?.valueChanges.length === 0 && redoEntry.formatChanges.length === 0)
      ),
      canCut: hasSelection && (
        [...selectedCellsRef.current].some((key) => {
          const separator = key.indexOf("::");
          return separator >= 0 && (
            resolveEditableTarget(key.slice(0, separator), key.slice(separator + 2)) !== null
            || (formulaEditingEnabled && isFormulaId(key.slice(separator + 2)))
          );
        }) || (canEditPlanning && selectionHasCuttableFormat())
      ),
      canCopy: hasCopyableSelection,
      canPaste: canEditPlanning && hasSelection,
      canDelete: (canEditPlanning && collectDeletableTargets().length > 0) || (formulaEditingEnabled && collectSelectedFormulaRows().size > 0),
    };
  }, [canEditPlanning, collectDeletableTargets, collectSelectedFormulaRows, formulaEditingEnabled, resolveEditableTarget, selectionHasCuttableFormat]);

  useEffect(() => {
    if (!onEditActionsReady) return;
    const actions: EditMenuActions = {
      clearColumnFilters,
      undo: performUndo,
      redo: performRedo,
      cut: () => void performCut(),
      copy: () => void performCopy(),
      paste: () => void performPaste(),
      deleteSelection: () => { performDelete(); },
      getAvailability: getEditMenuAvailability,
    };
    onEditActionsReady(actions);
    return () => onEditActionsReady(null);
  }, [clearColumnFilters, getEditMenuAvailability, onEditActionsReady, performCopy, performCut, performDelete, performPaste, performRedo, performUndo]);

  return (
    <>
    <div className="flex h-full min-h-0 w-full flex-col">
    <FormulaBar key={scenario?.id ?? "live"} ref={formulaBarRef} toolbarTarget={formulaToolbarTarget} open={formulaPanelOpen} onOpenChange={setFormulaPanelOpen} config={formulaConfig} onChange={onFormulaConfigChange}
      canEdit={formulaEditingEnabled} fields={formulaFields} evaluate={formulaPreview}
      getSelectedSkus={() => getSelectionBoundsOrdered()?.rowIds ?? []}
      onFillDown={fillDownFormulaSelection}
      referenceAddress={formulaReferenceAddress}
      addressFor={formulaAddress} displayFormula={displayAddresses} resolveFormula={resolveAddresses}
      onEditorChange={(text) => activeFormulaEditor?.changeText(text)}
      onEditorCommit={() => { if (!activeFormulaEditor) return false; gridRef.current?.api.stopEditing(); return true; }}
      onEditorCancel={() => { gridRef.current?.api.stopEditing(true); paintFormulaReference(null); }}
      onReferenceChange={paintFormulaReference}
      onReveal={(id) => { if (columnVis[id] === false) onHideColumn?.(id); requestAnimationFrame(() => gridRef.current?.api.ensureColumnVisible(id)); }} />
    <div
      ref={gridHostRef}
      className="planning-ag-grid min-h-0 w-full flex-1 overflow-x-auto overflow-y-hidden bg-white"
      onMouseDownCapture={(event) => {
        formulaReferenceClickRef.current = false;
        if (event.button !== 0 || !(event.target instanceof Element)) return;
        // Cell values such as Con. Qty render as buttons. Keep the formula
        // focused through mousedown so click can insert their address.
        if (!event.shiftKey && !event.ctrlKey && !event.metaKey
          && formulaBarRef.current?.isPicking() && event.target.closest(".ag-cell[col-id]")
          && !event.target.closest("input, textarea, select")) {
          event.preventDefault();
        }
      }}
      onClickCapture={(event) => {
        if (!(event.target instanceof Element) || dragMovedRef.current) return;
        // Shift/Ctrl/Cmd explicitly means range/toggle selection and must win
        // over formula reference picking.
        if (event.shiftKey || event.ctrlKey || event.metaKey) return;
        const cell = event.target.closest(".ag-cell[col-id]");
        const field = cell?.getAttribute("col-id");
        const sku = cell?.closest(".ag-row[row-id]")?.getAttribute("row-id");
        if (!field || !sku || !formulaRows.has(sku)) return;
        if (event.target.closest("input, textarea")) return;
        if (activeFormulaEditor && !formulaFieldIdsRef.current.has(field)) {
          formulaReferenceClickRef.current = true;
        } else if (!formulaBarRef.current?.isPicking() && activeFormulaEditor?.insertReference({ sku, field })) {
          formulaReferenceClickRef.current = true;
        } else if (formulaBarRef.current?.selectCell(sku, field, false)) {
          formulaReferenceClickRef.current = true;
        }
        if (formulaReferenceClickRef.current) {
          event.preventDefault();
          event.stopPropagation();
        } else if (field.endsWith("::inb_qty")) {
          // Select by SKU in the click itself, before a digit can open the
          // previous row's editor. Leave focus to the mouse / double-click.
          const rowIndex = gridRef.current?.api.getRowNode(sku)?.rowIndex;
          if (rowIndex == null) return;
          handledQtyClickTimeRef.current = event.nativeEvent.timeStamp;
          showFormulaDependencies(sku, field);
          selectSingleGridCell(rowIndex, field, true);
        } else if (isFormulaId(field)) {
          // AG dispatches its selection callbacks asynchronously. A typed "="
          // immediately after this click must already target the clicked cell.
          activeSelectedCellRef.current = { rowId: sku, columnId: field };
        }
      }}
      // Only taller-than-default rows wrap their text columns: at the default
      // height the attribute is absent and the grid renders exactly as before.
      data-row-wrap={rowHeight > DEFAULT_ROW_HEIGHT || Object.keys(rowHeights).length > 0 ? "on" : undefined}
      onContextMenuCapture={(event) => event.preventDefault()}
    >
      <style>{`
        @keyframes planning-spin { to { transform: rotate(360deg); } }
        .planning-ag-grid .planning-formula-group-header .ag-header-group-cell-label { box-sizing: border-box; height: 100%; padding-top: 22px; align-items: center; justify-content: center; }
        .planning-ag-grid .ag-cell.planning-reference-highlight { outline: 2px solid #1A73E8; outline-offset: -2px; background-color: #DCE9FC !important; }
        .planning-ag-grid .ag-row-selected {
          outline: 1px solid #7aa7e8;
          outline-offset: -1px;
        }
        .planning-ag-grid .ag-cell-focus:not(.ag-cell-range-selected):focus-within {
          border-color: transparent;
        }
        .planning-ag-grid .planning-rendered-cell-value,
        .planning-ag-grid .planning-rendered-cell-value * {
          font-size: inherit !important;
        }
        .planning-ag-grid .ag-cell:not(.planning-user-text-color):not(.planning-status-cell):not(.planning-conditional-format),
        .planning-ag-grid .ag-cell:not(.planning-user-text-color):not(.planning-status-cell):not(.planning-conditional-format) * {
          color: #000000 !important;
        }
        .planning-ag-grid .ag-cell:not(.planning-user-font-weight):not(.planning-status-cell):not(.planning-conditional-format),
        .planning-ag-grid .ag-cell:not(.planning-user-font-weight):not(.planning-status-cell):not(.planning-conditional-format) * {
          font-weight: 400 !important;
        }
        .planning-ag-grid .ag-cell:not(.planning-user-font-size):not(.planning-status-cell):not(.planning-conditional-format),
        .planning-ag-grid .ag-cell:not(.planning-user-font-size):not(.planning-status-cell):not(.planning-conditional-format) * {
          font-size: 11px !important;
        }
        .planning-ag-grid .ag-cell.planning-user-text-color * {
          color: inherit !important;
        }
        .planning-ag-grid .ag-cell.planning-user-font-weight * {
          font-weight: inherit !important;
        }
        .planning-ag-grid .ag-cell.planning-user-font-size * {
          font-size: inherit !important;
        }
        .planning-ag-grid .ag-cell.planning-conditional-format * {
          color: inherit !important;
          font-size: inherit !important;
          font-weight: inherit !important;
          font-style: inherit !important;
          text-decoration: inherit !important;
        }
        .planning-ag-grid .ag-header-cell.planning-user-header-text-color *,
        .planning-ag-grid .ag-header-group-cell.planning-user-header-text-color * {
          color: inherit !important;
        }
        .planning-ag-grid .ag-cell:has(.planning-inline-cell-editor),
        .planning-ag-grid .ag-cell-wrapper:has(.planning-inline-cell-editor),
        .planning-ag-grid .ag-cell-value:has(.planning-inline-cell-editor) {
          padding: 0 !important;
          overflow: hidden !important;
        }
        /* Declared before the two container-block rules on purpose: these are
           all single !important classes, so the later rule wins, and a Con. Qty
           sitting at either edge of its block must keep that block's own
           border — the thin rail never replaces a block boundary. */
        .planning-ag-grid .con-qty-column {
          border-left: 1px solid #5B8FC9 !important;
          border-right: 1px solid #5B8FC9 !important;
        }
        .planning-ag-grid .container-column-start {
          border-left: 2px solid #5A5750 !important;
        }
        .planning-ag-grid .container-column-end {
          border-right: 0 !important;
        }
        .planning-ag-grid .ag-header-group-cell[col-id^="container-"] {
          border-left: 2px solid #5A5750 !important;
          border-right: 0 !important;
        }
        .planning-ag-grid .ag-row-pinned {
          font-style: italic;
          border-bottom: 2px solid #93c5fd !important;
        }
        /* AG gives .ag-cell position: absolute, so inset: 0 fills it exactly
           whatever the cell's own display/padding happens to be. */
        .planning-ag-grid .planning-row-resize-cell {
          position: absolute;
          inset: 0;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        /* Astride the row's bottom border, and tall enough to hit: the border
           itself is 1px, and a 1px target is not a target. */
        .planning-ag-grid .planning-row-resize-handle {
          position: absolute;
          left: 0;
          right: 0;
          bottom: -4px;
          height: 9px;
          z-index: 3;
          cursor: ns-resize;
          touch-action: none;
        }
        /* The column header's own bottom boundary, same 9px target as the row
           handle. It sits above AG's column-resize grip, which is a vertical
           strip at the cell's right edge, so the two do not fight for the
           corner: this one stops short of it. */
        .planning-ag-grid .planning-header-resize-handle {
          position: absolute;
          left: 0;
          right: 6px;
          bottom: -4px;
          height: 9px;
          z-index: 4;
          cursor: ns-resize;
          touch-action: none;
        }
        .planning-ag-grid .planning-header-resize-handle::after {
          content: "";
          position: absolute;
          left: 0;
          right: 0;
          top: 3px;
          height: 3px;
          background: rgba(96, 165, 250, .85);
          opacity: 0;
        }
        .planning-ag-grid .planning-header-resize-handle:hover::after {
          opacity: 1;
        }
        .planning-ag-grid .planning-row-resize-handle::after {
          content: "";
          position: absolute;
          left: 0;
          right: 0;
          top: 3px;
          height: 3px;
          background: rgba(37, 99, 235, .55);
          opacity: 0;
        }
        .planning-ag-grid .planning-row-resize-handle:hover::after {
          opacity: 1;
        }
        /* The wrappable columns' renderers put Tailwind's truncate (and so
           white-space: nowrap) on their inner spans, which would keep a taller
           row showing the same one clipped line. One gated rule beats editing
           four renderers. */
        .planning-ag-grid[data-row-wrap="on"] .ag-cell.planning-wrap-cell,
        .planning-ag-grid[data-row-wrap="on"] .ag-cell.planning-wrap-cell * {
          white-space: normal !important;
          text-overflow: clip !important;
          overflow-wrap: anywhere;
        }
        /* AG's theme gives .ag-cell a line-height of (row height - 3px), which
           is what keeps one-line values vertically centred as the rows grow —
           numeric columns therefore need nothing. A wrapped column has to opt
           out of it, or its lines would sit a full row apart, and centre itself
           with flex instead. */
        .planning-ag-grid[data-row-wrap="on"] .ag-cell.planning-wrap-cell {
          align-items: center;
          display: flex;
          line-height: 1.3;
        }
        .planning-ag-grid .ag-header-cell.planning-hidegap-header {
          overflow: visible !important;
          z-index: 5;
        }
        /* Spreadsheet column letters live in the leaf-header components but
           are raised into the top of the group-header row. Keeping them tied
           to the real leaf cells makes widths, pinning, and horizontal scroll
           stay aligned without a second synchronized header grid. */
        .planning-ag-grid .ag-header-cell,
        .planning-ag-grid .ag-header-cell-comp-wrapper,
        .planning-ag-grid .ag-header-cell-comp-wrapper > div {
          overflow: visible !important;
        }
        .planning-ag-grid .ag-header-cell {
          z-index: 6;
        }
      `}</style>
      <div className="h-full min-h-0" style={{ minWidth: gridMinWidth }}>
        <AgGridProvider modules={modules}>
          <AgGridReact<DemandRow>
            ref={gridRef}
            onGridReady={({ api }) => {
              if (gridHostRef.current) watchHorizontalScroll(gridHostRef.current, api);
            }}
            theme={planningTheme}
            loading={loading}
            rowData={sortedRows}
            pinnedTopRowData={data.pinned_rows}
            columnDefs={renderedColumnDefsRef.current}
            defaultColDef={{
              autoHeaderHeight: false,
              resizable: true,
              wrapHeaderText: true,
              sortable: false,
            }}
            getRowId={(params) => params.data.pinned ? `pinned_${params.data.sku}` : params.data.sku}
            rowSelection={{
              mode: "singleRow",
              checkboxes: false,
              enableClickSelection: true,
            }}
            enterNavigatesVertically={true}
            enterNavigatesVerticallyAfterEdit={true}
            onCellMouseDown={(event) => {
              if (!event.data || event.rowIndex === null || event.node.rowPinned) return;
              const nativeEvt = event.event as MouseEvent | undefined;
              if (nativeEvt && nativeEvt.timeStamp <= handledQtyClickTimeRef.current) return;
              if (nativeEvt && nativeEvt.button !== 0) return;
              const target = nativeEvt?.target as HTMLElement | null;
              if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
              // A row-height drag starts on the # column's boundary strip, and
              // that gesture must not also drag out a cell-range selection.
              // Clicking the rest of the # cell still selects rows, which is
              // what makes a multi-row resize possible in the first place.
              if (rowResizeActiveRef.current) return;
              const columnId = event.column.getColId();
              dragCellAnchorRef.current = { rowIndex: event.rowIndex, columnId };
              activeSelectedCellRef.current = { rowId: event.data.sku, columnId };
              dragMovedRef.current = false;
            }}
            onCellMouseOver={(event) => {
              const anchor = dragCellAnchorRef.current;
              if (!anchor || !event.data || event.rowIndex === null) return;
              const nativeEvt = event.event as MouseEvent | undefined;
              if (nativeEvt && (nativeEvt.buttons & 1) !== 1) {
                dragCellAnchorRef.current = null;
                return;
              }
              const cells = selectedCellsBetween(event, anchor);
              if (!cells.length) return;
              const previous = selectedCellsRef.current;
              const next = new Set(cells.map((c) => `${c.rowId}::${c.columnId}`));
              if (next.size === previous.size && [...next].every((key) => previous.has(key))) return;
              dragMovedRef.current = true;
              selectedCellsRef.current = next;
              cellSelectionAnchorRef.current = anchor;
              refreshChangedCells(previous, next);
              scheduleDragSelectionNotification(cells);
            }}
            onCellClicked={(event) => {
              if (formulaReferenceClickRef.current) { formulaReferenceClickRef.current = false; return; }
              if (event.event && event.event.timeStamp <= handledQtyClickTimeRef.current) return;
              event.node.setSelected(true, true);
              if (!event.data) return;
              if (dragMovedRef.current) {
                dragMovedRef.current = false;
                return;
              }
              const columnId = event.column.getColId();
              const key = `${event.data.sku}::${columnId}`;
              const nativeEvt = event.event as MouseEvent | undefined;
              const previous = selectedCellsRef.current;
              const toggle = Boolean(nativeEvt?.ctrlKey || nativeEvt?.metaKey);
              const range = Boolean(nativeEvt?.shiftKey);
              const extendRange = range && cellSelectionAnchorRef.current !== null;
              let next: Set<string>;
              let rangeCells: SelectedAgCell[] | undefined;
              if (extendRange && cellSelectionAnchorRef.current) {
                rangeCells = selectedCellsBetween(event, cellSelectionAnchorRef.current);
                const rangeKeys = rangeCells.map((cell) => `${cell.rowId}::${cell.columnId}`);
                next = toggle ? new Set([...previous, ...rangeKeys]) : new Set(rangeKeys);
              } else {
                next = new Set(previous);
              }
              if (!extendRange && toggle) {
                if (next.has(key)) next.delete(key);
                else {
                  next.add(key);
                  cellSelectionAnchorRef.current = { rowIndex: event.rowIndex ?? 0, columnId };
                }
              } else if (!extendRange) {
                next.clear();
                next.add(key);
                cellSelectionAnchorRef.current = { rowIndex: event.rowIndex ?? 0, columnId };
              }
              selectedCellsRef.current = next;
              if (next.has(key)) {
                activeSelectedCellRef.current = { rowId: event.data.sku, columnId };
              } else {
                const firstKey = next.values().next().value as string | undefined;
                const separator = firstKey?.indexOf("::") ?? -1;
                activeSelectedCellRef.current = firstKey && separator >= 0
                  ? { rowId: firstKey.slice(0, separator), columnId: firstKey.slice(separator + 2) }
                  : null;
              }
              const dependencySource = next.size === 1 ? activeSelectedCellRef.current : null;
              showFormulaDependencies(dependencySource?.rowId ?? null, dependencySource?.columnId ?? null);
              refreshChangedCells(previous, next);
              const selection = {
                rowId: event.data.sku,
                columnId,
                label: `${event.data.sku} / ${event.column.getColDef().headerName ?? columnId}`,
              };
              startTransition(() => {
                onCellSelectionChange?.([...next]);
                onAgCellSelected?.(rangeCells?.length ? { ...selection, cells: rangeCells } : selection);
              });
            }}
            onCellContextMenu={(event) => {
              const nativeEvent = event.event as MouseEvent | undefined;
              nativeEvent?.preventDefault();
              if (!event.data || event.node.rowPinned || event.node.rowIndex === null) return;
              const columnId = event.column.getColId();
              const key = `${event.data.sku}::${columnId}`;
              const preserveSelection = Boolean(
                nativeEvent?.ctrlKey || nativeEvent?.metaKey || nativeEvent?.shiftKey,
              ) || shouldPreserveContextSelection();
              if (!preserveSelection && !selectedCellsRef.current.has(key)) {
                selectSingleGridCell(event.node.rowIndex, columnId);
              }
              if (workNoteSlotForColumnId(columnId) !== null && nativeEvent) {
                setQtyCtxMenu({ x: nativeEvent.clientX, y: nativeEvent.clientY });
              }
            }}
            rowHeight={rowHeight}
            getRowHeight={getRowHeight}
            headerHeight={headerHeight}
            groupHeaderHeight={72}
            animateRows={false}
            suppressCellFocus
            maintainColumnOrder
            onDisplayedColumnsChanged={(event) => {
              // Publishing intermediate positions rerenders the parent, which
              // reapplies saved column order and interrupts AG's active drag.
              if (columnDragRef.current.active) return;
              // Displayed order includes pinning and AG's grouped-header layout,
              // which can differ from the requested/saved column state. Preserve
              // hidden columns in their slots while using the actual visible order.
              publishColumnDisplayOrder(event.api);
            }}
            suppressDragLeaveHidesColumns
            onDragStarted={(event) => {
              const target = event.target instanceof Element ? event.target : null;
              const pointerTarget = document.elementFromPoint(
                columnDragAutoScrollRef.current.clientX,
                columnDragAutoScrollRef.current.clientY,
              );
              const header = target?.closest(".ag-header-cell, .ag-header-group-cell")
                ?? pointerTarget?.closest(".ag-header-cell, .ag-header-group-cell");
              if (!header || pointerTarget?.closest(".ag-header-cell-resize")) return;
              columnDragRef.current = { active: true, movedContainers: false };
              const dragState = columnDragAutoScrollRef.current;
              dragState.active = true;
              if (dragState.frame === null) {
                dragState.frame = window.requestAnimationFrame(columnDragAutoScrollTickRef.current);
              }
            }}
            onDragStopped={(event) => {
              const dragState = columnDragAutoScrollRef.current;
              const { active: wasColumnDrag, movedContainers } = columnDragRef.current;
              columnDragRef.current = { active: false, movedContainers: false };
              dragState.active = false;
              if (dragState.frame !== null) window.cancelAnimationFrame(dragState.frame);
              dragState.frame = null;
              // Use the actual displayed order after the drag settles. AG's
              // internal column state can temporarily retain the pre-drag
              // order for grouped headers, leaving Column Visibility stale.
              if (wasColumnDrag) {
                onColumnOrderChange?.(
                  unpinnedColumnOrder(event.api),
                  movedContainers ? { containerOrderCustomized: true } : undefined,
                );
                publishColumnDisplayOrder(event.api);
              }
            }}
            onDragCancelled={() => {
              columnDragRef.current = { active: false, movedContainers: false };
              const dragState = columnDragAutoScrollRef.current;
              dragState.active = false;
              if (dragState.frame !== null) window.cancelAnimationFrame(dragState.frame);
              dragState.frame = null;
            }}
            onColumnMoved={(event) => {
              if (!event.finished || event.source !== "uiColumnMoved") return;
              const affectedColumns = new Set(event.columns ?? (event.column ? [event.column] : []));
              for (const column of [...affectedColumns]) {
                for (const sibling of column.getParent()?.getDisplayedLeafColumns() ?? []) affectedColumns.add(sibling);
              }
              const movedContainerColumns = [...affectedColumns].some((column) => column.getColId().includes("::"));
              if (columnDragRef.current.active && movedContainerColumns) columnDragRef.current.movedContainers = true;
              if (movedContainerColumns) {
                // Container groups may be reordered among themselves, but the
                // whole planning block must stay after the fixed/base columns
                // (the Inbound / Container / SOD boundary).
                const currentState = event.api.getColumnState();
                const proposedOrder = currentState.map((state) => state.colId);
                const baseColumnIds = currentState
                  .filter((state) => !state.colId.includes("::") && !isFormulaId(state.colId))
                  .map((state) => state.colId);
                const containerColumnIds = currentState
                  .filter((state) => state.colId.includes("::"))
                  .map((state) => state.colId);
                const orderedNonFormulaIds = [...baseColumnIds, ...containerColumnIds];
                let nonFormulaIndex = 0;
                const boundarySafeOrder = keepContainerColumnsTogether(
                  currentState.map((state) => (isFormulaId(state.colId) ? state.colId : orderedNonFormulaIds[nonFormulaIndex++])),
                );
                event.api.applyColumnState({
                  state: boundarySafeOrder.map((colId) => ({ colId })),
                  applyOrder: true,
                });
                if (proposedOrder.some((colId, index) => boundarySafeOrder[index] !== colId)) {
                  toast.warning(pick(
                    "컨테이너 기본 컬럼은 다른 컨테이너 영역과 섞을 수 없습니다. 원래 그룹 안으로 이동했습니다.",
                    "Container columns cannot be mixed with another container. The column was moved back into its group.",
                  ), { id: "container-column-move-restricted" });
                }
              }
              event.api.refreshHeader();
              if (affectedColumns.size) event.api.refreshCells({ columns: [...affectedColumns], force: true });
              // Save once, after the drop settles. Intermediate React updates
              // can otherwise reapply the pre-drag column order.
              if (columnDragRef.current.active) return;
              onColumnOrderChange?.(
                unpinnedColumnOrder(event.api),
                movedContainerColumns ? { containerOrderCustomized: true } : undefined,
              );
            }}
            onColumnResized={(event) => {
              if (!event.column || event.source !== "uiColumnResized") return;
              const id = event.column.getColId();
              const next = { ...columnWidthsRef.current, [id]: event.column.getActualWidth() };
              columnWidthsRef.current = next;
              if (!event.finished) return;
              onColumnWidthsChange(next);
              window.localStorage.setItem(COLUMN_WIDTHS_STORAGE_KEY, JSON.stringify(next));
            }}
            getRowStyle={(params): { backgroundColor: string } | undefined => {
              if (!params.data) return undefined;
              if (params.data.pinned) return { backgroundColor: "#EEF6FF" };
              if (urgStatus(params.data) === "crit") return { backgroundColor: "#FFF5F5" };
              return undefined;
            }}
            overlayLoadingTemplate={containerDetailsLoading ? "Loading container details..." : "Loading..."}
          />
        </AgGridProvider>
      </div>
      </div>

      {/* Column header right-click menu: Sort A→Z, Sort Z→A, Filter, Hide. */}
      {columnMenu && (
        <GridColumnMenu
          x={columnMenu.x}
          y={columnMenu.y}
          label={columnMenu.label}
          pinned={referenceColumns.has(columnMenu.key)}
          onTogglePin={menuPin && onPinnedContainerColumnsChange ? () => {
            const pins = new Set(pinnedContainerColumns);
            if (pins.has(menuPin)) pins.delete(menuPin);
            else pins.add(menuPin);
            onPinnedContainerColumnsChange([...pins]);
          } : undefined}
          size={columnFilterMenuSize}
          onSizeChange={onColumnFilterMenuSizeChange}
          sortDir={sort?.key === columnMenu.key && sort.kind === "value" ? sort.dir : null}
          onSortAsc={() => setSort({ key: columnMenu.key, kind: "value", dir: "asc" })}
          onSortDesc={() => setSort({ key: columnMenu.key, kind: "value", dir: "desc" })}
          activeColorSort={sort?.key === columnMenu.key && sort.kind === "color"
            ? { type: sort.colorType, color: sort.color }
            : null}
          onSortByColor={(colorType, color) => setSort({ key: columnMenu.key, kind: "color", colorType, color })}
          activeSalesGroupSort={sort?.kind === "sales-group" && sort.key === columnMenu.key ? sort.order : null}
          onSortBySalesGroup={(order) => setSort({ key: columnMenu.key, kind: "sales-group", order })}
          canHide={onHideColumn !== undefined || onHideColumns !== undefined}
          onHide={() => hideColumnsFromMenu(columnMenu.key)}
          committed={columnFilters.get(columnMenu.key) ?? null}
          getValues={() => (filterOpenKey === columnMenu.key ? columnValuesForOpenKey : [])}
          getFillColors={() => (filterOpenKey === columnMenu.key ? columnFillColorsForOpenKey : [])}
          getTextColors={() => (filterOpenKey === columnMenu.key ? columnTextColorsForOpenKey : [])}
          onOpenColumnData={() => setFilterOpenKey(columnMenu.key)}
          onApplyFilter={(next) => applyColumnFilterWithHistory(columnMenu.key, next)}
          onClose={() => { setColumnMenu(null); setFilterOpenKey(null); }}
        />
      )}
      {groupMenu && (
        <GridGroupMenu
          x={groupMenu.x}
          y={groupMenu.y}
          label={groupMenu.label}
          kind="columns"
          canHide={onHideColumn !== undefined || onHideColumns !== undefined}
          onHide={() => hideGroupColumns(groupMenu.columnIds)}
          onClose={() => setGroupMenu(null)}
        />
      )}
      {containerMenu && (
        <GridGroupMenu
          x={containerMenu.x}
          y={containerMenu.y}
          label={containerMenu.label}
          kind="container"
          canHide={onHideContainer !== undefined}
          onHide={() => onHideContainer?.(containerMenu.containerName, containerMenu.baseline)}
          onClose={() => setContainerMenu(null)}
        />
      )}
      {qtyCtxMenu && (
        <ClipboardContextMenu
          x={qtyCtxMenu.x}
          y={qtyCtxMenu.y}
          canCut={canEditPlanning && (
            [...selectedCellsRef.current].some((key) => {
              const separator = key.indexOf("::");
              if (separator < 0) return false;
              const target = resolveEditableTarget(key.slice(0, separator), key.slice(separator + 2));
              return target?.kind === "qty" || target?.kind === "note";
            }) || selectionHasCuttableFormat()
          )}
          canPaste={canEditPlanning}
          onCut={() => void performCut()}
          onCopy={() => void performCopy()}
          onPaste={() => void performPaste()}
          onClose={() => setQtyCtxMenu(null)}
        />
      )}
    </div>
    {etaEditor && (
      <EtaDatePickerPortal
        label={`Edit ${etaEditor.container.name} ETA`}
        value={etaEditor.container.eta}
        anchor={etaEditor.anchor}
        onChange={(eta) => void updateEta(etaEditor.container, eta)}
        onClose={() => setEtaEditor(null)}
      />
    )}
    <FixedTargetDialog
      open={fixedTargetDialog !== null}
      containerName={fixedTargetDialog?.container.name ?? ""}
      targetDays={fixedTargetDialog?.targetDays ?? 90}
      capacityMode={fixedTargetCapacityMode}
      preview={fixedTargetPreview}
      onCapacityModeChange={setFixedTargetCapacityMode}
      rounding={fixedTargetRounding}
      onRoundingChange={setFixedTargetRounding}
      scope={fixedTargetSelectedCount > 0 ? fixedTargetScope : "all"}
      selectedSkuCount={fixedTargetSelectedCount}
      onScopeChange={setFixedTargetScope}
      onOpenChange={(open) => {
        if (!open) setFixedTargetDialog(null);
      }}
      onApply={() => {
        if (!fixedTargetDialog) return;
        const { container, containerIndex, targetDays } = fixedTargetDialog;
        setAutoFillingContainers2((current) => new Set(current).add(container.name));
        autoFill2(container, containerIndex, targetDays, fixedTargetCapacityMode, fixedTargetOptions);
        setAutoFillingContainers2((current) => {
          const next = new Set(current);
          next.delete(container.name);
          return next;
        });
        setFixedTargetDialog(null);
      }}
    />
    <Backfill3Dialog
      open={backfill3Dialog !== null}
      containerName={backfill3Dialog?.container.name ?? ""}
      groups={backfill3Groups}
      breakdown={backfill3Breakdown}
      tiersByGroup={backfill3Tiers}
      capacityMode={backfill3CapacityMode}
      preview={backfill3Preview}
      onCapacityModeChange={setBackfill3CapacityMode}
      plans={backfill3Plans}
      saveFailed={backfill3SaveFailed}
      onSavePlan={saveBackfill3Plan}
      onDeletePlan={deleteBackfill3Plan}
      onLoadPlan={loadBackfill3Plan}
      onTierChange={(group, index, patch) => {
        setBackfill3Tiers((current) => ({
          ...current,
          [group]: current[group].map((tier, i) => i === index ? { ...tier, ...patch } : tier),
        }));
      }}
      onAddTier={(group) => {
        // The new range goes above the others, so the lowest one keeps its
        // settings (0 minimum, back orders only) instead of being duplicated.
        setBackfill3Tiers((current) => {
          const highest = Math.max(0, ...current[group].map((tier) => tier.minSales));
          const targetDays = Math.max(60, ...current[group].map((tier) => tier.targetDays));
          return { ...current, [group]: [...current[group], { minSales: highest + 1, targetDays }] };
        });
      }}
      onRemoveTier={(group, index) => {
        setBackfill3Tiers((current) => current[group].length <= 1
          ? current
          : { ...current, [group]: current[group].filter((_, i) => i !== index) });
      }}
      onOpenChange={(open) => {
        if (!open) setBackfill3Dialog(null);
      }}
      onApply={() => {
        if (!backfill3Dialog) return;
        const { container, containerIndex } = backfill3Dialog;
        setAutoFillingContainers3((s) => new Set(s).add(container.name));
        autoFill3(container, containerIndex, backfill3Tiers, backfill3CapacityMode);
        setAutoFillingContainers3((s) => { const n = new Set(s); n.delete(container.name); return n; });
        setBackfill3Dialog(null);
      }}
    />
    {(savingContainers.size > 0 || containerDetailsLoading || !chainReadyAfterLoad || autoFillingContainers.size > 0 || autoFillingContainers3.size > 0) && (
      <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.35)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9999 }}>
        <div style={{ background: "#fff", borderRadius: 12, padding: "32px 48px", display: "flex", flexDirection: "column", alignItems: "center", gap: 16, boxShadow: "0 8px 32px rgba(0,0,0,0.18)" }}>
          <div style={{ width: 36, height: 36, border: "3px solid #E2E8F0", borderTopColor: "#3B82F6", borderRadius: "50%", animation: "planning-spin 0.7s linear infinite" }} />
          <div style={{ fontSize: 14, fontWeight: 600, color: "#1E293B" }}>
            {savingContainers.size > 0 ? "저장 중..." : autoFillingContainers.size > 0 || autoFillingContainers3.size > 0 ? "발주량 계산 중..." : "컨테이너 데이터 로딩 중..."}
          </div>
        </div>
      </div>
    )}
    </>
  );
}
