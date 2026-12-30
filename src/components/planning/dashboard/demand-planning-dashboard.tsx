"use client";

import { isCarCoverSku, isSteeringWheelSku } from "@/lib/planning/sku-format";
import { startTransition, useCallback, useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import dynamic from "next/dynamic";
import { toast } from "sonner";
import { ClipboardPaste, Copy, FilterX, PaintBucket, Pipette, Redo2, RotateCcw, Scissors, Search, Trash2, Undo2, WandSparkles } from "lucide-react";
import { DemandPlanningGrid } from "./demand-planning-grid";
import { FORMULA_IDS, FORMULAS_STORAGE_KEY, normalizeFormulaConfig, type FormulaConfig } from "@/lib/planning/custom-formulas";
import { saveLiveFormulas } from "@/lib/planning-custom-formulas/client";
import { resetContainerSubcolumnOrder } from "@/lib/planning/container-column-order";
import type { ColumnFilter } from "@/lib/planning/column-filter";
import type { GridSort } from "@/lib/planning/grid-sort";
import type { PlanningFormatHistoryChange, PlanningFormatHistoryRecorder, PlanningViewHistoryRecorder, PlanningViewStatePatch } from "./demand-planning-grid";
import { ConditionalFormattingPanel } from "./conditional-formatting-panel";
import { PlanningColorPalettePopover } from "./planning-color-palette";
import { StatusBar } from "./status-bar";
import {
  ALL_COLS,
  ALL_GROUP_KEYS,
  COMPACT_COLUMN_IDS,
  DASHBOARD_FILTERS_STORAGE_KEY,
  columnAppliesToCategories,
  loadSavedDashboardFilters,
  mergeMovedColumnOrder,
  normalizeDashboardFilters,
  sameColumnOrder,
  viewStateSubset,
  parseUrgencyParam,
  serializeDashboardFilters,
  CON_SUBCOLS,
  CELL_COLORS_STORAGE_KEY,
  CELL_TEXT_FORMATS_STORAGE_KEY,
  COLUMN_FILTER_MENU_SIZE_STORAGE_KEY,
  DEFAULT_ROW_HEIGHT,
  MAX_ROW_HEIGHT,
  MIN_ROW_HEIGHT,
  ROW_HEIGHT_STORAGE_KEY,
  HEADER_HEIGHT_STORAGE_KEY,
  ROW_HEIGHTS_STORAGE_KEY,
  COLUMN_COLORS_STORAGE_KEY,
  COLUMN_ORDER_STORAGE_KEY,
  COLUMN_TEXT_FORMATS_STORAGE_KEY,
  GROUP_BTN_LABELS,
  GROUP_LABELS,
  DEFAULT_FREEZE,
  defaultContainerHeaderPalette,
  COLUMN_WIDTHS_STORAGE_KEY,
  TINT_COLORS,
  getPlanningAnchor,
  setPlanningAnchor,
  emptySkuPartFilters,
  FLOOR_MAT_TYPES,
  baseCategoryForRow,
  hasAnySkuPartFilter,
  type SkuPartFiltersByCategory,
  loadSavedColumnColors,
  loadSavedColumnOrder,
  completeBaseColumnOrder,
  ensureAdditionalNotesInColumnOrder,
  freezeColumnAfterHiding,
  loadSavedCellColors,
  loadSavedColumnTextFormats,
  loadSavedCellTextFormats,
  loadSavedColumnFilterMenuSize,
  loadSavedHeaderHeight,
  loadSavedRowHeight,
  loadSavedRowHeights,
  normalizeHeaderHeight,
  normalizeRowHeight,
  normalizeRowHeights,
  loadSavedColumnWidths,
  normalizeColumnFilterMenuSize,
  skuFilterKeysForProduct,
  skuPartsForRow,
  cellColorOverridesForColumns,
  clearCellColorOverridesForColumns,
} from "./columns";
import type { CellColorSettings, CellTextFormatSettings, ColumnColorSettings, ColumnFilterMenuSize, ColumnOrder, ColumnTextFormatSettings, ColumnVisibility, ColumnWidths, EditMenuActions, EditMenuAvailability, DashboardFiltersState, FloorMatType, RowHeights, SalesStatus, SkuPartFilterKey, SkuPartFilters, TextFormatSettings } from "./columns";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { useDemandPlanningData } from "@/features/planning/demand-planning-data";
import { workbenchPushNotice, workbenchSalesRateNotice } from "@/features/planning/workbench-push-notice";
import type { VelocityMode } from "@/features/planning/demand-planning-data";
import { ScenarioApi } from "@/features/planning/scenarios";
import { projectRowsForScenario } from "@/features/planning/scenario-projection";
import type {
  ScenarioApplyDiff,
  ScenarioApplySelection,
  ScenarioOverlay,
  ScenarioSummary,
} from "@/features/planning/scenarios";
import { ScenarioTabBar } from "./scenario-tab-bar";
import { ToolbarMultiSelect, type ToolbarMultiSelectOption } from "./toolbar-multi-select";
import { ApplyToLiveDialog } from "./apply-to-live-dialog";
import { SyncHistoryDialog } from "./sync-history-dialog";
import { planningLocalDateString } from "@/lib/planning/date-utils";
import {
  DEFAULT_SEASONAL_FACTORS,
  SEASONAL_FACTORS_STORAGE_KEY,
  loadSavedSeasonalFactors,
  type SeasonalFactors,
} from "@/lib/planning/seasonal-factors";
import {
  DEFAULT_SALES_WINDOW_WEIGHTS,
  SALES_WINDOW_WEIGHTS_STORAGE_KEY,
  labelWithSalesWindowWeight,
  loadSavedSalesWindowWeights,
  normalizeSalesWindowWeights,
  type SalesWindowWeights,
} from "@/lib/planning/sales-window-weights";
import {
  DEFAULT_OOS_LOST_DEMAND_WEIGHTS,
  OOS_LOST_DEMAND_WEIGHTS_STORAGE_KEY,
  loadSavedOosLostDemandWeights,
  normalizeOosLostDemandWeights,
  type OosLostDemandWeights,
} from "@/lib/planning/oos-lost-demand-weights";
import {
  DEFAULT_GRADIENT,
  DEFAULT_GRADIENT_SC,
  GRADIENT_SC_STORAGE_KEY,
  GRADIENT_STORAGE_KEY,
  loadSavedGradient,
  loadSavedGradientSC,
  saveGradient,
  saveGradientSC,
  type GradientTier,
} from "@/lib/planning/gradient-config";
import type { BaseCategoryFilter, CategoryFilter, ColumnGroupKey, ContainerMeta, DemandRow, UrgencyFilter } from "@/types/demand-planning";
import {
  CATEGORY_CODE_OPTIONS,
  CATEGORY_GROUP_OPTIONS,
  parseCategoryCodesParam,
  serializeCategoryCodes,
} from "./category-groups";
import { apiPath } from "@/lib/api-path";
import { useI18n } from "@/lib/i18n/i18n-provider";
import { usePermissions } from "@/lib/hooks/use-permissions";
import {
  CONDITIONAL_FORMAT_RULES_STORAGE_KEY,
  loadSavedConditionalFormatRules,
  restoreConditionalFormatRules,
  CAR_COVER_CBM_RULE,
  type ConditionalFormatRange,
  type ConditionalFormatRule,
} from "@/lib/planning/conditional-formatting";

const AgDemandPlanningGrid = dynamic(
  () => import("./ag-demand-planning-grid").then((module) => module.AgDemandPlanningGrid),
  { ssr: false },
);

const DEFAULT_GROUP_VIS: Record<ColumnGroupKey, boolean> = {
  fix: true,
  fmset: true,
  stock: true,
  wsales: true,
  esales: true,
  fbasales: true,
  wavg: true,
  eavg: true,
  fba: true,
  s30: true,
  tavg: true,
  oos: true,
  inb: true,
  con: false,
};

/** Whether draft containers count as inbound in the row-level figures
 *  (Total Inbound, the container list) and in what Apply to Live writes. The
 *  container columns are a separate read and always include drafts, which is
 *  why Copy Live does not take this flag: it copies every column. */
const INCLUDE_DRAFT_CONTAINERS = false;
/** Apply to Live writes draft containers too (planning team, 2026-11-23): a tab
 *  copied from Live holds their quantities, and leaving them out meant an edit
 *  made to a draft column on the tab never reached Live. Separate from the flag
 *  above, which is about the row-level figures. */
const APPLY_INCLUDES_DRAFTS = true;

/** How long a category change waits before refetching. Short, because the
 *  category picker commits on its Apply button rather than on each tick, so
 *  this only ever covers one change at a time. */
const CATEGORY_CHANGE_DEBOUNCE_MS = 60;

/** Every sales status a row can carry, in the order the status badge already
 *  ranks them: the two that make up almost the whole catalogue first, then the
 *  exceptions. Hold shows as Workbench's "On Hold"; TBD went on 2026-12-24. */
const SALES_STATUS_FILTER_OPTIONS: ToolbarMultiSelectOption<SalesStatus>[] = [
  { value: "Original", label: "Original" },
  { value: "Custom", label: "Custom" },
  { value: "Part", label: "Part" },
  { value: "SWC", label: "SWC" },
  { value: "Hold", label: "On Hold" },
  { value: "Discontinued", label: "Discontinued" },
];

const FLOOR_MAT_TYPE_FILTER_OPTIONS: ToolbarMultiSelectOption<FloorMatType>[] = FLOOR_MAT_TYPES.map((value) => ({
  value,
  label: value,
}));

/** The urgency bands, keeping the colours the single-choice select used to
 *  paint itself with. "Overstock" had no option at all before, even though a
 *  `?status=over` link from the home dashboard could switch it on. */
const URGENCY_FILTER_OPTIONS: ToolbarMultiSelectOption<UrgencyFilter>[] = [
  { value: "crit", label: "Critical", tone: { border: "#f0aaaa", background: "#FFEDED", color: "#C42020" } },
  { value: "warn", label: "Warning", tone: { border: "#f0d0aa", background: "#FEF3D8", color: "#9A5200" } },
  { value: "bo", label: "BackOrder", tone: { border: "#aac0f0", background: "#E5EEFF", color: "#1A4FC0" } },
  { value: "over", label: "Overstock", tone: { border: "#a0b4f0", background: "#EEF3FF", color: "#1940B0" } },
  // Same colours as the `Nd` mark next to the Master SKU (.replacing-soon-mark).
  { value: "rs", label: "Replacing Soon", tone: { border: "#f5c97a", background: "#FFF7E6", color: "#B45309" } },
  // Takes those SKUs off the grid, and so out of the automatic orders too.
  { value: "no_rs", label: "Exclude Replacing Soon", excludes: "rs" },
];

const COLUMN_SETTINGS_STORAGE_KEY = "planning-dashboard-column-settings";
/** Undo-only. The category selection rides `?product=` rather than the saved
 *  preference blob, so it has no storage key of its own to be recorded under
 *  — but it still has to be undoable like the other two toolbar filters. */
const CATEGORY_FILTER_HISTORY_KEY = "planning-dashboard-category-filter";
const CONTAINER_VISIBILITY_STORAGE_KEY = "planning-dashboard-container-visibility";
const PINNED_CONTAINER_COLUMNS_KEY = "planning-dashboard-pinned-container-columns";
const CONTAINER_ORDER_CUSTOMIZED_STORAGE_KEY = "planning-dashboard-container-order-customized";
const COLUMN_HEADER_NAMES_STORAGE_KEY = "planning-dashboard-column-header-names";
const SETTINGS_SECTION_TITLE_STYLE = {
  color: "#1D4ED8",
  fontSize: 11,
  fontWeight: 800,
  textTransform: "uppercase" as const,
  letterSpacing: "0.06em",
};

const FILL_COLOR_ROWS = [
  ["#000000", "#434343", "#666666", "#999999", "#B7B7B7", "#CCCCCC", "#D9D9D9", "#EFEFEF", "#F3F3F3", "#FFFFFF"],
  ["#980000", "#FF0000", "#FF9900", "#FFFF00", "#00FF00", "#00FFFF", "#4A86E8", "#0000FF", "#9900FF", "#FF00FF"],
  ["#E6B8AF", "#F4CCCC", "#FCE5CD", "#FFF2CC", "#D9EAD3", "#D0E0E3", "#C9DAF8", "#CFE2F3", "#D9D2E9", "#EAD1DC"],
  ["#DD7E6B", "#EA9999", "#F9CB9C", "#FFE599", "#B6D7A8", "#A2C4C9", "#A4C2F4", "#9FC5E8", "#B4A7D6", "#D5A6BD"],
  ["#CC4125", "#E06666", "#F6B26B", "#FFD966", "#93C47D", "#76A5AF", "#6D9EEB", "#6FA8DC", "#8E7CC3", "#C27BA0"],
  ["#A61C00", "#CC0000", "#E69138", "#F1C232", "#6AA84F", "#45818E", "#3C78D8", "#3D85C6", "#674EA7", "#A64D79"],
  ["#85200C", "#990000", "#B45F06", "#BF9000", "#38761D", "#134F5C", "#1155CC", "#0B5394", "#351C75", "#741B47"],
  ["#5B0F00", "#660000", "#783F04", "#7F6000", "#274E13", "#0C343D", "#1C4587", "#073763", "#20124D", "#4C1130"],
] as const;

const STANDARD_FILL_COLORS = ["#000000", "#FFFFFF", "#EA4335", "#FB8C00", "#FABB05", "#34A853", "#24C1E0", "#4285F4", "#7E57C2", "#EC407A"] as const;

function paletteCheckColor(color: string) {
  const hex = color.replace("#", "");
  const red = Number.parseInt(hex.slice(0, 2), 16);
  const green = Number.parseInt(hex.slice(2, 4), 16);
  const blue = Number.parseInt(hex.slice(4, 6), 16);
  return (red * 299 + green * 587 + blue * 114) / 1000 > 155 ? "#1A1917" : "#FFFFFF";
}

function defaultCellTextFontSize(columnId: string | undefined) {
  if (!columnId) return 11;
  return columnId === "next_eta" || /(?:^con:|::)(?:esod|psod)$/.test(columnId) ? 10 : 11;
}

function sharedContainerColumnId(columnId: string) {
  const separator = columnId.indexOf("::");
  return separator >= 0 ? `con:${columnId.slice(separator + 2)}` : null;
}

function defaultCellFillColor(columnId: string, containers: ContainerMeta[]) {
  const sharedColumnId = sharedContainerColumnId(columnId);
  if (sharedColumnId) {
    const subColumnId = sharedColumnId.slice(4);
    const column = CON_SUBCOLS.find((candidate) => candidate.id === subColumnId);
    const containerName = columnId.slice(0, columnId.indexOf("::"));
    const baseline = containers.find((container) => container.name === containerName)?.status === "baseline";
    return baseline ? "#E2E0DC" : TINT_COLORS[column?.tint ?? ""] ?? "#FFFFFF";
  }
  const column = ALL_COLS.find((candidate) => candidate.id === columnId);
  return TINT_COLORS[column?.tint ?? ""] ?? "#FFFFFF";
}

function persistPlanningPreference(key: string, value: Record<string, unknown>) {
  if (Object.keys(value).length) window.localStorage.setItem(key, JSON.stringify(value));
  else window.localStorage.removeItem(key);
}

function DeferredColorInput({
  value,
  ariaLabel,
  onCommit,
}: {
  value: string;
  ariaLabel: string;
  onCommit: (color: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const pendingColorRef = useRef(value.toUpperCase());
  const committedColorRef = useRef(value.toUpperCase());
  const commitTimerRef = useRef<number | null>(null);
  const onCommitRef = useRef(onCommit);

  useEffect(() => {
    onCommitRef.current = onCommit;
  }, [onCommit]);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;

    const commit = () => {
      if (commitTimerRef.current !== null) {
        window.clearTimeout(commitTimerRef.current);
        commitTimerRef.current = null;
      }
      const next = pendingColorRef.current.toUpperCase();
      if (next === committedColorRef.current) return;
      committedColorRef.current = next;
      onCommitRef.current(next);
    };
    const scheduleCommit = () => {
      pendingColorRef.current = input.value.toUpperCase();
      if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current);
      // React's color-input onChange tracks the native `input` event and can fire
      // dozens of times while the OS picker is dragged. Listening to the native
      // committed `change` event and coalescing it keeps the picker responsive.
      commitTimerRef.current = window.setTimeout(commit, 120);
    };
    const handleInput = () => {
      pendingColorRef.current = input.value.toUpperCase();
    };

    input.addEventListener("input", handleInput);
    input.addEventListener("change", scheduleCommit);
    input.addEventListener("blur", commit);
    return () => {
      input.removeEventListener("input", handleInput);
      input.removeEventListener("change", scheduleCommit);
      input.removeEventListener("blur", commit);
      if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current);
    };
  }, []);

  return (
    <input
      ref={inputRef}
      type="color"
      defaultValue={value}
      aria-label={ariaLabel}
      style={{ height: 1, opacity: 0, position: "absolute", width: 1 }}
    />
  );
}

/** Debounced numeric stepper. Named for its first use (per-column font size)
 *  and reused for row height: both commit a value that forces the whole grid to
 *  re-render, so rapid typing and button repeats have to stay local until the
 *  user settles. The min/max/label are parameters; the defaults are the font
 *  size ones. */
function DeferredFontSizeControl({
  value,
  onCommit,
  disabled = false,
  min = 6,
  max = 48,
  label = "Font size",
}: {
  value: number;
  onCommit: (value: number) => void;
  disabled?: boolean;
  min?: number;
  max?: number;
  label?: string;
}) {
  // `draft` is null unless the user is mid-edit, so the control otherwise
  // renders whatever `value` currently is. That is what makes an outside
  // change — the Reset button, or a drag on the grid — actually show up here;
  // holding the last typed string instead left the box reading 49 after a
  // reset, which looked like the reset had done nothing.
  const [draft, setDraft] = useState<string | null>(null);
  const commitTimerRef = useRef<number | null>(null);
  const onCommitRef = useRef(onCommit);

  useEffect(() => {
    onCommitRef.current = onCommit;
  }, [onCommit]);

  useEffect(() => () => {
    if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current);
  }, []);

  const shownValue = draft !== null && Number.isFinite(Number(draft)) ? Number(draft) : value;
  const normalized = (next: number) => Math.min(max, Math.max(min, Math.round(next)));
  const commit = (next = shownValue) => {
    if (commitTimerRef.current !== null) {
      window.clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }
    const finalValue = normalized(next);
    setDraft(null);
    if (finalValue === value) return;
    onCommitRef.current(finalValue);
  };
  const updateDraft = (next: number) => {
    const finalValue = normalized(next);
    setDraft(String(finalValue));
    if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current);
    // Keep rapid typing/spinner/button repeats local to this small control, then
    // refresh and persist the grid once with the final value.
    commitTimerRef.current = window.setTimeout(() => commit(finalValue), 140);
  };

  return (
    <div style={{ alignItems: "center", display: "flex", gap: 5, opacity: disabled ? 0.45 : 1 }}>
      <button type="button" disabled={disabled} aria-label={`Decrease ${label.toLowerCase()}`} onClick={() => updateDraft(shownValue - 1)} style={{ background: "#fff", border: "1px solid #CBD5E1", borderRadius: 4, cursor: disabled ? "default" : "pointer", fontSize: 16, height: 27, lineHeight: 1, padding: 0, width: 27 }}>−</button>
      <input
        type="number"
        min={min}
        max={max}
        disabled={disabled}
        aria-label={label}
        value={draft ?? String(value)}
        onChange={(event) => {
          setDraft(event.target.value);
          const next = Number(event.target.value);
          if (Number.isFinite(next)) updateDraft(next);
        }}
        onBlur={() => commit()}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            commit();
            event.currentTarget.blur();
          }
        }}
        style={{ border: "1px solid #94A3B8", borderRadius: 4, fontSize: 12, height: 27, padding: "2px 3px", textAlign: "center", width: 44, cursor: disabled ? "default" : "text" }}
      />
      <button type="button" disabled={disabled} aria-label={`Increase ${label.toLowerCase()}`} onClick={() => updateDraft(shownValue + 1)} style={{ background: "#fff", border: "1px solid #CBD5E1", borderRadius: 4, cursor: disabled ? "default" : "pointer", fontSize: 16, height: 27, lineHeight: 1, padding: 0, width: 27 }}>+</button>
    </div>
  );
}

function FillColorPopover({
  enabled,
  currentColor,
  targetLabel,
  onApply,
  onReset,
}: {
  enabled: boolean;
  currentColor: string;
  targetLabel: string;
  onApply: (color: string) => void;
  onReset: () => boolean;
}) {
  return (
    <PlanningColorPalettePopover
      currentColor={currentColor}
      targetLabel={targetLabel}
      ariaKind="fill"
      onApply={onApply}
      onReset={onReset}
      trigger={
        <button
          type="button"
          disabled={!enabled}
          aria-label="Fill color"
          title={enabled ? `Fill color: ${targetLabel}` : "Select column headers or grid cells first"}
          style={{
            alignItems: "center",
            background: enabled ? "#fff" : "#F5F4EF",
            border: "1px solid #C2BFB5",
            borderRadius: 4,
            color: enabled ? "#1A1917" : "#A8A49E",
            cursor: enabled ? "pointer" : "default",
            display: "inline-flex",
            flexDirection: "column",
            flexShrink: 0,
            height: 30,
            justifyContent: "center",
            padding: "3px 7px 2px",
            width: 32,
          }}
        >
          <PaintBucket size={15} aria-hidden="true" />
          <span aria-hidden="true" style={{ backgroundColor: enabled ? currentColor : "#A8A49E", border: enabled && currentColor.toUpperCase() === "#FFFFFF" ? "1px solid #94A3B8" : "none", boxSizing: "border-box", display: "block", flexShrink: 0, height: 4, marginTop: 1, width: 18 }} />
        </button>
      }
    />
  );
}

function TextFormatPopover({
  enabled,
  format,
  targetLabel,
  onChange,
  onReset,
  fontSizeDisabled = false,
}: {
  enabled: boolean;
  format: Required<TextFormatSettings>;
  targetLabel: string;
  onChange: (patch: TextFormatSettings) => void;
  onReset: () => boolean;
  fontSizeDisabled?: boolean;
}) {
  const { pick } = useI18n();
  const currentColor = format.color.toUpperCase();
  const [open, setOpen] = useState(false);
  const applyColorAndClose = (color: string) => {
    onChange({ color });
    setOpen(false);
  };
  const resetAndClose = () => {
    if (onReset()) setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={!enabled}
          aria-label="Text formatting"
          title={enabled ? `Text formatting: ${targetLabel}` : "Select column headers or grid cells first"}
          style={{ alignItems: "center", background: enabled ? "#fff" : "#F5F4EF", border: "1px solid #C2BFB5", borderRadius: 4, color: enabled ? "#1A1917" : "#A8A49E", cursor: enabled ? "pointer" : "default", display: "inline-flex", flexDirection: "column", flexShrink: 0, fontFamily: "Arial, sans-serif", fontSize: 15, fontWeight: format.bold ? 800 : 500, height: 30, justifyContent: "center", padding: "2px 7px 1px", width: 32 }}
        >
          <span
            aria-hidden="true"
            style={{
              borderBottom: `4px solid ${enabled ? currentColor : "#A8A49E"}`,
              boxSizing: "border-box",
              display: "block",
              flexShrink: 0,
              lineHeight: "15px",
              minHeight: 20,
              textAlign: "center",
              width: 18,
              ...(enabled && currentColor === "#FFFFFF" ? { boxShadow: "inset 0 -1px #94A3B8" } : {}),
            }}
          >
            A
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={4} style={{ background: "#FFFFFF", boxShadow: "0 10px 28px rgba(15,23,42,.2)", opacity: 1, padding: 10, width: 244 }}>
        <div style={{ color: "#64748B", fontSize: 10, fontWeight: 700, marginBottom: 7, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={targetLabel}>
          {targetLabel}
        </div>
        <button type="button" onClick={resetAndClose} style={{ alignItems: "center", background: "transparent", border: "none", color: "#334155", cursor: "pointer", display: "flex", fontSize: 12, gap: 7, marginBottom: 8, padding: "2px 0" }}>
          <RotateCcw size={14} aria-hidden="true" /> Reset
        </button>
        <div style={{ alignItems: "center", display: "flex", gap: 8, marginBottom: fontSizeDisabled ? 2 : 10 }}>
          <DeferredFontSizeControl
            key={`${targetLabel}:${format.fontSize}`}
            value={format.fontSize}
            onCommit={(fontSize) => onChange({ fontSize })}
            disabled={fontSizeDisabled}
          />
          <button
            type="button"
            disabled={fontSizeDisabled}
            aria-label="Bold"
            aria-pressed={format.bold}
            onClick={() => onChange({ bold: !format.bold })}
            style={{ background: format.bold ? "#DBEAFE" : "#fff", border: format.bold ? "1px solid #60A5FA" : "1px solid #CBD5E1", borderRadius: 4, color: format.bold ? "#1D4ED8" : "#1E293B", cursor: fontSizeDisabled ? "default" : "pointer", fontSize: 14, fontWeight: 800, height: 27, marginLeft: 3, opacity: fontSizeDisabled ? 0.45 : 1, padding: 0, width: 29 }}
          >
            B
          </button>
        </div>
        {fontSizeDisabled && (
          <div
            style={{ color: "#94A3B8", fontSize: 10, marginBottom: 8, lineHeight: 1.35 }}
            title={pick(
              "컨테이너 헤더 안의 글자 크기와 굵기는 고정되어 있어 변경이 반영되지 않습니다.",
              "Font size and bold are fixed for container headers, so changes are not applied.",
            )}
          >
            {pick(
              "컨테이너 헤더는 글자 크기와 굵기를 지원하지 않습니다.",
              "Container headers do not support font size or bold formatting.",
            )}
          </div>
        )}
        <div style={{ borderTop: "1px solid #CBD5E1", color: "#475569", fontSize: 9, fontWeight: 700, letterSpacing: ".04em", paddingTop: 7 }}>FONT COLOR</div>
        <div style={{ display: "grid", gap: 3, gridTemplateColumns: "repeat(10, 19px)", marginTop: 6 }}>
          {FILL_COLOR_ROWS.flat().map((color, index) => (
            <button
              key={`${color}-${index}`}
              type="button"
              aria-label={`Set font color ${color}`}
              title={color}
              onClick={() => applyColorAndClose(color)}
              style={{ alignItems: "center", background: color, border: color === "#FFFFFF" ? "1px solid #CBD5E1" : "1px solid transparent", borderRadius: "50%", color: paletteCheckColor(color), cursor: "pointer", display: "inline-flex", fontSize: 13, fontWeight: 800, height: 19, justifyContent: "center", lineHeight: 1, padding: 0, width: 19 }}
            >
              {currentColor === color ? "✓" : null}
            </button>
          ))}
        </div>
        <div style={{ borderTop: "1px solid #CBD5E1", color: "#475569", fontSize: 9, fontWeight: 700, letterSpacing: ".04em", marginTop: 9, paddingTop: 7 }}>STANDARD</div>
        <div style={{ display: "flex", gap: 3, marginTop: 5 }}>
          {STANDARD_FILL_COLORS.map((color) => (
            <button key={color} type="button" aria-label={`Set standard font color ${color}`} onClick={() => applyColorAndClose(color)} style={{ alignItems: "center", background: color, border: color === "#FFFFFF" ? "1px solid #CBD5E1" : "1px solid transparent", borderRadius: "50%", color: paletteCheckColor(color), cursor: "pointer", display: "inline-flex", fontSize: 13, fontWeight: 800, height: 19, justifyContent: "center", lineHeight: 1, padding: 0, width: 19 }}>
              {currentColor === color ? "✓" : null}
            </button>
          ))}
        </div>
        <div style={{ borderTop: "1px solid #CBD5E1", color: "#475569", fontSize: 9, fontWeight: 700, letterSpacing: ".04em", marginTop: 9, paddingTop: 7 }}>CUSTOM</div>
        <label title="Choose custom font color" style={{ alignItems: "center", cursor: "pointer", display: "inline-flex", gap: 6, marginTop: 6 }}>
          <span aria-hidden="true" style={{ background: currentColor, border: "1px solid #CBD5E1", borderRadius: "50%", height: 19, width: 19 }} />
          <Pipette size={15} aria-hidden="true" />
          <span style={{ color: "#475569", fontSize: 11 }}>Custom color</span>
          <DeferredColorInput key={currentColor} value={currentColor} ariaLabel="Custom font color" onCommit={applyColorAndClose} />
        </label>
      </PopoverContent>
    </Popover>
  );
}

type ColumnSettings = {
  groupVis: Record<ColumnGroupKey, boolean>;
  columnVis: ColumnVisibility;
  compactMode: boolean;
  showMistake: boolean;
  showZeroSales: boolean;
  freezeUntil: string;
};

type ColumnSettingsDraft = {
  columnVis: ColumnVisibility;
  compactMode: boolean;
  showZeroSales: boolean;
  freezeUntil: string;
  skuPartFilters: SkuPartFiltersByCategory;
  hiddenContainers: Set<string>;
  hiddenBases: Set<string>;
  hiddenContainerColumns: Set<string>;
};

const BASE_COLORABLE_COLUMNS = [
  ...ALL_COLS.map((column) => ({
    id: column.id,
    label: column.label.replace("\n", " "),
  })),
  ...CON_SUBCOLS.map((column) => ({
    id: `con:${column.id}`,
    label: `Container ${column.label.replace("\n", " ")}`,
  })),
];

type ColumnVisibilityGroup = ColumnGroupKey | "custom-formulas";
type ColumnVisibilityItem = {
  id: string;
  label: string;
  group: ColumnVisibilityGroup;
  compact: boolean;
  kind: "base" | "container" | "formula";
};

const COLUMN_VISIBILITY_GROUP_KEYS: ColumnGroupKey[] = ["fix", ...ALL_GROUP_KEYS];

const COLUMN_VISIBILITY_ITEMS: ColumnVisibilityItem[] = [
  ...ALL_COLS.map((column) => ({
    id: column.id,
    label: column.label.replace("\n", " "),
    group: column.grp,
    compact: COMPACT_COLUMN_IDS.has(column.id),
    kind: "base" as const,
  })),
  ...CON_SUBCOLS.map((column) => ({
    id: `con:${column.id}`,
    label: column.id === "remaining" ? "Rem. Qty" : column.label.replace("\n", " "),
    group: "con" as const,
    compact: false,
    kind: "container" as const,
  })),
];

const DEFAULT_COLUMN_VISIBILITY_GROUPS_OPEN = Object.fromEntries(
  COLUMN_VISIBILITY_GROUP_KEYS.map((key) => [key, true]),
) as Record<ColumnGroupKey, boolean>;

const SKU_FILTER_LABELS: Record<SkuPartFilterKey, string> = {
  formula: "Type",
  fabric: "Fabric",
  seat: "Seat",
  no: "No.",
  size: "Size",
  color: "Color",
  tone: "Tone",
  type: "Color Type",
  prefix: "Prefix",
  productCode: "Product",
  surface: "Surface",
  material: "Material",
  vehiclePosition: "Position",
  make: "Make",
  model: "Model#",
};

function sortSkuFilterValues(values: Iterable<string>) {
  return Array.from(values)
    .filter(Boolean)
    .sort((left, right) => left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" }));
}

function cloneSkuPartFilters(filters: SkuPartFiltersByCategory): SkuPartFiltersByCategory {
  return Object.fromEntries(
    Object.entries(filters).map(([category, group]) => [
      category,
      Object.fromEntries(Object.entries(group).map(([key, values]) => [key, [...values]])),
    ]),
  ) as SkuPartFiltersByCategory;
}

// The Columns panel's version of the same rule the grid's hide actions use:
// a hidden freeze column hands the freeze to its nearest shown neighbour.
function freezeColumnForVisibility(columnVis: ColumnVisibility, currentFreeze: string, columnOrder: ColumnOrder): string {
  return freezeColumnAfterHiding(currentFreeze, columnOrder, (id) => columnVis[id] !== false);
}

function skuFilterSummary(values: string[]) {
  if (!values.length) return "All";
  if (values.length <= 2) return values.join(", ");
  return `${values.slice(0, 2).join(", ")} +${values.length - 2}`;
}

const BASE_CATEGORY_ORDER: BaseCategoryFilter[] = ["sc", "cc", "fm", "ac"];

function skuFilterLabel(key: SkuPartFilterKey, product: BaseCategoryFilter | undefined) {
  if (product === "sc" && key === "seat") return "Seat Position";
  if (product === "sc" && key === "no") return "Size";
  if (product === "sc" && key === "tone") return "Color Type";
  if (product === "fm") {
    const floorMatLabels: Partial<Record<SkuPartFilterKey, string>> = {
      prefix: "SKU 1",
      productCode: "SKU 2",
      surface: "SKU 3",
      material: "SKU 4",
      vehiclePosition: "SKU 5",
      make: "SKU 6",
      model: "SKU 7",
    };
    return floorMatLabels[key] ?? SKU_FILTER_LABELS[key];
  }
  return SKU_FILTER_LABELS[key];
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

function compareContainersByEtaAndName(a: ContainerMeta, b: ContainerMeta) {
  // Starting stock precedes every shipment, including overdue arrivals.
  if (a.status === "baseline") return b.status === "baseline" ? 0 : -1;
  if (b.status === "baseline") return 1;
  const aTime = a.eta ? new Date(a.eta).getTime() : Number.POSITIVE_INFINITY;
  const bTime = b.eta ? new Date(b.eta).getTime() : Number.POSITIVE_INFINITY;
  if (aTime !== bTime) return aTime - bTime;
  return a.name.localeCompare(b.name);
}

function resetContainerGroupsToEtaOrder(current: ColumnOrder, containers: ContainerMeta[]): ColumnOrder {
  const baseColumnIds: string[] = [];
  const existingIdsByContainer = new Map<string, string[]>();
  const existingContainerNames: string[] = [];

  for (const columnId of current) {
    const separator = columnId.lastIndexOf("::");
    if (separator <= 0) {
      baseColumnIds.push(columnId);
      continue;
    }
    const containerName = columnId.slice(0, separator);
    if (!existingIdsByContainer.has(containerName)) {
      existingIdsByContainer.set(containerName, []);
      existingContainerNames.push(containerName);
    }
    existingIdsByContainer.get(containerName)!.push(columnId);
  }

  const sortedNames = [...new Set(
    [...containers]
      .sort(compareContainersByEtaAndName)
      .map((container) => container.name),
  )];
  const sortedNameSet = new Set(sortedNames);
  const idsForContainer = (containerName: string) => {
    const existing = existingIdsByContainer.get(containerName) ?? [];
    return resetContainerSubcolumnOrder(
      containerName,
      existing,
      CON_SUBCOLS.map((column) => column.id),
    );
  };

  return [
    ...baseColumnIds,
    ...sortedNames.flatMap(idsForContainer),
    ...existingContainerNames.filter((name) => !sortedNameSet.has(name)).flatMap(idsForContainer),
  ];
}

function getColumnVisibilityForPreset(preset: "all" | "core" | "compact", items = COLUMN_VISIBILITY_ITEMS): ColumnVisibility {
  const coreGroups = new Set<ColumnVisibilityGroup>(["fix", "stock", "s30", "tavg", "inb"]);
  return Object.fromEntries(
    items.map((item) => {
      const visible = preset === "all"
        ? true
        : preset === "core"
          ? item.group === "con" || item.group === "fix" || coreGroups.has(item.group)
          : item.group === "con" || (item.kind === "base" && (item.group === "fix" || coreGroups.has(item.group)) && item.compact);
      return [item.id, visible];
    }),
  );
}

function getColumnVisibilityFromGroups(groupVis: Record<ColumnGroupKey, boolean>, compactMode: boolean): ColumnVisibility {
  return Object.fromEntries(
    COLUMN_VISIBILITY_ITEMS.map((item) => {
      const groupVisible = item.group === "fix" || item.group === "custom-formulas" || groupVis[item.group];
      const compactVisible = !compactMode || (item.kind === "base" && item.compact);
      return [item.id, groupVisible && compactVisible];
    }),
  );
}

function getGroupVisibilityFromColumns(columnVis: ColumnVisibility): Record<ColumnGroupKey, boolean> {
  return {
    ...DEFAULT_GROUP_VIS,
    ...Object.fromEntries(
      ALL_GROUP_KEYS.map((key) => [
        key,
        COLUMN_VISIBILITY_ITEMS.some((item) => item.group === key && columnVis[item.id] !== false),
      ]),
    ),
  } as Record<ColumnGroupKey, boolean>;
}

function normalizeColumnVisibility(value: unknown): ColumnVisibility | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const stored = value as Record<string, unknown>;
  return Object.fromEntries(
    [...COLUMN_VISIBILITY_ITEMS.map((item) => item.id), ...FORMULA_IDS].map((id) => [id, typeof stored[id] === "boolean" ? stored[id] : true]),
  ) as ColumnVisibility;
}

function columnVisibilityEquals(left: ColumnVisibility, right: ColumnVisibility, items = COLUMN_VISIBILITY_ITEMS): boolean {
  return items.every((item) => left[item.id] !== false === (right[item.id] !== false));
}

function loadSavedColumnSettings(): Partial<ColumnSettings> {
  if (typeof window === "undefined") return {};
  try {
    const stored = JSON.parse(window.localStorage.getItem(COLUMN_SETTINGS_STORAGE_KEY) ?? "{}") as Record<string, unknown>;
    const savedGroupVis = stored.groupVis && typeof stored.groupVis === "object" && !Array.isArray(stored.groupVis)
      ? stored.groupVis as Record<string, unknown>
      : {};
    const groupVis = {
      ...DEFAULT_GROUP_VIS,
      ...Object.fromEntries(
        ALL_GROUP_KEYS
          .filter((key) => typeof savedGroupVis[key] === "boolean")
          .map((key) => [key, savedGroupVis[key]]),
      ),
    } as Record<ColumnGroupKey, boolean>;
    const freezeUntil = typeof stored.freezeUntil === "string" && ALL_COLS.some((col) => col.id === stored.freezeUntil)
      ? stored.freezeUntil
      : undefined;
    const compactMode = typeof stored.compactMode === "boolean" ? stored.compactMode : undefined;
    const columnVis = normalizeColumnVisibility(stored.columnVis) ?? getColumnVisibilityFromGroups(groupVis, compactMode ?? false);

    return {
      groupVis,
      columnVis,
      compactMode,
      showMistake: typeof stored.showMistake === "boolean" ? stored.showMistake : undefined,
      showZeroSales: typeof stored.showZeroSales === "boolean" ? stored.showZeroSales : undefined,
      freezeUntil,
    };
  } catch {
    return {};
  }
}

/** One row in the toolbar's Edit menu (Undo/Redo/Cut/Copy/Paste/Delete) —
 *  Google Sheets-style: icon + label on the left, shortcut hint on the
 *  right, dimmed and inert when the action doesn't apply to the current
 *  selection/history state. */
function EditMenuItem({
  icon, label, shortcut, disabled, onSelect,
}: { icon: ReactNode; label: string; shortcut: string; disabled: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onSelect}
      style={{
        display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16,
        width: "100%", padding: "7px 10px", borderRadius: 4,
        border: "none", background: "transparent", textAlign: "left",
        fontSize: 12, fontWeight: 600,
        color: disabled ? "#B8B5AE" : "#1A1917",
        cursor: disabled ? "default" : "pointer",
      }}
      onMouseEnter={(e) => { if (!disabled) (e.currentTarget as HTMLButtonElement).style.background = "#F8FAFC"; }}
      onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = "transparent"; }}
    >
      <span style={{ display: "flex", alignItems: "center", gap: 8 }}>{icon}{label}</span>
      <span style={{ fontSize: 11, color: "#94A3B8" }}>{shortcut}</span>
    </button>
  );
}

function SyncConfirmationDialog({
  children,
  onConfirm,
}: {
  children: ReactNode;
  onConfirm: () => void;
}) {
  const { pick } = useI18n();

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>{children}</AlertDialogTrigger>
      <AlertDialogContent className="sm:max-w-xl">
        <AlertDialogHeader>
          <AlertDialogTitle>{pick("Demand Planning 동기화를 시작할까요?", "Start Demand Planning Sync?")}</AlertDialogTitle>
          <AlertDialogDescription className="leading-6">
            {pick(
              "최신 원본 데이터를 가져와 Demand Planning 통계를 다시 계산합니다.",
              "This pulls the latest source data and recalculates Demand Planning statistics.",
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="space-y-4 text-sm">
          <div className="rounded-md border bg-muted/35 p-4">
            <div className="mb-2 font-semibold text-foreground">{pick("실행 작업", "What this Sync does")}</div>
            <ul className="list-disc space-y-1.5 pl-5 text-muted-foreground">
              <li>{pick("판매 스냅샷과 창고별 재고를 최신 데이터로 갱신", "Refresh sales snapshots and warehouse inventory")}</li>
              <li>{pick("Transit 재고와 품절 이력·손실 수요를 다시 계산", "Reconcile transit stock and recalculate OOS history and lost demand")}</li>
              <li>{pick("Link/Custom 판매 통계와 일평균 판매량을 다시 계산", "Recalculate Link/Custom sales statistics and daily averages")}</li>
              <li>{pick("누락된 Master SKU를 보완하고 화면 캐시를 갱신", "Backfill missing Master SKUs and refresh dashboard caches")}</li>
              <li>{pick("활성 SKU의 일평균 판매량(T.Avg 현재)을 Workbench System으로 전송", "Send each active SKU's daily sales rate (T.Avg current) to the Workbench System")}</li>
            </ul>
          </div>

          <div className="rounded-md border border-amber-300 bg-amber-50 p-4 text-amber-950">
            <div className="font-semibold">{pick("시작 전 확인", "Before you continue")}</div>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 leading-5">
              <li>{pick("보통 3~5분 정도 걸리며 데이터 양이나 다른 Sync 작업에 따라 더 오래 걸릴 수 있습니다.", "This usually takes 3–5 minutes and may take longer depending on data volume or another Sync job.")}</li>
              <li>{pick("확인 후 브라우저를 닫거나 다른 페이지로 이동해도 서버 작업은 계속됩니다.", "After confirmation, closing the browser or leaving this page does not cancel the server job.")}</li>
              <li>{pick("전체 작업은 하나의 트랜잭션이 아닙니다. 서버가 재시작되거나 작업이 실패하면 일부 단계만 반영될 수 있습니다.", "The full pipeline is not one transaction. A server restart or failure can leave some steps applied.")}</li>
              <li>{pick("실패 시 Sync History에서 오류를 확인한 뒤 다시 실행하세요. 재실행하면 현재 데이터를 기준으로 다시 계산됩니다.", "If it fails, review Sync History and run it again. A rerun recalculates from the current source data.")}</li>
            </ul>
          </div>
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel>{pick("취소", "Cancel")}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{pick("확인 후 Sync 시작", "Confirm and Start Sync")}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function DemandPlanningDashboard({ gridMode = "native" }: { gridMode?: "native" | "ag-grid" }) {
  const { pick } = useI18n();
  const confirmReset = useCallback((koreanTarget: string, englishTarget: string) => window.confirm(
    pick(
      `${koreanTarget} 설정을 초기화하시겠습니까?\n\n확인을 누르면 즉시 초기화됩니다.`,
      `Reset ${englishTarget}?\n\nClick OK to apply the reset.`,
    ),
  ), [pick]);
  const { can, ready: permissionsReady } = usePermissions();
  const router = useRouter();
  const [velocityMode, setVelocityMode] = useState<VelocityMode>("custom");
  const [todayStr, setTodayStr] = useState("");
  const [asOfDate, setAsOfDate] = useState("");
  const isHistoricalDate = Boolean(todayStr && asOfDate && asOfDate !== todayStr);
  // Set during render rather than from an effect: the column renderers and both
  // grids' chain recompute read the anchor synchronously as they render, so an
  // effect would leave the first paint after a date change still measuring
  // against the previous anchor. Idempotent, so a double render is harmless.
  setPlanningAnchor(isHistoricalDate ? asOfDate : null);
  const searchParams = useSearchParams();
  // Raw category codes, straight from `?product=`. Everything downstream — the
  // data hook, both grids, the container list — has always worked in codes.
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter[]>(
    () => parseCategoryCodesParam(searchParams.get("product")),
  );
  const [salesWindowWeights, setSalesWindowWeights] = useState<SalesWindowWeights>(DEFAULT_SALES_WINDOW_WEIGHTS);
  const [oosLostDemandWeights, setOosLostDemandWeights] = useState<OosLostDemandWeights>(DEFAULT_OOS_LOST_DEMAND_WEIGHTS);
  const {
    data,
    loading,
    containerDetailsLoading,
    containerDetailsLoaded,
    error: loadError,
    syncOutcome,
    reload,
    refetch,
    loadContainerDetails,
  } = useDemandPlanningData(velocityMode, isHistoricalDate ? asOfDate : undefined, INCLUDE_DRAFT_CONTAINERS, categoryFilter, salesWindowWeights, oosLostDemandWeights);

  // Each finished Sync reports its container push and its sales rate push to
  // Workbench once each. The ref keeps a language switch (a new `pick`) from
  // showing the same Sync again.
  const shownSyncSeqRef = useRef(0);
  useEffect(() => {
    if (!syncOutcome || syncOutcome.seq === shownSyncSeqRef.current) return;
    shownSyncSeqRef.current = syncOutcome.seq;
    const notices = [
      workbenchPushNotice(syncOutcome.result?.workbench, pick),
      workbenchSalesRateNotice(syncOutcome.result?.workbenchSalesRates, pick),
    ];
    for (const notice of notices) {
      if (!notice) continue;
      toast[notice.level](notice.message, {
        description: notice.description,
        duration: notice.level === "success" || notice.level === "info" ? 6_000 : 12_000,
      });
    }
  }, [syncOutcome, pick]);
  const [isCategoryPending, startCategoryTransition] = useTransition();
  const [isCategoryLoading, setIsCategoryLoading] = useState(false);
  // Read once, before the filter states below take their initial values.
  const [savedFilters] = useState(loadSavedDashboardFilters);
  // Both empty means no narrowing, which is what the toolbar's "All …" labels
  // say. Held as arrays rather than Sets so their identity is stable across
  // renders: the grid's row memo takes them as dependencies, over ~11k rows.
  const [salesStatusFilter, setSalesStatusFilter] = useState<SalesStatus[]>(savedFilters.salesStatusFilter);
  const [floorMatTypeFilter, setFloorMatTypeFilter] = useState<FloorMatType[]>(savedFilters.floorMatTypeFilter);
  const [urgencyFilter, setUrgencyFilter] = useState<UrgencyFilter[]>(savedFilters.urgencyFilter);
  // Not restored: a search is typed to find one thing, and one restored days
  // later reads as rows gone missing.
  const [search, setSearch] = useState("");
  const [skuPartFilters, setSkuPartFilters] = useState<SkuPartFiltersByCategory>(savedFilters.skuPartFilters);
  // Held here rather than in the grid so a reload can put them back; the grid
  // reads them, edits them through the setter, and reports how many of them
  // the current view can apply.
  const [columnFilters, setColumnFilters] = useState<Map<string, ColumnFilter>>(savedFilters.columnFilters);
  // Kept with the filters, but deliberately apart from them: a sort is an
  // ordering, not a narrowing, so the filter reset does not clear it and it
  // does not count towards the button's badge.
  const [gridSort, setGridSort] = useState<GridSort | null>(savedFilters.sort);
  const [columnFilterCount, setColumnFilterCount] = useState(savedFilters.columnFilters.size);
  const [isSkuFiltersOpen, setIsSkuFiltersOpen] = useState(true);
  // `${category}::${key}` — two categories can both offer a "Color".
  const [openSkuFilterKey, setOpenSkuFilterKey] = useState<string | null>(null);
  const [filteredRows, setFilteredRows] = useState<DemandRow[]>([]);
  const [selectedColorColumns, setSelectedColorColumns] = useState<string[]>([]);
  const [selectedFullColumnIds, setSelectedFullColumnIds] = useState<string[]>([]);
  const [columnHeaderNames, setColumnHeaderNames] = useState<Record<string, string>>({});
  const [activeColorTarget, setActiveColorTarget] = useState<"headers" | "columns" | "cells">("headers");
  const canEditDemandPlanning = permissionsReady && can("demand-planning", "edit");
  const canCreateDemandPlanning = permissionsReady && can("demand-planning", "create");
  const canEditSkuNotes = canEditDemandPlanning;

  useEffect(() => {
    const today = planningLocalDateString();
    // Hydration-safe: browser-local date is only available after mount.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTodayStr(today);
    setAsOfDate((current) => current || today);

    const productParam = searchParams.get("product");
    if (productParam) {
      setCategoryFilter(parseCategoryCodesParam(productParam));
    }
    // `?status=` takes a comma list too, so a link can open on more than one
    // band. The home dashboard's cards still send a single value.
    const statusParam = parseUrgencyParam(searchParams.get("status"));
    if (statusParam.length) {
      setUrgencyFilter(statusParam);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Everything the toolbar and the column headers can narrow the grid by. The
  // category picker is not in here: it chooses which products are being planned
  // at all, not which of them are shown, and clearing it would leave nothing
  // selected.
  const activeFilterCount = useMemo(() => (
    columnFilterCount
    + (salesStatusFilter.length > 0 ? 1 : 0)
    + (categoryFilter.includes("fm") && floorMatTypeFilter.length > 0 ? 1 : 0)
    + (urgencyFilter.length > 0 ? 1 : 0)
    + (search.trim() ? 1 : 0)
    + Object.values(skuPartFilters)
      .flatMap((group) => Object.values(group ?? {}))
      .filter((values) => values.length > 0).length
  ), [categoryFilter, columnFilterCount, floorMatTypeFilter, salesStatusFilter, search, skuPartFilters, urgencyFilter]);

  const handleCategoryFilter = useCallback((next: CategoryFilter[]) => {
    if (categoryChangeTimerRef.current) window.clearTimeout(categoryChangeTimerRef.current);

    // A different category means a different set of containers, so a colour
    // selection pinned to one of them no longer refers to anything.
    setSelectedColorColumns((current) => current.some((id) => id.startsWith("container:")) ? (BASE_COLORABLE_COLUMNS[0] ? [BASE_COLORABLE_COLUMNS[0].id] : []) : current);
    setIsCategoryLoading(true);
    const params = new URLSearchParams(searchParams.toString());
    const encoded = serializeCategoryCodes(next);
    if (encoded) params.set("product", encoded);
    else params.delete("product");
    router.replace(`?${params.toString()}`, { scroll: false });
    categoryChangeTimerRef.current = window.setTimeout(() => {
      startCategoryTransition(() => {
        setCategoryFilter(next);
      });
      categoryChangeTimerRef.current = null;
    }, CATEGORY_CHANGE_DEBOUNCE_MS);
  }, [router, searchParams]);

  useEffect(() => {
    if (!isCategoryLoading) return;
    const hideTimer = window.setTimeout(() => setIsCategoryLoading(false), CATEGORY_CHANGE_DEBOUNCE_MS + 250);
    return () => window.clearTimeout(hideTimer);
  }, [categoryFilter, isCategoryLoading]);

  useEffect(() => {
    return () => {
      if (categoryChangeTimerRef.current) window.clearTimeout(categoryChangeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!openSkuFilterKey) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && skuFiltersRef.current?.contains(target)) return;
      setOpenSkuFilterKey(null);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [openSkuFilterKey]);

  // ── Column visibility state (lifted from grid) ──────────────────────────────
  const [hiddenContainers, setHiddenContainers] = useState<Set<string>>(new Set());
  const [hiddenBases, setHiddenBases] = useState<Set<string>>(new Set());
  const [hiddenContainerColumns, setHiddenContainerColumns] = useState<Set<string>>(new Set());
  const [pinnedContainerColumns, setPinnedContainerColumns] = useState<string[]>([]);
  const [containerNameSearch, setContainerNameSearch] = useState("");
  const [openContainerStatusGroups, setOpenContainerStatusGroups] = useState<Record<string, boolean>>({
    packing_received: true,
    shipped: true,
    draft: true,
  });
  const [groupVis, setGroupVis] = useState<Record<ColumnGroupKey, boolean>>(DEFAULT_GROUP_VIS);
  const [columnVis, setColumnVis] = useState<ColumnVisibility>(() => getColumnVisibilityForPreset("all"));
  const [compactMode, setCompactMode] = useState(false);
  const [showMistake, setShowMistake] = useState(true);
  const [showZeroSales, setShowZeroSales] = useState(false);
  const [freezeUntil, setFreezeUntil] = useState(DEFAULT_FREEZE);
  const [isColumnSettingsOpen, setIsColumnSettingsOpen] = useState(false);
  const columnSettingsButtonRef = useRef<HTMLButtonElement>(null);
  const [columnSettingsDraft, setColumnSettingsDraft] = useState<ColumnSettingsDraft | null>(null);
  const [columnSettingsLoaded, setColumnSettingsLoaded] = useState(false);
  const [columnWidths, setColumnWidths] = useState<ColumnWidths>({});
  const [columnFilterMenuSize, setColumnFilterMenuSize] = useState<ColumnFilterMenuSize>(loadSavedColumnFilterMenuSize);
  const [rowHeight, setRowHeight] = useState<number>(loadSavedRowHeight);
  const [rowHeights, setRowHeights] = useState<RowHeights>(loadSavedRowHeights);
  const [headerHeight, setHeaderHeight] = useState<number>(loadSavedHeaderHeight);
  const [columnOrder, setColumnOrder] = useState<ColumnOrder>([]);
  const [displayedColumnOrder, setDisplayedColumnOrder] = useState<ColumnOrder>([]);
  const handleColumnDisplayOrderChange = useCallback((order: ColumnOrder) => {
    setDisplayedColumnOrder((current) => sameColumnOrder(current, order) ? current : order);
  }, []);
  const [containerOrderCustomized, setContainerOrderCustomized] = useState(false);
  const [containerEtaOverrides, setContainerEtaOverrides] = useState<Map<number, string>>(new Map());
  const containerEtaOverridesRef = useRef(containerEtaOverrides);
  const [openColumnVisibilityGroups, setOpenColumnVisibilityGroups] = useState<Record<ColumnVisibilityGroup, boolean>>({ ...DEFAULT_COLUMN_VISIBILITY_GROUPS_OPEN, "custom-formulas": true });
  const [columnColors, setColumnColors] = useState<ColumnColorSettings>({});
  const [cellColors, setCellColors] = useState<CellColorSettings>({});
  const [columnTextFormats, setColumnTextFormats] = useState<ColumnTextFormatSettings>({});
  const [cellTextFormats, setCellTextFormats] = useState<CellTextFormatSettings>({});
  const [conditionalFormatRules, setConditionalFormatRules] = useState<ConditionalFormatRule[]>([CAR_COVER_CBM_RULE]);
  const [formulaConfig, setFormulaConfig] = useState<FormulaConfig>(() => normalizeFormulaConfig(null));
  const pendingLiveFormulas = useRef<FormulaConfig | null>(null);
  const liveFormulaSaveQueue = useRef(Promise.resolve());
  const [liveFormulaError, setLiveFormulaError] = useState("");
  const columnVisibilityItems = useMemo<ColumnVisibilityItem[]>(() => [
    ...COLUMN_VISIBILITY_ITEMS,
    ...(gridMode === "ag-grid" ? formulaConfig.filter((column) => column.enabled).map((column): ColumnVisibilityItem => ({
      id: column.id, label: column.name, group: "custom-formulas", compact: false, kind: "formula",
    })) : []),
  ], [formulaConfig, gridMode]);
  const [formulaToolbarTarget, setFormulaToolbarTarget] = useState<HTMLDivElement | null>(null);
  const [conditionalFormatPreviewRules, setConditionalFormatPreviewRules] = useState<ConditionalFormatRule[] | null>(null);
  const [isConditionalFormattingOpen, setIsConditionalFormattingOpen] = useState(false);
  const formatHistoryRecorderRef = useRef<PlanningFormatHistoryRecorder | null>(null);
  const viewHistoryRecorderRef = useRef<PlanningViewHistoryRecorder | null>(null);
  // Read through refs: both are defined further down, and commitView must not
  // be rebuilt every time the view state it snapshots changes.
  const buildPreferenceBlobRef = useRef<(() => Record<string, unknown>) | null>(null);
  const activeScenarioIdRef = useRef<string | null>(null);
  /** View state that is undoable but lives outside the saved blob. */
  const viewStateExtrasRef = useRef<() => PlanningViewStatePatch>(() => ({}));
  const handleCategoryFilterRef = useRef<((next: CategoryFilter[]) => void) | null>(null);
  const [isColorSettingsOpen, setIsColorSettingsOpen] = useState(true);
  const [selectedAgCell, setSelectedAgCell] = useState<{ rowId: string; columnId: string; label: string } | null>(null);
  const [selectedAgCells, setSelectedAgCells] = useState<{ rowId: string; columnId: string; label: string }[]>([]);
  const [seasonalFactors, setSeasonalFactors] = useState<SeasonalFactors>(DEFAULT_SEASONAL_FACTORS);
  const [gradient, setGradient] = useState<GradientTier[]>(DEFAULT_GRADIENT);
  const [gradientSC, setGradientSC] = useState<GradientTier[]>(DEFAULT_GRADIENT_SC);
  const [skuCellNotes, setSkuCellNotes] = useState<Record<string, string>>({});
  const [skuWorkNotes, setSkuWorkNotes] = useState<Record<string, string>>({});
  const [skuWorkNotes2, setSkuWorkNotes2] = useState<Record<string, string>>({});
  const [skuWorkNotes3, setSkuWorkNotes3] = useState<Record<string, string>>({});
  const skuWorkNotesRef = useRef<Array<Record<string, string>>>([{}, {}, {}]);
  const confirmedSkuWorkNotesRef = useRef<Array<Record<string, string>>>([{}, {}, {}]);
  const skuWorkNoteSaveQueuesRef = useRef<Map<string, Promise<void>>>(new Map());
  const skuWorkNoteRenderScheduledRef = useRef([false, false, false]);
  // Doubles as the "the active tab's view is hydrated" gate: it goes false at
  // the start of a tab switch so the save effect cannot write the outgoing
  // tab's settings onto the incoming one before its own view has loaded.
  const [dbPrefsLoaded, setDbPrefsLoaded] = useState(false);

  // Sheet tabs. `null` is the Live tab — the real container plan, which has no
  // row of its own in fc_planning_scenarios.
  const [scenarios, setScenarios] = useState<ScenarioSummary[]>([]);
  const [activeScenarioId, setActiveScenarioId] = useState<string | null>(null);
  const [scenarioBusy, setScenarioBusy] = useState(false);
  const [scenarioOverlay, setScenarioOverlay] = useState<ScenarioOverlay | null>(null);
  /** ETAs edited on the open scenario tab since it loaded. Kept apart from
   *  `scenarioOverlay` on purpose: replacing the overlay re-projects every row
   *  for the grid, and an ETA edit only needs to move the columns. */
  const [scenarioEtaEdits, setScenarioEtaEdits] = useState<Map<number, string>>(new Map());
  // Only the latest tab switch may hydrate the dashboard. A slower response
  // for a tab that was already left must not overwrite the current tab.
  const tabHydrationRequestRef = useRef(0);
  const [applyDialog, setApplyDialog] = useState<{ scenario: ScenarioSummary; diff: ScenarioApplyDiff } | null>(null);
  const activeScenario = useMemo(
    () => scenarios.find((scenario) => scenario.id === activeScenarioId) ?? null,
    [scenarios, activeScenarioId],
  );
  // The same object until the tab or its lock changes, so the grid is not
  // handed a new prop on every render of this page.
  const gridScenarioId = activeScenario?.id ?? null;
  const gridScenarioCanEdit = activeScenario?.can_edit ?? false;
  const gridScenario = useMemo(
    () => (gridScenarioId === null ? null : { id: gridScenarioId, canEdit: gridScenarioCanEdit }),
    [gridScenarioId, gridScenarioCanEdit],
  );
  /** A locked tab is read-only for everyone but its holder. Nothing on it can
   *  be edited, SKU master fields included: "this tab is locked" is a rule
   *  people can act on, where "some of these cells are shared across tabs and
   *  some are not" is one they would have to rediscover per cell. Editing the
   *  master data is still a tab away, on Live. */
  const canEditActiveTab = canEditDemandPlanning && (activeScenario === null || activeScenario.can_edit);
  const canEditActiveTabSkuNotes = canEditSkuNotes && (activeScenario === null || activeScenario.can_edit);

  /**
   * What the grid is given: the real plan on Live, the tab's own overlay on a
   * scenario. Projecting here rather than inside the grid means every reader of
   * `row.containers` — renderers, column totals, the container chain — sees one
   * consistent set of quantities, instead of each one needing to know which tab
   * is open and fall back to Live when the overlay has no row for a cell. That
   * fallback is what let a Container Planning Excel import into Live surface on
   * every other tab.
   */
  const gridData = useMemo(
    () => (activeScenarioId === null ? data : projectRowsForScenario(data, scenarioOverlay)),
    [activeScenarioId, data, scenarioOverlay],
  );

  const columnWidthsRef = useRef<ColumnWidths>({});
  const prefSaveTimerRef = useRef<number | null>(null);
  const conditionalFormatLocalSaveTimerRef = useRef<number | null>(null);
  const skuFiltersRef = useRef<HTMLDivElement>(null);

  /**
   * The ETAs the open tab's columns are ordered by. A scenario tab has its own:
   * the dates frozen when it was copied, plus its edits. Ordering a tab by
   * Live's dates is what let its columns move when a container's ETA changed on
   * Live. A container the tab has no date for (added to Live after the copy)
   * still reads Live's.
   */
  const containersWithEtaOverrides = useMemo(() => {
    const tabEtas = new Map(containerEtaOverrides);
    if (activeScenarioId !== null) {
      for (const override of scenarioOverlay?.containers ?? []) {
        if (override.eta_date) tabEtas.set(Number(override.container_id), override.eta_date);
      }
      for (const [containerId, eta] of scenarioEtaEdits) tabEtas.set(containerId, eta);
    }
    return data.containers.map((container) => (
      container.container_id !== undefined && tabEtas.has(container.container_id)
        ? { ...container, eta: tabEtas.get(container.container_id)! }
        : container
    ));
  }, [activeScenarioId, containerEtaOverrides, data.containers, scenarioEtaEdits, scenarioOverlay]);
  // Resolve missing positions for display and freezing without rewriting the saved layout.
  const layoutOrder = useMemo(() => completeBaseColumnOrder(columnOrder), [columnOrder]);
  const effectiveColumnOrder = useMemo(() => (
    containerOrderCustomized || layoutOrder.length === 0
      ? layoutOrder
      : resetContainerGroupsToEtaOrder(layoutOrder, containersWithEtaOverrides)
  ), [layoutOrder, containerOrderCustomized, containersWithEtaOverrides]);
  const categoryChangeTimerRef = useRef<number | null>(null);
  const agGridExportRef = useRef<(() => Promise<void>) | null>(null);
  const agGridEditActionsRef = useRef<EditMenuActions | null>(null);
  const columnOrderChangedRef = useRef(false);
  const containerOrderCustomizedChangedRef = useRef(false);
  const editMenuButtonRef = useRef<HTMLButtonElement>(null);
  const [isEditMenuOpen, setIsEditMenuOpen] = useState(false);
  const [editMenuAvailability, setEditMenuAvailability] = useState<EditMenuAvailability>({
    canUndo: false, canRedo: false, canCut: false, canCopy: false, canPaste: false, canDelete: false,
  });

  // Debounced save of all preferences to DB (1.5s delay to batch rapid changes).
  // The mount-time GET below overwrites localStorage with whatever the DB has,
  // unconditionally — so a change made and then immediately refreshed away
  // (well inside the 1.5s window) would otherwise never reach the DB, and the
  // next load's GET would stomp the correct local value right back to the old
  // one. `latestPrefsRef` plus the pagehide/beforeunload flush below exist
  // specifically to close that window.
  // The destination travels with the payload. A tab switch inside the debounce
  // window would otherwise flush the outgoing tab's settings into the incoming
  // tab, which is how one tab quietly overwrites another's layout.
  const latestPrefsRef = useRef<{ prefs: Record<string, unknown>; scenarioId: string | null } | null>(null);
  const putPrefs = useCallback((prefs: Record<string, unknown>, scenarioId: string | null, keepalive: boolean) => {
    const checkSaved = async (response: Response) => {
      if (!response.ok) throw new Error("Settings save failed");
    };
    const reportSaveFailure = () => toast.error(pick(
      "탭 설정을 저장하지 못했습니다. 페이지를 닫지 말고 수식을 다시 적용하세요.",
      "Could not save tab settings. Keep this page open and apply the formula again to retry.",
    ));
    if (scenarioId === null) {
      const livePreferences = { ...prefs };
      // Live formulas are shared globally through their own permission-guarded
      // endpoint; never leave a per-user copy that can mask the shared value.
      delete livePreferences[FORMULAS_STORAGE_KEY];
      fetch(apiPath("/api/user/preferences"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preferences: livePreferences }),
        keepalive,
      }).then(checkSaved).catch(reportSaveFailure);
      return;
    }
    // A scenario tab's view belongs to the tab, not to the viewer, so it is
    // saved on the scenario row instead of in this user's preferences.
    fetch(apiPath(`/api/planning/scenarios/${scenarioId}`), {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        "X-Planning-Permission-Context": "demand-planning",
      },
      body: JSON.stringify({ view_state: prefs }),
      keepalive,
    }).then(checkSaved).catch(reportSaveFailure);
  }, [pick]);
  const savePrefsToDb = useCallback((prefs: Record<string, unknown>, scenarioId: string | null) => {
    latestPrefsRef.current = { prefs, scenarioId };
    if (prefSaveTimerRef.current !== null) window.clearTimeout(prefSaveTimerRef.current);
    prefSaveTimerRef.current = window.setTimeout(() => {
      prefSaveTimerRef.current = null;
      latestPrefsRef.current = null;
      putPrefs(prefs, scenarioId, false);
    }, 1500);
  }, [putPrefs]);

  const flushPrefs = useCallback((keepalive: boolean) => {
    if (prefSaveTimerRef.current === null || latestPrefsRef.current === null) return;
    window.clearTimeout(prefSaveTimerRef.current);
    prefSaveTimerRef.current = null;
    const pending = latestPrefsRef.current;
    latestPrefsRef.current = null;
    // `keepalive` lets this fetch survive the page actually unloading —
    // a plain fetch gets aborted along with everything else at that point.
    putPrefs(pending.prefs, pending.scenarioId, keepalive);
  }, [putPrefs]);

  useEffect(() => {
    const flush = () => flushPrefs(true);
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", flush);
    };
  }, [flushPrefs]);

  useEffect(() => {
    const saved = loadSavedColumnWidths();
    columnWidthsRef.current = saved;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Stored browser preference is available only after hydration.
    setColumnWidths(saved);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Stored browser preference is available only after hydration.
    setColumnOrder(loadSavedColumnOrder());
    setContainerOrderCustomized(
      window.localStorage.getItem(CONTAINER_ORDER_CUSTOMIZED_STORAGE_KEY) === "true",
    );
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Stored browser preference is available only after hydration.
    setColumnColors(loadSavedColumnColors());
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Stored browser preference is available only after hydration.
    setCellColors(loadSavedCellColors());
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Stored browser preference is available only after hydration.
    setColumnTextFormats(loadSavedColumnTextFormats());
    setCellTextFormats(loadSavedCellTextFormats());
    setConditionalFormatRules(loadSavedConditionalFormatRules());
  }, []);

  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(COLUMN_HEADER_NAMES_STORAGE_KEY) ?? "{}") as unknown;
      if (saved && typeof saved === "object" && !Array.isArray(saved)) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- Stored browser preference is available only after hydration.
        setColumnHeaderNames(Object.fromEntries(
          Object.entries(saved).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
        ));
      }
    } catch {
      window.localStorage.removeItem(COLUMN_HEADER_NAMES_STORAGE_KEY);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Stored browser preference is available only after hydration.
    setSeasonalFactors(loadSavedSeasonalFactors());
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Stored browser preference is available only after hydration.
    setSalesWindowWeights(loadSavedSalesWindowWeights());
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Stored browser preference is available only after hydration.
    setOosLostDemandWeights(loadSavedOosLostDemandWeights());
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Stored browser preference is available only after hydration.
    setGradient(loadSavedGradient());
    setGradientSC(loadSavedGradientSC());
  }, []);

  useEffect(() => {
    fetch(apiPath("/api/planning/sku-notes"), { cache: "no-store" })
      .then((response) => response.json() as Promise<{ success: boolean; data?: Record<string, string> }>)
      .then((json) => {
        if (json.success && json.data) setSkuCellNotes(json.data);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const loadSlot = (slot: 1 | 2 | 3, setter: (notes: Record<string, string>) => void) => {
      fetch(apiPath(`/api/planning/sku-work-notes?slot=${slot}`), { cache: "no-store" })
        .then((response) => response.json() as Promise<{ success: boolean; data?: Record<string, string> }>)
        .then((json) => {
          if (json.success && json.data) {
            const notes = { ...json.data };
            skuWorkNotesRef.current[slot - 1] = notes;
            confirmedSkuWorkNotesRef.current[slot - 1] = { ...notes };
            setter(notes);
          }
        })
        .catch(() => {});
    };
    loadSlot(1, setSkuWorkNotes);
    loadSlot(2, setSkuWorkNotes2);
    loadSlot(3, setSkuWorkNotes3);
  }, []);

  useEffect(() => {
    const saved = loadSavedColumnSettings();
    queueMicrotask(() => {
      if (saved.columnVis) {
        setColumnVis(saved.columnVis);
        setGroupVis(getGroupVisibilityFromColumns(saved.columnVis));
      } else if (saved.groupVis) {
        setGroupVis(saved.groupVis);
      }
      if (saved.compactMode !== undefined) setCompactMode(saved.compactMode);
      if (saved.showMistake !== undefined) setShowMistake(saved.showMistake);
      if (saved.showZeroSales !== undefined) setShowZeroSales(saved.showZeroSales);
      if (saved.freezeUntil) setFreezeUntil(saved.freezeUntil);
      setColumnSettingsLoaded(true);
    });
  }, []);

  /**
   * Applies a saved settings blob to the grid. Used both for the Live tab on
   * mount and for every tab switch, so a tab always hydrates the same way.
   *
   * `mirrorLocal` is on only for the Live tab: localStorage is Live's offline
   * cache, and letting a scenario tab write into it would mean a failed
   * preferences fetch leaves Live wearing some scenario's layout.
   *
   * `patchOnly` is how undo reuses this. A tab's blob is the whole view, so a
   * missing key there means "this tab has no saved value, use the default" and
   * the branches below reset. An undo step carries only the keys it changed,
   * where a missing key means "leave that alone" — so in patch mode every
   * reset branch is skipped and the rest still goes through the same
   * normalizers the saved blob is validated by.
   */
  const applyPreferenceBlob = useCallback((
    d: Record<string, unknown>,
    mirrorLocal: boolean,
    patchOnly = false,
  ) => {
    // Missing formulas reset to empty on a tab switch; undo patches only touch named keys.
    if ((!mirrorLocal || patchOnly) && (!patchOnly || Object.hasOwn(d, FORMULAS_STORAGE_KEY))) {
      setFormulaConfig(normalizeFormulaConfig(d[FORMULAS_STORAGE_KEY]));
    }
    const mirrorSet = (key: string, value: string) => {
      if (mirrorLocal) window.localStorage.setItem(key, value);
    };
    const mirrorRemove = (key: string) => {
      if (mirrorLocal) window.localStorage.removeItem(key);
    };

    // Column settings
    const cs = d[COLUMN_SETTINGS_STORAGE_KEY];
    if (cs && typeof cs === "object" && !Array.isArray(cs)) {
      mirrorSet(COLUMN_SETTINGS_STORAGE_KEY, JSON.stringify(cs));
      const saved = cs as Record<string, unknown>;
      const colVis = normalizeColumnVisibility(saved.columnVis);
      if (colVis) { setColumnVis(colVis); setGroupVis(getGroupVisibilityFromColumns(colVis)); }
      if (typeof saved.compactMode === "boolean") setCompactMode(saved.compactMode);
      if (typeof saved.showMistake === "boolean") setShowMistake(saved.showMistake);
      if (typeof saved.showZeroSales === "boolean") setShowZeroSales(saved.showZeroSales);
      if (typeof saved.freezeUntil === "string") setFreezeUntil(saved.freezeUntil);
    }

    // Column widths
    const cw = d[COLUMN_WIDTHS_STORAGE_KEY];
    if (cw && typeof cw === "object" && !Array.isArray(cw)) {
      mirrorSet(COLUMN_WIDTHS_STORAGE_KEY, JSON.stringify(cw));
      const widths = cw as ColumnWidths;
      columnWidthsRef.current = widths;
      setColumnWidths(widths);
    }

    const filterMenuSize = d[COLUMN_FILTER_MENU_SIZE_STORAGE_KEY];
    if (filterMenuSize && typeof filterMenuSize === "object" && !Array.isArray(filterMenuSize)) {
      const normalizedSize = normalizeColumnFilterMenuSize(filterMenuSize);
      mirrorSet(COLUMN_FILTER_MENU_SIZE_STORAGE_KEY, JSON.stringify(normalizedSize));
      setColumnFilterMenuSize(normalizedSize);
    }

    const savedRowHeight = d[ROW_HEIGHT_STORAGE_KEY];
    if (typeof savedRowHeight === "number") {
      const normalizedHeight = normalizeRowHeight(savedRowHeight);
      mirrorSet(ROW_HEIGHT_STORAGE_KEY, JSON.stringify(normalizedHeight));
      setRowHeight(normalizedHeight);
    }

    const savedHeaderHeight = d[HEADER_HEIGHT_STORAGE_KEY];
    if (typeof savedHeaderHeight === "number") {
      const normalizedHeaderHeight = normalizeHeaderHeight(savedHeaderHeight);
      mirrorSet(HEADER_HEIGHT_STORAGE_KEY, JSON.stringify(normalizedHeaderHeight));
      setHeaderHeight(normalizedHeaderHeight);
    }

    const savedDashboardFilters = d[DASHBOARD_FILTERS_STORAGE_KEY];
    if (savedDashboardFilters && typeof savedDashboardFilters === "object" && !Array.isArray(savedDashboardFilters)) {
      const filters = normalizeDashboardFilters(savedDashboardFilters);
      mirrorSet(DASHBOARD_FILTERS_STORAGE_KEY, JSON.stringify(serializeDashboardFilters(filters)));
      setColumnFilters(filters.columnFilters);
      setSalesStatusFilter(filters.salesStatusFilter);
      setFloorMatTypeFilter(filters.floorMatTypeFilter);
      setSkuPartFilters(filters.skuPartFilters);
      setGridSort(filters.sort);
      // The URL wins for urgency on the initial load: a link shared with
      // ?status= is asking to be opened on that status, whatever the reader
      // last looked at. Only on the load, though — this function is also how
      // every later view change lands (commitView → applyViewStatePatch), and
      // the guard used to apply to those too, so a page opened from a
      // Command Center card (?status=warn) silently dropped Clear filters
      // and every Status dropdown change for as long as the URL kept it.
      // Read from the address bar rather than the hook's value so the load
      // path does not re-run on later URL edits.
      if (patchOnly || !new URLSearchParams(window.location.search).get("status")) setUrgencyFilter(filters.urgencyFilter);
    }

    const savedRowHeights = d[ROW_HEIGHTS_STORAGE_KEY];
    if (savedRowHeights && typeof savedRowHeights === "object" && !Array.isArray(savedRowHeights)) {
      const normalizedHeights = normalizeRowHeights(savedRowHeights);
      mirrorSet(ROW_HEIGHTS_STORAGE_KEY, JSON.stringify(normalizedHeights));
      setRowHeights(normalizedHeights);
    }

    const savedOrder = d[COLUMN_ORDER_STORAGE_KEY];
    const mayApplyOrder = patchOnly ? COLUMN_ORDER_STORAGE_KEY in d : !columnOrderChangedRef.current;
    if (mayApplyOrder && Array.isArray(savedOrder)) {
      const normalizedOrder = ensureAdditionalNotesInColumnOrder(Array.from(new Set(
        savedOrder.filter((value): value is string => typeof value === "string" && value.length > 0 && value.length <= 300),
      )).slice(0, 5000));
      mirrorSet(COLUMN_ORDER_STORAGE_KEY, JSON.stringify(normalizedOrder));
      setColumnOrder(normalizedOrder);
    } else if (!columnOrderChangedRef.current && !patchOnly) {
      mirrorRemove(COLUMN_ORDER_STORAGE_KEY);
      setColumnOrder([]);
    }

    // The "changed" refs guard the mount race, where a saved blob must not
    // stomp an edit the reader made while it was in flight. An undo is the
    // reader, so it is never the thing being guarded against.
    if (patchOnly
      ? CONTAINER_ORDER_CUSTOMIZED_STORAGE_KEY in d
      : !containerOrderCustomizedChangedRef.current) {
      const customized = d[CONTAINER_ORDER_CUSTOMIZED_STORAGE_KEY] === true;
      mirrorSet(CONTAINER_ORDER_CUSTOMIZED_STORAGE_KEY, String(customized));
      setContainerOrderCustomized(customized);
    }

    // Column colors
    const cc = d[COLUMN_COLORS_STORAGE_KEY];
    if (cc && typeof cc === "object" && !Array.isArray(cc)) {
      mirrorSet(COLUMN_COLORS_STORAGE_KEY, JSON.stringify(cc));
      setColumnColors(cc as ColumnColorSettings);
    }

    const columnFormats = d[COLUMN_TEXT_FORMATS_STORAGE_KEY];
    if (columnFormats && typeof columnFormats === "object" && !Array.isArray(columnFormats)) {
      mirrorSet(COLUMN_TEXT_FORMATS_STORAGE_KEY, JSON.stringify(columnFormats));
      setColumnTextFormats(columnFormats as ColumnTextFormatSettings);
    } else if (!patchOnly) {
      mirrorRemove(COLUMN_TEXT_FORMATS_STORAGE_KEY);
      setColumnTextFormats({});
    }

    const cellFormats = d[CELL_TEXT_FORMATS_STORAGE_KEY];
    if (cellFormats && typeof cellFormats === "object" && !Array.isArray(cellFormats)) {
      mirrorSet(CELL_TEXT_FORMATS_STORAGE_KEY, JSON.stringify(cellFormats));
      setCellTextFormats(cellFormats as CellTextFormatSettings);
    } else if (!patchOnly) {
      mirrorRemove(CELL_TEXT_FORMATS_STORAGE_KEY);
      setCellTextFormats({});
    }

    if (!patchOnly || CONDITIONAL_FORMAT_RULES_STORAGE_KEY in d) {
      const conditionalRules = restoreConditionalFormatRules(d[CONDITIONAL_FORMAT_RULES_STORAGE_KEY]);
      if (conditionalRules.length > 0) {
        mirrorSet(CONDITIONAL_FORMAT_RULES_STORAGE_KEY, JSON.stringify(conditionalRules));
      } else {
        mirrorRemove(CONDITIONAL_FORMAT_RULES_STORAGE_KEY);
      }
      setConditionalFormatRules(conditionalRules);
    }

    // Per-user custom column header names
    const headerNames = d[COLUMN_HEADER_NAMES_STORAGE_KEY];
    if (headerNames && typeof headerNames === "object" && !Array.isArray(headerNames)) {
      const normalized = Object.fromEntries(
        Object.entries(headerNames).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      );
      mirrorSet(COLUMN_HEADER_NAMES_STORAGE_KEY, JSON.stringify(normalized));
      setColumnHeaderNames(normalized);
    } else if (!patchOnly) {
      // localStorage is shared by accounts using the same browser. A successful
      // server response with no saved names must therefore restore defaults,
      // rather than briefly loaded names from a different signed-in user.
      mirrorRemove(COLUMN_HEADER_NAMES_STORAGE_KEY);
      setColumnHeaderNames({});
    }

    // Cell colors
    const cellC = d[CELL_COLORS_STORAGE_KEY];
    if (cellC && typeof cellC === "object" && !Array.isArray(cellC)) {
      mirrorSet(CELL_COLORS_STORAGE_KEY, JSON.stringify(cellC));
      setCellColors(cellC as CellColorSettings);
    }

    // Container visibility
    if (!patchOnly || PINNED_CONTAINER_COLUMNS_KEY in d) {
      const pins = d[PINNED_CONTAINER_COLUMNS_KEY];
      setPinnedContainerColumns(Array.isArray(pins) ? pins.filter((id): id is string => typeof id === "string") : []);
    }
    const containerVisibility = d[CONTAINER_VISIBILITY_STORAGE_KEY];
    if (containerVisibility && typeof containerVisibility === "object" && !Array.isArray(containerVisibility)) {
      const saved = containerVisibility as Record<string, unknown>;
      if (Array.isArray(saved.hiddenContainers)) {
        setHiddenContainers(new Set(saved.hiddenContainers.filter((name): name is string => typeof name === "string")));
      }
      if (Array.isArray(saved.hiddenBases)) {
        setHiddenBases(new Set(saved.hiddenBases.filter((name): name is string => typeof name === "string")));
      }
      if (Array.isArray(saved.hiddenContainerColumns)) {
        setHiddenContainerColumns(new Set(saved.hiddenContainerColumns.filter((id): id is string => typeof id === "string")));
      } else {
        setHiddenContainerColumns(new Set());
      }
    } else if (!patchOnly) {
      setHiddenContainerColumns(new Set());
    }

    // Seasonal factors
    const sf = d[SEASONAL_FACTORS_STORAGE_KEY];
    if (sf && typeof sf === "object" && !Array.isArray(sf)) {
      mirrorSet(SEASONAL_FACTORS_STORAGE_KEY, JSON.stringify(sf));
      setSeasonalFactors(sf as SeasonalFactors);
    }

    // Sales window weights
    const sw = d[SALES_WINDOW_WEIGHTS_STORAGE_KEY];
    if (sw && typeof sw === "object" && !Array.isArray(sw)) {
      const normalized = normalizeSalesWindowWeights(sw);
      mirrorSet(SALES_WINDOW_WEIGHTS_STORAGE_KEY, JSON.stringify(normalized));
      setSalesWindowWeights(normalized);
    }

    // OOS lost-demand marketplace weights
    const ldw = d[OOS_LOST_DEMAND_WEIGHTS_STORAGE_KEY];
    if (ldw && typeof ldw === "object" && !Array.isArray(ldw)) {
      const normalized = normalizeOosLostDemandWeights(ldw);
      mirrorSet(OOS_LOST_DEMAND_WEIGHTS_STORAGE_KEY, JSON.stringify(normalized));
      setOosLostDemandWeights(normalized);
    }

    // Gradient tiers
    const gd = d[GRADIENT_STORAGE_KEY];
    if (Array.isArray(gd) && gd.length > 0) {
      mirrorSet(GRADIENT_STORAGE_KEY, JSON.stringify(gd));
      setGradient(gd as GradientTier[]);
    }

    const gdSC = d[GRADIENT_SC_STORAGE_KEY];
    if (Array.isArray(gdSC) && gdSC.length > 0) {
      mirrorSet(GRADIENT_SC_STORAGE_KEY, JSON.stringify(gdSC));
      setGradientSC(gdSC as GradientTier[]);
    }
  }, []);

  const handleViewHistoryRecorderReady = useCallback((recorder: PlanningViewHistoryRecorder | null) => {
    viewHistoryRecorderRef.current = recorder;
  }, []);

  /**
   * Undo/redo for the view state this component owns. The patch goes back
   * through the same applier a saved tab does, in patch mode so the keys it
   * does not mention are left alone.
   *
   * It deliberately does not record: an undo that pushed its own entry would
   * bury the redo it is supposed to enable.
   */
  const applyViewStatePatch = useCallback((patch: PlanningViewStatePatch) => {
    if (CATEGORY_FILTER_HISTORY_KEY in patch) {
      // Back through the same handler a click goes through, so the URL and the
      // refetch stay in step with the selection.
      handleCategoryFilterRef.current?.(
        parseCategoryCodesParam(String(patch[CATEGORY_FILTER_HISTORY_KEY] ?? "")),
      );
    }
    applyPreferenceBlob(patch, activeScenarioIdRef.current === null, true);
  }, [applyPreferenceBlob]);

  /**
   * Records a view change and applies it in one step. `before` is read off the
   * live state for exactly the keys the patch carries — a whole-blob snapshot
   * per step would put every cell colour on the stack a hundred times.
   */
  const commitView = useCallback((patch: PlanningViewStatePatch) => {
    const blob = buildPreferenceBlobRef.current
      ? { ...buildPreferenceBlobRef.current(), ...viewStateExtrasRef.current() }
      : null;
    if (blob) {
      viewHistoryRecorderRef.current?.(viewStateSubset(blob, Object.keys(patch)), patch);
    }
    applyViewStatePatch(patch);
  }, [applyViewStatePatch]);

  const handleFormulaConfigChange = useCallback((next: FormulaConfig) => {
    if (!canEditActiveTab || !dbPrefsLoaded || scenarioBusy) return;
    if (activeScenarioId !== null) {
      commitView({ [FORMULAS_STORAGE_KEY]: next });
      return;
    }

    pendingLiveFormulas.current = next;
    setFormulaConfig(next);
    setLiveFormulaError("");
    // Each PUT replaces both columns. Finish the previous write before sending
    // the newest snapshot, so a slow older save cannot overwrite later edits.
    liveFormulaSaveQueue.current = liveFormulaSaveQueue.current.then(async () => {
      if (pendingLiveFormulas.current !== next) return;
      try {
        await saveLiveFormulas(next, pick);
        if (pendingLiveFormulas.current === next) pendingLiveFormulas.current = null;
      } catch (error) {
        if (pendingLiveFormulas.current === next) {
          setLiveFormulaError(error instanceof Error ? error.message : pick("저장 요청에 실패했습니다.", "The save request failed."));
        }
      }
    });
  }, [activeScenarioId, canEditActiveTab, commitView, dbPrefsLoaded, pick, scenarioBusy]);

  // Load the Live tab's preferences from the DB on mount — overrides
  // localStorage if the DB has newer values.
  useEffect(() => {
    let cancelled = false;
    const requestId = tabHydrationRequestRef.current;
    Promise.all([
      fetch(apiPath("/api/user/preferences")).then((r) => r.json() as Promise<{ success: boolean; data?: Record<string, unknown> }>),
      fetch(apiPath("/api/planning/custom-formulas"), { cache: "no-store" }).then((r) => r.json() as Promise<{ success: boolean; data?: unknown }>),
    ]).then(([json, sharedFormulas]) => {
        if (cancelled || tabHydrationRequestRef.current !== requestId) return;
        if (!json.success || !json.data || !sharedFormulas.success) throw new Error("Preferences unavailable");
        applyPreferenceBlob(json.data, true);
        setFormulaConfig(normalizeFormulaConfig(sharedFormulas.data));
        setDbPrefsLoaded(true);
      })
      .catch(() => {
        if (!cancelled && tabHydrationRequestRef.current === requestId) toast.error("Could not load tab settings. Reload before editing formulas.");
      });
    return () => { cancelled = true; };
  }, [applyPreferenceBlob]);

  // localStorage mirrors the Live tab only — see applyPreferenceBlob.
  useEffect(() => {
    if (!columnSettingsLoaded || activeScenarioId !== null) return;
    window.localStorage.setItem(
      COLUMN_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        groupVis,
        columnVis,
        compactMode,
        showMistake,
        showZeroSales,
        freezeUntil,
      }),
    );
  }, [activeScenarioId, columnSettingsLoaded, groupVis, columnVis, compactMode, showMistake, showZeroSales, freezeUntil]);

  useEffect(() => {
    if (!dbPrefsLoaded || activeScenarioId !== null) return;
    window.localStorage.setItem(DASHBOARD_FILTERS_STORAGE_KEY, JSON.stringify(serializeDashboardFilters({
      columnFilters, salesStatusFilter, floorMatTypeFilter, urgencyFilter, skuPartFilters, sort: gridSort,
    })));
  }, [activeScenarioId, columnFilters, dbPrefsLoaded, floorMatTypeFilter, gridSort, salesStatusFilter, skuPartFilters, urgencyFilter]);

  /** Everything that makes up "how this tab looks", in one blob. The save
   *  effect writes it, and creating a tab seeds the new tab with it so a copy
   *  opens on the layout you were just looking at. */
  const buildPreferenceBlob = useCallback((): Record<string, unknown> => {
    return {
      [FORMULAS_STORAGE_KEY]: formulaConfig,
      [COLUMN_SETTINGS_STORAGE_KEY]: { groupVis, columnVis, compactMode, showMistake, showZeroSales, freezeUntil },
      [COLUMN_WIDTHS_STORAGE_KEY]: columnWidths,
      [COLUMN_FILTER_MENU_SIZE_STORAGE_KEY]: columnFilterMenuSize,
      [ROW_HEIGHT_STORAGE_KEY]: rowHeight,
      [ROW_HEIGHTS_STORAGE_KEY]: rowHeights,
      [HEADER_HEIGHT_STORAGE_KEY]: headerHeight,
      [DASHBOARD_FILTERS_STORAGE_KEY]: serializeDashboardFilters({
        columnFilters, salesStatusFilter, floorMatTypeFilter, urgencyFilter, skuPartFilters, sort: gridSort,
      }),
      [COLUMN_ORDER_STORAGE_KEY]: columnOrder,
      [PINNED_CONTAINER_COLUMNS_KEY]: pinnedContainerColumns,
      [CONTAINER_ORDER_CUSTOMIZED_STORAGE_KEY]: containerOrderCustomized,
      [COLUMN_COLORS_STORAGE_KEY]: columnColors,
      [COLUMN_HEADER_NAMES_STORAGE_KEY]: columnHeaderNames,
      [CELL_COLORS_STORAGE_KEY]: cellColors,
      [COLUMN_TEXT_FORMATS_STORAGE_KEY]: columnTextFormats,
      [CELL_TEXT_FORMATS_STORAGE_KEY]: cellTextFormats,
      [CONDITIONAL_FORMAT_RULES_STORAGE_KEY]: conditionalFormatRules,
      [CONTAINER_VISIBILITY_STORAGE_KEY]: {
        hiddenContainers: Array.from(hiddenContainers).sort(),
        hiddenBases: Array.from(hiddenBases).sort(),
        hiddenContainerColumns: Array.from(hiddenContainerColumns).sort(),
      },
      [SEASONAL_FACTORS_STORAGE_KEY]: seasonalFactors,
      [SALES_WINDOW_WEIGHTS_STORAGE_KEY]: salesWindowWeights,
      [OOS_LOST_DEMAND_WEIGHTS_STORAGE_KEY]: oosLostDemandWeights,
      [GRADIENT_STORAGE_KEY]: gradient,
      [GRADIENT_SC_STORAGE_KEY]: gradientSC,
    };
  }, [formulaConfig, groupVis, columnVis, compactMode, showMistake, showZeroSales, freezeUntil, columnWidths, columnFilterMenuSize, rowHeight, rowHeights, headerHeight, columnFilters, salesStatusFilter, floorMatTypeFilter, urgencyFilter, skuPartFilters, gridSort, columnOrder, containerOrderCustomized, columnColors, columnHeaderNames, cellColors, columnTextFormats, cellTextFormats, conditionalFormatRules, hiddenContainers, hiddenBases, hiddenContainerColumns, pinnedContainerColumns, seasonalFactors, salesWindowWeights, oosLostDemandWeights, gradient, gradientSC]);

  // Kept on refs so commitView can read the current view without being rebuilt
  // — and therefore re-registered — every time any of it changes.
  useEffect(() => {
    buildPreferenceBlobRef.current = buildPreferenceBlob;
  }, [buildPreferenceBlob]);
  useEffect(() => {
    activeScenarioIdRef.current = activeScenarioId;
  }, [activeScenarioId]);
  useEffect(() => {
    viewStateExtrasRef.current = () => ({
      [CATEGORY_FILTER_HISTORY_KEY]: serializeCategoryCodes(categoryFilter),
    });
  }, [categoryFilter]);
  useEffect(() => {
    handleCategoryFilterRef.current = handleCategoryFilter;
  }, [handleCategoryFilter]);

  // Save all preferences whenever any setting changes (debounced, after the
  // active tab's view has loaded). The Live tab saves to this user's
  // preferences; a scenario tab saves onto the tab itself.
  useEffect(() => {
    if (!columnSettingsLoaded || !dbPrefsLoaded) return;
    // A locked tab is read-only for everyone but its holder: keep their local
    // tweaks on screen, just do not write them back to the shared tab.
    if (activeScenario && !activeScenario.can_edit) return;
    savePrefsToDb(buildPreferenceBlob(), activeScenarioId);
  }, [activeScenario, activeScenarioId, buildPreferenceBlob, columnSettingsLoaded, dbPrefsLoaded, savePrefsToDb]);

  // ─── Sheet tabs ──────────────────────────────────────────────────────

  const refreshScenarios = useCallback(async (): Promise<ScenarioSummary[]> => {
    try {
      const list = await ScenarioApi.list();
      setScenarios(list);
      return list;
    } catch {
      // Tabs are additive: if the list cannot be fetched the page still works
      // as it always did, on Live.
      return [];
    }
  }, []);

  useEffect(() => {
    ScenarioApi.list().then(setScenarios).catch(() => {
      // Tabs are additive: without the list the page still works on Live.
    });
  }, []);

  const writeTabParam = useCallback((id: string | null) => {
    const params = new URLSearchParams(searchParams.toString());
    if (id === null) params.delete("tab");
    else params.set("tab", id);
    router.replace(`?${params.toString()}`, { scroll: false });
  }, [router, searchParams]);

  /** Loads a tab's saved view (and, for a scenario, its container overlay). */
  const hydrateTab = useCallback(async (id: string | null) => {
    const requestId = ++tabHydrationRequestRef.current;
    // Anything still sitting in the debounce belongs to the tab being left.
    flushPrefs(false);
    setDbPrefsLoaded(false);
    setFormulaConfig(normalizeFormulaConfig(null));
    setScenarioBusy(true);
    // Prevent the incoming tab from rendering with the outgoing tab's data.
    setScenarioOverlay(null);
    setScenarioEtaEdits(new Map());
    // These guard the mount race, not a deliberate switch: the incoming tab's
    // own order must be allowed to win here.
    columnOrderChangedRef.current = false;
    containerOrderCustomizedChangedRef.current = false;

    let hydrated = false;
    try {
      if (id === null) {
        await liveFormulaSaveQueue.current;
        const [response, formulaResponse] = await Promise.all([
          fetch(apiPath("/api/user/preferences"), { cache: "no-store" }),
          fetch(apiPath("/api/planning/custom-formulas"), { cache: "no-store" }),
        ]);
        const json = await response.json() as { success: boolean; data?: Record<string, unknown> };
        const sharedFormulas = await formulaResponse.json() as { success: boolean; data?: unknown };
        if (requestId !== tabHydrationRequestRef.current) return;
        if (!response.ok || !json.success || !json.data || !formulaResponse.ok || !sharedFormulas.success) throw new Error("Preferences unavailable");
        applyPreferenceBlob(json.data, true);
        setFormulaConfig(pendingLiveFormulas.current ?? normalizeFormulaConfig(sharedFormulas.data));
        setScenarioOverlay(null);
      } else {
        const [detail, overlay] = await Promise.all([
          ScenarioApi.get(id),
          ScenarioApi.overlay(id),
        ]);
        if (requestId !== tabHydrationRequestRef.current) return;
        applyPreferenceBlob(detail.view_state, false);
        setScenarioOverlay(overlay);
        setScenarios((previous) => previous.map((scenario) => (
          scenario.id === id ? { ...scenario, ...detail } : scenario
        )));
      }
      hydrated = true;
    } catch {
      if (requestId !== tabHydrationRequestRef.current) return;
      toast.error(pick("탭을 불러오지 못했습니다.", "Could not load that tab."));
    } finally {
      if (requestId === tabHydrationRequestRef.current) {
        setScenarioBusy(false);
        setDbPrefsLoaded(hydrated);
      }
    }
  }, [applyPreferenceBlob, flushPrefs, pick]);

  const handleSelectTab = useCallback((id: string | null) => {
    if (id === activeScenarioId) return;
    setActiveScenarioId(id);
    writeTabParam(id);
    void hydrateTab(id);
  }, [activeScenarioId, hydrateTab, writeTabParam]);

  // A ?tab= link opens on that tab, but only once the list confirms the id is
  // one this user can actually see — the same way ?product= and ?status= work.
  const initialTabAppliedRef = useRef(false);
  useEffect(() => {
    if (initialTabAppliedRef.current || scenarios.length === 0) return;
    initialTabAppliedRef.current = true;
    const requested = new URLSearchParams(window.location.search).get("tab");
    if (requested && scenarios.some((scenario) => scenario.id === requested)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- The tab to open is only knowable once the server has said which tabs exist.
      handleSelectTab(requested);
    }
  }, [handleSelectTab, scenarios]);

  const handleCreateTab = useCallback(async () => {
    setScenarioBusy(true);
    try {
      const created = await ScenarioApi.create({
        name: pick("Live 복사본", "Copy of Live"),
        view_state: buildPreferenceBlob(),
        copy_from: "live",
      });
      await refreshScenarios();
      handleSelectTab(created.id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : pick("탭을 만들지 못했습니다.", "Could not create the tab."));
    } finally {
      setScenarioBusy(false);
    }
  }, [buildPreferenceBlob, handleSelectTab, pick, refreshScenarios]);

  const handleDuplicateTab = useCallback(async (id: string | null) => {
    if (id === null) {
      await handleCreateTab();
      return;
    }
    setScenarioBusy(true);
    try {
      const source = scenarios.find((scenario) => scenario.id === id);
      const created = await ScenarioApi.duplicate(
        id,
        pick(`${source?.name ?? "탭"} 복사본`, `Copy of ${source?.name ?? "tab"}`),
        id === activeScenarioId ? buildPreferenceBlob() : undefined,
      );
      await refreshScenarios();
      handleSelectTab(created.id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : pick("복사하지 못했습니다.", "Could not duplicate the tab."));
    } finally {
      setScenarioBusy(false);
    }
  }, [activeScenarioId, buildPreferenceBlob, handleCreateTab, handleSelectTab, pick, refreshScenarios, scenarios]);

  const handleRenameTab = useCallback(async (id: string, name: string) => {
    setScenarios((previous) => previous.map((s) => (s.id === id ? { ...s, name } : s)));
    try {
      await ScenarioApi.update(id, { name });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : pick("이름을 바꾸지 못했습니다.", "Could not rename the tab."));
      await refreshScenarios();
    }
  }, [pick, refreshScenarios]);

  const handleToggleShared = useCallback(async (scenario: ScenarioSummary) => {
    const next = scenario.visibility === "shared" ? "private" : "shared";
    try {
      await ScenarioApi.update(scenario.id, { visibility: next });
      await refreshScenarios();
      toast.success(next === "shared"
        ? pick("팀에 공유했습니다.", "Shared with the team.")
        : pick("공유를 해제했습니다.", "Sharing turned off."));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : pick("변경하지 못했습니다.", "Could not change sharing."));
    }
  }, [pick, refreshScenarios]);

  const handleToggleLock = useCallback(async (scenario: ScenarioSummary) => {
    try {
      if (scenario.locked_by) await ScenarioApi.unlock(scenario.id);
      else await ScenarioApi.lock(scenario.id);
      await refreshScenarios();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : pick("잠금을 바꾸지 못했습니다.", "Could not change the lock."));
    }
  }, [pick, refreshScenarios]);

  const handleDeleteTab = useCallback(async (scenario: ScenarioSummary) => {
    const confirmed = window.confirm(pick(
      `"${scenario.name}" 탭을 삭제합니다. 이 탭의 컨테이너 수량도 함께 사라집니다. 계속할까요?`,
      `Delete the "${scenario.name}" tab? Its container quantities go with it.`,
    ));
    if (!confirmed) return;

    try {
      await ScenarioApi.remove(scenario.id);
      if (activeScenarioId === scenario.id) handleSelectTab(null);
      await refreshScenarios();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : pick("삭제하지 못했습니다.", "Could not delete the tab."));
    }
  }, [activeScenarioId, handleSelectTab, pick, refreshScenarios]);

  const handleReorderTabs = useCallback(async (orderedIds: string[]) => {
    setScenarios((previous) => {
      const byId = new Map(previous.map((scenario) => [scenario.id, scenario]));
      return orderedIds.map((id) => byId.get(id)).filter((s): s is ScenarioSummary => Boolean(s));
    });
    try {
      await ScenarioApi.reorder(orderedIds);
    } catch {
      await refreshScenarios();
    }
  }, [refreshScenarios]);

  const handleApplyToLive = useCallback(async (scenario: ScenarioSummary) => {
    if (!canCreateDemandPlanning) return;
    setScenarioBusy(true);
    try {
      const diff = await ScenarioApi.apply(scenario.id, { confirm: false, includeDrafts: APPLY_INCLUDES_DRAFTS });
      setApplyDialog({ scenario, diff });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : pick("반영할 내용을 확인하지 못했습니다.", "Could not work out what would change."));
    } finally {
      setScenarioBusy(false);
    }
  }, [pick, canCreateDemandPlanning]);

  const confirmApplyToLive = useCallback(async (selection: ScenarioApplySelection) => {
    if (!applyDialog || !canCreateDemandPlanning) return;
    const { scenario } = applyDialog;
    setApplyDialog(null);
    setScenarioBusy(true);
    try {
      const result = await ScenarioApi.apply(scenario.id, { confirm: true, includeDrafts: APPLY_INCLUDES_DRAFTS, selection });
      toast.success(pick(
        `Live에 ${result.applied}건을 반영했습니다.`,
        `Applied ${result.applied} change${result.applied === 1 ? "" : "s"} to Live.`,
      ));
      // Re-read, not Sync. The quantities and ETAs are already in the tables
      // the dashboard reads, and the Sync after each apply took five minutes
      // to change nothing more. Workbench has them already: each write was
      // sent as it was saved.
      refetch();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : pick("반영하지 못했습니다.", "Could not apply to Live."));
    } finally {
      setScenarioBusy(false);
    }
  }, [applyDialog, pick, refetch, canCreateDemandPlanning]);

  const handleColumnWidthsChange = useCallback((next: ColumnWidths) => {
    columnWidthsRef.current = next;
    commitView({ [COLUMN_WIDTHS_STORAGE_KEY]: next });
  }, [commitView]);

  const handleColumnFilterMenuSizeChange = useCallback((next: ColumnFilterMenuSize) => {
    const normalizedSize = normalizeColumnFilterMenuSize(next);
    setColumnFilterMenuSize(normalizedSize);
    window.localStorage.setItem(COLUMN_FILTER_MENU_SIZE_STORAGE_KEY, JSON.stringify(normalizedSize));
  }, []);

  const handleHeaderHeightChange = useCallback((next: number) => {
    commitView({ [HEADER_HEIGHT_STORAGE_KEY]: normalizeHeaderHeight(next) });
  }, [commitView]);

  /** The filters and the sort travel as one stored value, so a change to any
   *  of them is recorded as that whole value — undoing a sort must not drop
   *  the filters that were saved beside it. */
  const commitDashboardFilters = useCallback((patch: Partial<DashboardFiltersState>) => {
    commitView({
      [DASHBOARD_FILTERS_STORAGE_KEY]: serializeDashboardFilters({
        columnFilters, salesStatusFilter, floorMatTypeFilter, urgencyFilter, skuPartFilters, sort: gridSort,
        ...patch,
      }),
    });
  }, [columnFilters, commitView, floorMatTypeFilter, gridSort, salesStatusFilter, skuPartFilters, urgencyFilter]);

  const handleSortChange = useCallback((next: GridSort | null) => {
    commitDashboardFilters({ sort: next });
  }, [commitDashboardFilters]);

  const handleRowHeightChange = useCallback((next: number) => {
    commitView({ [ROW_HEIGHT_STORAGE_KEY]: normalizeRowHeight(next) });
  }, [commitView]);

  // The rows a drag on a # border applied to: one row, or the whole selection
  // when the dragged row was part of it.
  const handleRowHeightsChange = useCallback((skus: string[], height: number) => {
    if (skus.length === 0) return;
    const normalizedHeight = normalizeRowHeight(height);
    const next = { ...rowHeights };
    for (const sku of skus) next[sku] = normalizedHeight;
    commitView({ [ROW_HEIGHTS_STORAGE_KEY]: next });
  }, [commitView, rowHeights]);

  // Resets both halves: the grid-wide height and every row dragged off it.
  const resetRowHeight = useCallback(() => {
    commitView({ [ROW_HEIGHT_STORAGE_KEY]: DEFAULT_ROW_HEIGHT, [ROW_HEIGHTS_STORAGE_KEY]: {} });
  }, [commitView]);

  const resetColumnWidths = useCallback(() => {
    columnWidthsRef.current = {};
    commitView({ [COLUMN_WIDTHS_STORAGE_KEY]: {} });
  }, [commitView]);

  const handleColumnOrderChange = useCallback((
    movedOrder: ColumnOrder,
    options?: { containerOrderCustomized?: boolean },
  ) => {
    columnOrderChangedRef.current = true;
    const next = mergeMovedColumnOrder(columnOrder, movedOrder);
    const orderUnchanged = sameColumnOrder(next, columnOrder);
    // A formula dropped into the container block is also a custom layout.
    // Otherwise ETA normalization treats it as a base column and moves it back.
    const firstContainerIndex = movedOrder.findIndex((id) => id.includes("::"));
    const formulaInContainerBlock = firstContainerIndex >= 0 && movedOrder.some(
      (id, index) => index > firstContainerIndex && FORMULA_IDS.some((formulaId) => formulaId === id),
    );
    const pinsContainerOrder = (options?.containerOrderCustomized === true || formulaInContainerBlock) && !containerOrderCustomized;
    if (orderUnchanged && !pinsContainerOrder) return;

    if (pinsContainerOrder) containerOrderCustomizedChangedRef.current = true;
    commitView({
      ...(orderUnchanged ? {} : { [COLUMN_ORDER_STORAGE_KEY]: next }),
      ...(pinsContainerOrder ? { [CONTAINER_ORDER_CUSTOMIZED_STORAGE_KEY]: true } : {}),
    });
  }, [columnOrder, commitView, containerOrderCustomized]);

  const applyContainerEtaOrder = useCallback((containers: ContainerMeta[]) => {
    columnOrderChangedRef.current = true;
    containerOrderCustomizedChangedRef.current = true;
    setContainerOrderCustomized(false);
    window.localStorage.setItem(CONTAINER_ORDER_CUSTOMIZED_STORAGE_KEY, "false");
    setColumnOrder((current) => {
      const next = resetContainerGroupsToEtaOrder(current, containers);
      window.localStorage.setItem(COLUMN_ORDER_STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const handleContainerEtaChange = useCallback((updated: { id: number; name: string; eta: string; scenarioId?: string | null }) => {
    // An ETA edited on a scenario tab is that tab's alone: it moves the tab's
    // columns and leaves Live's dates, and every other tab's, where they were.
    if (updated.scenarioId) {
      if (updated.scenarioId !== activeScenarioIdRef.current) return;
      setScenarioEtaEdits((current) => new Map(current).set(updated.id, updated.eta));
      return;
    }
    const nextOverrides = new Map(containerEtaOverridesRef.current).set(updated.id, updated.eta);
    containerEtaOverridesRef.current = nextOverrides;
    setContainerEtaOverrides(nextOverrides);
    applyContainerEtaOrder(data.containers.map((container) => (
      container.container_id !== undefined && nextOverrides.has(container.container_id)
        ? { ...container, eta: nextOverrides.get(container.container_id)! }
        : container
    )));
  }, [applyContainerEtaOrder, data.containers]);

  const handleResetContainerOrder = useCallback(() => {
    applyContainerEtaOrder(containersWithEtaOverrides);
    toast.success(pick("컨테이너 순서가 초기화되었습니다.", "Container order reset."));
  }, [applyContainerEtaOrder, containersWithEtaOverrides, pick]);

  const resetColumnOrder = useCallback(() => {
    columnOrderChangedRef.current = true;
    containerOrderCustomizedChangedRef.current = true;
    setContainerOrderCustomized(false);
    setColumnOrder([]);
    window.localStorage.removeItem(COLUMN_ORDER_STORAGE_KEY);
    window.localStorage.setItem(CONTAINER_ORDER_CUSTOMIZED_STORAGE_KEY, "false");
  }, []);

  const handleFormatHistoryRecorderReady = useCallback((recorder: PlanningFormatHistoryRecorder | null) => {
    formatHistoryRecorderRef.current = recorder;
  }, []);


  const applyFormatHistoryChanges = useCallback((changes: PlanningFormatHistoryChange[], direction: "undo" | "redo") => {
    const valueFor = <T,>(change: { before: T; after: T }) => direction === "undo" ? change.before : change.after;

    const cellBackgroundChanges = changes.filter((change) => change.kind === "cell-background");
    if (cellBackgroundChanges.length) {
      setCellColors((current) => {
        const next = { ...current };
        for (const change of cellBackgroundChanges) {
          const value = valueFor(change);
          if (value) next[change.key] = value;
          else delete next[change.key];
        }
        persistPlanningPreference(CELL_COLORS_STORAGE_KEY, next);
        return next;
      });
    }

    const columnBackgroundChanges = changes.filter((change) => change.kind === "column-background");
    if (columnBackgroundChanges.length) {
      setColumnColors((current) => {
        const next = { ...current };
        for (const change of columnBackgroundChanges) {
          const setting = { ...(next[change.columnId] ?? {}) };
          const value = valueFor(change);
          if (value) setting[change.target] = value;
          else delete setting[change.target];
          if (Object.keys(setting).length) next[change.columnId] = setting;
          else delete next[change.columnId];
        }
        persistPlanningPreference(COLUMN_COLORS_STORAGE_KEY, next);
        return next;
      });
    }

    const cellTextChanges = changes.filter((change) => change.kind === "cell-text-format");
    if (cellTextChanges.length) {
      setCellTextFormats((current) => {
        const next = { ...current };
        for (const change of cellTextChanges) {
          const value = valueFor(change);
          if (value) next[change.key] = { ...value };
          else delete next[change.key];
        }
        persistPlanningPreference(CELL_TEXT_FORMATS_STORAGE_KEY, next);
        return next;
      });
    }

    const columnTextChanges = changes.filter((change) => change.kind === "column-text-format");
    if (columnTextChanges.length) {
      setColumnTextFormats((current) => {
        const next = { ...current };
        for (const change of columnTextChanges) {
          const setting = { ...(next[change.columnId] ?? {}) };
          const value = valueFor(change);
          if (value) setting[change.target] = { ...value };
          else delete setting[change.target];
          if (Object.keys(setting).length) next[change.columnId] = setting;
          else delete next[change.columnId];
        }
        persistPlanningPreference(COLUMN_TEXT_FORMATS_STORAGE_KEY, next);
        return next;
      });
    }
  }, []);

  const handleColumnColorChange = useCallback((columnIds: string[], target: "cell" | "header", color: string) => {
    const columnChanges: PlanningFormatHistoryChange[] = columnIds.map((columnId) => ({
      kind: "column-background" as const,
      columnId,
      target,
      before: columnColors[columnId]?.[target] ?? null,
      after: color,
    }));
    const clearedCellChanges: PlanningFormatHistoryChange[] = target === "cell"
      ? cellColorOverridesForColumns(cellColors, columnIds).map(([key, before]) => ({
          kind: "cell-background" as const,
          key,
          before,
          after: null,
        }))
      : [];
    formatHistoryRecorderRef.current?.([...columnChanges, ...clearedCellChanges]);
    setColumnColors((current) => {
      const next = { ...current };
      for (const id of columnIds) {
        next[id] = { ...(next[id] ?? {}), [target]: color };
      }
      window.localStorage.setItem(COLUMN_COLORS_STORAGE_KEY, JSON.stringify(next));
      return next;
    });
    if (target === "cell" && clearedCellChanges.length) {
      setCellColors((current) => {
        const next = clearCellColorOverridesForColumns(current, columnIds);
        if (Object.keys(next).length) window.localStorage.setItem(CELL_COLORS_STORAGE_KEY, JSON.stringify(next));
        else window.localStorage.removeItem(CELL_COLORS_STORAGE_KEY);
        return next;
      });
    }
  }, [cellColors, columnColors]);

  const handleGridColumnSelect = useCallback((columnId: string, additive: boolean, selection?: string[]) => {
    setActiveColorTarget("headers");
    setSelectedFullColumnIds([]);
    setSelectedColorColumns((current) => {
      if (selection) return selection;
      if (current.includes(columnId)) {
        return current.filter((id) => id !== columnId);
      }
      return additive ? [...current, columnId] : [columnId];
    });
  }, []);

  const handleFullColumnSelect = useCallback((columnId: string, additive: boolean, selection?: string[]) => {
    setActiveColorTarget("columns");
    setSelectedColorColumns([]);
    setSelectedFullColumnIds((current) => {
      if (selection) return selection;
      if (current.includes(columnId)) return current.filter((id) => id !== columnId);
      return additive ? [...current, columnId] : [columnId];
    });
  }, []);

  // Selecting a cell must not re-render the grid: these two are called on
  // every click, arrow key and Enter. They used to be inline closures that set
  // fresh empty arrays, so each selection handed the grid new props and it
  // rebuilt its column definitions (a second and more per cell on Seat Cover,
  // which is what made fast Con. Qty entry stall; planning team, 2026-12-29).
  const handleAgCellSelected = useCallback((selection: { rowId: string; columnId: string; label: string }) => {
    setActiveColorTarget("cells");
    setSelectedColorColumns((current) => (current.length === 0 ? current : []));
    setSelectedFullColumnIds((current) => (current.length === 0 ? current : []));
    setSelectedAgCell({ rowId: selection.rowId, columnId: selection.columnId, label: selection.label });
  }, []);

  const handleCellSelectionChange = useCallback((keys: string[]) => {
    setActiveColorTarget("cells");
    const cells = keys.map((key) => {
      const sep = key.indexOf("::");
      const rowId = key.substring(0, sep);
      const columnId = key.substring(sep + 2);
      return { rowId, columnId, label: `${rowId} / ${columnId}` };
    });
    setSelectedAgCells(cells);
  }, []);

  const handleGridColumnRename = useCallback((columnId: string, name: string) => {
    const normalizedName = name.trim().slice(0, 80);
    const next = { ...columnHeaderNames };
    if (normalizedName) next[columnId] = normalizedName;
    else delete next[columnId];
    commitView({ [COLUMN_HEADER_NAMES_STORAGE_KEY]: next });
  }, [columnHeaderNames, commitView]);

  const resetSelectedColumnColor = useCallback(() => {
    setColumnColors((current) => {
      const next = { ...current };
      for (const id of selectedColorColumns) {
        delete next[id];
      }
      if (Object.keys(next).length) {
        window.localStorage.setItem(COLUMN_COLORS_STORAGE_KEY, JSON.stringify(next));
      } else {
        window.localStorage.removeItem(COLUMN_COLORS_STORAGE_KEY);
      }
      return next;
    });
  }, [selectedColorColumns]);

  const resetColumnColors = useCallback(() => {
    setColumnColors({});
    window.localStorage.removeItem(COLUMN_COLORS_STORAGE_KEY);
  }, []);

  const resetColumnColorTarget = useCallback((columnIds: string[], target: "cell" | "header") => {
    formatHistoryRecorderRef.current?.(columnIds.map((columnId) => ({
      kind: "column-background" as const,
      columnId,
      target,
      before: columnColors[columnId]?.[target] ?? null,
      after: null,
    })));
    setColumnColors((current) => {
      const next = { ...current };
      for (const id of columnIds) {
        const setting = { ...(next[id] ?? {}) };
        delete setting[target];
        if (Object.keys(setting).length) next[id] = setting;
        else delete next[id];
      }
      if (Object.keys(next).length) window.localStorage.setItem(COLUMN_COLORS_STORAGE_KEY, JSON.stringify(next));
      else window.localStorage.removeItem(COLUMN_COLORS_STORAGE_KEY);
      return next;
    });
  }, [columnColors]);

  const handleSelectedCellColorChange = useCallback((color: string) => {
    if (!selectedAgCell) return;
    const targets = selectedAgCells.length ? selectedAgCells : [selectedAgCell];
    formatHistoryRecorderRef.current?.(targets.map((cell) => {
      const key = `${cell.rowId}::${cell.columnId}`;
      return { kind: "cell-background" as const, key, before: cellColors[key] ?? null, after: color };
    }));
    setCellColors((current) => {
      const next = { ...current };
      for (const cell of targets) {
        next[`${cell.rowId}::${cell.columnId}`] = color;
      }
      window.localStorage.setItem(CELL_COLORS_STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  }, [cellColors, selectedAgCell, selectedAgCells]);

  const resetSelectedCellColor = useCallback(() => {
    if (!selectedAgCell) return;
    const targets = selectedAgCells.length ? selectedAgCells : [selectedAgCell];
    formatHistoryRecorderRef.current?.(targets.map((cell) => {
      const key = `${cell.rowId}::${cell.columnId}`;
      return { kind: "cell-background" as const, key, before: cellColors[key] ?? null, after: null };
    }));
    setCellColors((current) => {
      const next = { ...current };
      for (const cell of targets) {
        delete next[`${cell.rowId}::${cell.columnId}`];
      }
      if (Object.keys(next).length) {
        window.localStorage.setItem(CELL_COLORS_STORAGE_KEY, JSON.stringify(next));
      } else {
        window.localStorage.removeItem(CELL_COLORS_STORAGE_KEY);
      }
      return next;
    });
  }, [cellColors, selectedAgCell, selectedAgCells]);

  const resetCellColors = useCallback(() => {
    setCellColors({});
    window.localStorage.removeItem(CELL_COLORS_STORAGE_KEY);
  }, []);

  const handleColumnTextFormatChange = useCallback((columnIds: string[], target: "cell" | "header", patch: TextFormatSettings) => {
    formatHistoryRecorderRef.current?.(columnIds.map((columnId) => {
      const before = columnTextFormats[columnId]?.[target] ?? null;
      return {
        kind: "column-text-format" as const,
        columnId,
        target,
        before,
        after: { ...(before ?? {}), ...patch },
      };
    }));
    setColumnTextFormats((current) => {
      const next = { ...current };
      for (const id of columnIds) {
        next[id] = {
          ...(next[id] ?? {}),
          [target]: { ...(next[id]?.[target] ?? {}), ...patch },
        };
      }
      window.localStorage.setItem(COLUMN_TEXT_FORMATS_STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  }, [columnTextFormats]);

  const handleSelectedCellTextFormatChange = useCallback((patch: TextFormatSettings) => {
    if (!selectedAgCell) return;
    const targets = selectedAgCells.length ? selectedAgCells : [selectedAgCell];
    formatHistoryRecorderRef.current?.(targets.map((cell) => {
      const key = `${cell.rowId}::${cell.columnId}`;
      const before = cellTextFormats[key] ?? null;
      return { kind: "cell-text-format" as const, key, before, after: { ...(before ?? {}), ...patch } };
    }));
    setCellTextFormats((current) => {
      const next = { ...current };
      for (const cell of targets) {
        const key = `${cell.rowId}::${cell.columnId}`;
        next[key] = { ...(next[key] ?? {}), ...patch };
      }
      window.localStorage.setItem(CELL_TEXT_FORMATS_STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  }, [cellTextFormats, selectedAgCell, selectedAgCells]);

  const resetColumnTextFormatTarget = useCallback((columnIds: string[], target: "cell" | "header") => {
    formatHistoryRecorderRef.current?.(columnIds.map((columnId) => ({
      kind: "column-text-format" as const,
      columnId,
      target,
      before: columnTextFormats[columnId]?.[target] ?? null,
      after: null,
    })));
    setColumnTextFormats((current) => {
      const next = { ...current };
      for (const id of columnIds) {
        const setting = { ...(next[id] ?? {}) };
        delete setting[target];
        if (Object.keys(setting).length) next[id] = setting;
        else delete next[id];
      }
      if (Object.keys(next).length) window.localStorage.setItem(COLUMN_TEXT_FORMATS_STORAGE_KEY, JSON.stringify(next));
      else window.localStorage.removeItem(COLUMN_TEXT_FORMATS_STORAGE_KEY);
      return next;
    });
  }, [columnTextFormats]);

  const resetSelectedCellTextFormat = useCallback(() => {
    if (!selectedAgCell) return;
    const targets = selectedAgCells.length ? selectedAgCells : [selectedAgCell];
    formatHistoryRecorderRef.current?.(targets.map((cell) => {
      const key = `${cell.rowId}::${cell.columnId}`;
      return { kind: "cell-text-format" as const, key, before: cellTextFormats[key] ?? null, after: null };
    }));
    setCellTextFormats((current) => {
      const next = { ...current };
      for (const cell of targets) delete next[`${cell.rowId}::${cell.columnId}`];
      if (Object.keys(next).length) window.localStorage.setItem(CELL_TEXT_FORMATS_STORAGE_KEY, JSON.stringify(next));
      else window.localStorage.removeItem(CELL_TEXT_FORMATS_STORAGE_KEY);
      return next;
    });
  }, [cellTextFormats, selectedAgCell, selectedAgCells]);

  const resetSelectedCellTextColor = useCallback(() => {
    if (!selectedAgCell) return;
    const targets = selectedAgCells.length ? selectedAgCells : [selectedAgCell];
    setCellTextFormats((current) => {
      const next = { ...current };
      for (const cell of targets) {
        const key = `${cell.rowId}::${cell.columnId}`;
        const format = { ...(next[key] ?? {}) };
        delete format.color;
        if (Object.keys(format).length) next[key] = format;
        else delete next[key];
      }
      if (Object.keys(next).length) window.localStorage.setItem(CELL_TEXT_FORMATS_STORAGE_KEY, JSON.stringify(next));
      else window.localStorage.removeItem(CELL_TEXT_FORMATS_STORAGE_KEY);
      return next;
    });
  }, [selectedAgCell, selectedAgCells]);

  const resetAllTextColors = useCallback(() => {
    setColumnTextFormats((current) => {
      const next: ColumnTextFormatSettings = {};
      for (const [key, setting] of Object.entries(current)) {
        const strippedSetting: { cell?: TextFormatSettings; header?: TextFormatSettings } = {};
        for (const target of ["cell", "header"] as const) {
          const format = setting[target];
          if (!format) continue;
          const stripped = { ...format };
          delete stripped.color;
          if (Object.keys(stripped).length) strippedSetting[target] = stripped;
        }
        if (Object.keys(strippedSetting).length) next[key] = strippedSetting;
      }
      if (Object.keys(next).length) window.localStorage.setItem(COLUMN_TEXT_FORMATS_STORAGE_KEY, JSON.stringify(next));
      else window.localStorage.removeItem(COLUMN_TEXT_FORMATS_STORAGE_KEY);
      return next;
    });
    setCellTextFormats((current) => {
      const next: CellTextFormatSettings = {};
      for (const [key, format] of Object.entries(current)) {
        const stripped = { ...format };
        delete stripped.color;
        if (Object.keys(stripped).length) next[key] = stripped;
      }
      if (Object.keys(next).length) window.localStorage.setItem(CELL_TEXT_FORMATS_STORAGE_KEY, JSON.stringify(next));
      else window.localStorage.removeItem(CELL_TEXT_FORMATS_STORAGE_KEY);
      return next;
    });
  }, []);

  const resetAllTextFormatting = useCallback(() => {
    setColumnTextFormats({});
    setCellTextFormats({});
    window.localStorage.removeItem(COLUMN_TEXT_FORMATS_STORAGE_KEY);
    window.localStorage.removeItem(CELL_TEXT_FORMATS_STORAGE_KEY);
  }, []);

  const resetAllColumnSettings = useCallback(() => {
    resetColumnWidths();
    resetRowHeight();
    resetColumnOrder();
    resetColumnColors();
    resetCellColors();
    resetAllTextColors();
    resetAllTextFormatting();
  }, [resetAllTextColors, resetAllTextFormatting, resetCellColors, resetColumnColors, resetColumnOrder, resetColumnWidths, resetRowHeight]);

  const selectedCellKeys = useMemo(
    () => selectedAgCells.map((cell) => `${cell.rowId}::${cell.columnId}`),
    [selectedAgCells],
  );

  const conditionalFormatRange = useMemo<ConditionalFormatRange | null>(() => {
    // Header selection and spreadsheet-style full-column selection both identify
    // the data columns that conditional formatting should cover. Since the
    // spreadsheet header redesign these are stored in separate state buckets;
    // ignoring the header bucket left "Apply to range" empty (or showing a
    // previously selected cell) when the column header itself was selected.
    if (activeColorTarget === "headers" && selectedColorColumns.length > 0) {
      return { kind: "columns", columnIds: Array.from(new Set(selectedColorColumns)) };
    }
    if (activeColorTarget === "columns" && selectedFullColumnIds.length > 0) {
      return { kind: "columns", columnIds: Array.from(new Set(selectedFullColumnIds)) };
    }
    const cells = selectedAgCells.length > 0
      ? selectedAgCells
      : selectedAgCell ? [selectedAgCell] : [];
    if (cells.length === 0) return null;
    return { kind: "cells", cellKeys: Array.from(new Set(cells.map((cell) => `${cell.rowId}::${cell.columnId}`))) };
  }, [activeColorTarget, selectedAgCell, selectedAgCells, selectedColorColumns, selectedFullColumnIds]);

  const handleConditionalFormatRulesChange = useCallback((rules: ConditionalFormatRule[]) => {
    // Rules created by the panel are already typed and normalized. Deferring
    // localStorage serialization is important for large selected ranges: the
    // native color picker can emit dozens of changes while the user drags.
    setConditionalFormatRules(rules);
  }, []);

  useEffect(() => {
    if (conditionalFormatLocalSaveTimerRef.current !== null) {
      window.clearTimeout(conditionalFormatLocalSaveTimerRef.current);
    }
    conditionalFormatLocalSaveTimerRef.current = window.setTimeout(() => {
      conditionalFormatLocalSaveTimerRef.current = null;
      if (conditionalFormatRules.length > 0) {
        window.localStorage.setItem(CONDITIONAL_FORMAT_RULES_STORAGE_KEY, JSON.stringify(conditionalFormatRules));
      } else {
        window.localStorage.removeItem(CONDITIONAL_FORMAT_RULES_STORAGE_KEY);
      }
    }, 300);
    return () => {
      if (conditionalFormatLocalSaveTimerRef.current !== null) {
        window.clearTimeout(conditionalFormatLocalSaveTimerRef.current);
        conditionalFormatLocalSaveTimerRef.current = null;
      }
    };
  }, [conditionalFormatRules]);

  const selectedCellColorInfo = useMemo(() => {
    if (!selectedAgCell) return { color: "#FFFFFF", label: "No cell" };
    const cells = selectedAgCells.length ? selectedAgCells : [selectedAgCell];
    const colors = cells.map((cell) => {
      const key = `${cell.rowId}::${cell.columnId}`;
      const sharedColumnId = sharedContainerColumnId(cell.columnId);
      return cellColors[key]
        ?? columnColors[cell.columnId]?.cell
        ?? (sharedColumnId ? columnColors[sharedColumnId]?.cell : undefined)
        ?? defaultCellFillColor(cell.columnId, data.containers);
    });
    const unique = Array.from(new Set(colors));
    return unique.length === 1
      ? { color: unique[0], label: unique[0] === "#FFFFFF" ? "Default" : unique[0].toUpperCase() }
      : { color: "#FFFFFF", label: "Mixed" };
  }, [cellColors, columnColors, data.containers, selectedAgCell, selectedAgCells]);

  const selectedHeaderColorInfo = useMemo(() => {
    if (!selectedColorColumns.length) return { color: "#FFFFFF", mixed: false };
    const colors = selectedColorColumns.map((id) => {
      const sharedColumnId = sharedContainerColumnId(id);
      const container = id.startsWith("container:") ? data.containers.find(c => `container:${c.name}` === id) : undefined;
      return columnColors[id]?.header
        ?? (sharedColumnId ? columnColors[sharedColumnId]?.header : undefined)
        ?? (container ? defaultContainerHeaderPalette(container).fill : "#2A2825");
    });
    const uniqueColors = Array.from(new Set(colors.map((color) => color.toUpperCase())));
    return { color: uniqueColors[0] ?? "#2A2825", mixed: uniqueColors.length > 1 };
  }, [columnColors, data.containers, selectedColorColumns]);

  const selectedFullColumnColorInfo = useMemo(() => {
    if (!selectedFullColumnIds.length) return { color: "#FFFFFF", mixed: false };
    const colors = selectedFullColumnIds.map((id) => {
      const sharedColumnId = sharedContainerColumnId(id);
      return columnColors[id]?.cell
        ?? (sharedColumnId ? columnColors[sharedColumnId]?.cell : undefined)
        ?? defaultCellFillColor(id, data.containers);
    });
    const uniqueColors = Array.from(new Set(colors.map((color) => color.toUpperCase())));
    return { color: uniqueColors[0] ?? "#FFFFFF", mixed: uniqueColors.length > 1 };
  }, [columnColors, data.containers, selectedFullColumnIds]);

  const conditionalFormatDefaultFillColor = useMemo(() => {
    const columnIds = activeColorTarget === "headers"
      ? selectedColorColumns
      : activeColorTarget === "columns" ? selectedFullColumnIds : [];
    if (columnIds.length === 0) return selectedCellColorInfo.color;
    const colors = columnIds.map((id) => {
      const sharedColumnId = sharedContainerColumnId(id);
      return columnColors[id]?.cell
        ?? (sharedColumnId ? columnColors[sharedColumnId]?.cell : undefined)
        ?? defaultCellFillColor(id, data.containers);
    });
    const uniqueColors = Array.from(new Set(colors.map((color) => color.toUpperCase())));
    return uniqueColors.length === 1 ? uniqueColors[0] : "#FFFFFF";
  }, [activeColorTarget, columnColors, data.containers, selectedCellColorInfo.color, selectedColorColumns, selectedFullColumnIds]);

  const fillPaletteEnabled = activeColorTarget === "headers"
    ? selectedColorColumns.length > 0
    : activeColorTarget === "columns"
      ? selectedFullColumnIds.length > 0
      : Boolean(selectedAgCell);
  const isContainerHeaderTextTarget = activeColorTarget === "headers"
    && selectedColorColumns.length > 0
    && selectedColorColumns.every((id) => id.startsWith("container:"));
  const fillPaletteColor = activeColorTarget === "headers"
    ? selectedHeaderColorInfo.color
    : activeColorTarget === "columns"
      ? selectedFullColumnColorInfo.color
      : selectedCellColorInfo.color;
  const cellSelectionCount = selectedAgCells.length || (selectedAgCell ? 1 : 0);
  const fillPaletteTargetLabel = activeColorTarget === "headers"
    ? pick(`선택 헤더 ${selectedColorColumns.length}개`, `${selectedColorColumns.length} selected header${selectedColorColumns.length === 1 ? "" : "s"}`)
    : activeColorTarget === "columns"
      ? pick(`전체 컬럼 ${selectedFullColumnIds.length}개`, `${selectedFullColumnIds.length} entire column${selectedFullColumnIds.length === 1 ? "" : "s"}`)
      : pick(`선택 셀 ${cellSelectionCount}개`, `${cellSelectionCount} selected cell${cellSelectionCount === 1 ? "" : "s"}`);

  const handleFillColorApply = useCallback((color: string) => {
    if (activeColorTarget === "headers") {
      if (!selectedColorColumns.length) return;
      handleColumnColorChange(selectedColorColumns, "header", color);
      return;
    }
    if (activeColorTarget === "columns") {
      if (!selectedFullColumnIds.length) return;
      handleColumnColorChange(selectedFullColumnIds, "cell", color);
      return;
    }
    handleSelectedCellColorChange(color);
  }, [activeColorTarget, handleColumnColorChange, handleSelectedCellColorChange, selectedColorColumns, selectedFullColumnIds]);

  const handleFillColorReset = useCallback(() => {
    if (!confirmReset("선택한 채우기 색상", "the selected fill color")) return false;
    if (activeColorTarget === "headers") {
      resetColumnColorTarget(selectedColorColumns, "header");
    } else if (activeColorTarget === "columns") {
      resetColumnColorTarget(selectedFullColumnIds, "cell");
    } else {
      resetSelectedCellColor();
    }
    return true;
  }, [activeColorTarget, confirmReset, resetColumnColorTarget, resetSelectedCellColor, selectedColorColumns, selectedFullColumnIds]);

  const currentTextFormat = useMemo<Required<TextFormatSettings>>(() => {
    const selectedCellColumnId = activeColorTarget === "columns"
      ? selectedFullColumnIds[0]
      : selectedAgCell?.columnId;
    const defaultFormat = activeColorTarget === "headers"
      ? { fontSize: 10, bold: false, color: "#FFFFFF" }
      : { fontSize: defaultCellTextFontSize(selectedCellColumnId), bold: false, color: "#1A1917" };
    let selectedFormat: TextFormatSettings | undefined;
    if (activeColorTarget === "headers") {
      const columnId = selectedColorColumns[0] ?? "";
      const sharedColumnId = sharedContainerColumnId(columnId);
      selectedFormat = {
        ...(sharedColumnId ? columnTextFormats[sharedColumnId]?.header : {}),
        ...(columnTextFormats[columnId]?.header ?? {}),
      };
    } else if (activeColorTarget === "columns") {
      const columnId = selectedFullColumnIds[0] ?? "";
      const sharedColumnId = sharedContainerColumnId(columnId);
      selectedFormat = {
        ...(sharedColumnId ? columnTextFormats[sharedColumnId]?.cell : {}),
        ...(columnTextFormats[columnId]?.cell ?? {}),
      };
    } else if (selectedAgCell) {
      const sharedColumnId = sharedContainerColumnId(selectedAgCell.columnId);
      selectedFormat = {
        ...(sharedColumnId ? columnTextFormats[sharedColumnId]?.cell : {}),
        ...(columnTextFormats[selectedAgCell.columnId]?.cell ?? {}),
        ...(cellTextFormats[`${selectedAgCell.rowId}::${selectedAgCell.columnId}`] ?? {}),
      };
    }
    return { ...defaultFormat, ...(selectedFormat ?? {}) };
  }, [activeColorTarget, cellTextFormats, columnTextFormats, selectedAgCell, selectedColorColumns, selectedFullColumnIds]);

  const handleTextFormatApply = useCallback((patch: TextFormatSettings) => {
    if (activeColorTarget === "headers") {
      if (selectedColorColumns.length) handleColumnTextFormatChange(selectedColorColumns, "header", patch);
      return;
    }
    if (activeColorTarget === "columns") {
      if (selectedFullColumnIds.length) handleColumnTextFormatChange(selectedFullColumnIds, "cell", patch);
      return;
    }
    handleSelectedCellTextFormatChange(patch);
  }, [activeColorTarget, handleColumnTextFormatChange, handleSelectedCellTextFormatChange, selectedColorColumns, selectedFullColumnIds]);

  const handleTextFormatReset = useCallback(() => {
    if (!confirmReset("선택한 텍스트 서식", "the selected text formatting")) return false;
    if (activeColorTarget === "headers") {
      resetColumnTextFormatTarget(selectedColorColumns, "header");
    } else if (activeColorTarget === "columns") {
      resetColumnTextFormatTarget(selectedFullColumnIds, "cell");
    } else {
      resetSelectedCellTextFormat();
    }
    return true;
  }, [activeColorTarget, confirmReset, resetColumnTextFormatTarget, resetSelectedCellTextFormat, selectedColorColumns, selectedFullColumnIds]);

  const handleSeasonalFactorsChange = useCallback((next: SeasonalFactors) => {
    setSeasonalFactors(next);
    window.localStorage.setItem(SEASONAL_FACTORS_STORAGE_KEY, JSON.stringify(next));
  }, []);

  const handleSalesWindowWeightsChange = useCallback((next: SalesWindowWeights) => {
    const normalized = normalizeSalesWindowWeights(next);
    setSalesWindowWeights(normalized);
    window.localStorage.setItem(SALES_WINDOW_WEIGHTS_STORAGE_KEY, JSON.stringify(normalized));
  }, []);

  const handleOosLostDemandWeightsChange = useCallback((next: OosLostDemandWeights) => {
    const normalized = normalizeOosLostDemandWeights(next);
    setOosLostDemandWeights(normalized);
    window.localStorage.setItem(OOS_LOST_DEMAND_WEIGHTS_STORAGE_KEY, JSON.stringify(normalized));
  }, []);

  const handleGradientChange = useCallback((next: GradientTier[]) => {
    setGradient(next);
    saveGradient(next);
  }, []);

  const handleGradientSCChange = useCallback((next: GradientTier[]) => {
    setGradientSC(next);
    saveGradientSC(next);
  }, []);

  const handleSkuCellNoteChange = useCallback(async (sku: string, note: string) => {
    const normalizedSku = sku.trim();
    const normalizedNote = note.trim();
    if (!normalizedSku) return;

    const response = await fetch(apiPath("/api/planning/sku-notes"), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sku: normalizedSku, note: normalizedNote }),
    });
    if (!response.ok) throw new Error("Failed to save SKU note");

    setSkuCellNotes((current) => {
      const next = { ...current };
      if (normalizedNote) {
        next[normalizedSku] = normalizedNote;
      } else {
        delete next[normalizedSku];
      }
      return next;
    });
  }, []);

  const handleSkuWorkNoteChange = useCallback((sku: string, note: string, slot: 1 | 2 | 3 = 1) => {
    const normalizedSku = sku.trim();
    const normalizedNote = note.trim().replace(/\s*[\r\n]+\s*/g, " ");
    if (!normalizedSku) return;

    const setter = slot === 2 ? setSkuWorkNotes2 : slot === 3 ? setSkuWorkNotes3 : setSkuWorkNotes;
    const slotIndex = slot - 1;
    const applyLocalValue = (value: string) => {
      // Clone only once per microtask. Bulk delete/paste can update hundreds
      // of cells synchronously without cloning the full SKU map per cell.
      if (!skuWorkNoteRenderScheduledRef.current[slotIndex]) {
        skuWorkNotesRef.current[slotIndex] = { ...skuWorkNotesRef.current[slotIndex] };
        skuWorkNoteRenderScheduledRef.current[slotIndex] = true;
        queueMicrotask(() => {
          skuWorkNoteRenderScheduledRef.current[slotIndex] = false;
          const snapshot = skuWorkNotesRef.current[slotIndex];
          // Keep typing responsive while the large grid row model catches up.
          startTransition(() => setter(snapshot));
        });
      }
      const pending = skuWorkNotesRef.current[slotIndex];
      if (value) pending[normalizedSku] = value;
      else delete pending[normalizedSku];
    };

    // Update the grid immediately. Persistence is serialized per SKU/slot so
    // rapid edits cannot arrive at the server out of order.
    applyLocalValue(normalizedNote);
    const queueKey = `${slot}\u0000${normalizedSku}`;
    const previousSave = skuWorkNoteSaveQueuesRef.current.get(queueKey) ?? Promise.resolve();
    const save = previousSave.catch(() => {}).then(async () => {
      const response = await fetch(apiPath("/api/planning/sku-work-notes"), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sku: normalizedSku, note: normalizedNote, slot }),
      });
      if (!response.ok) throw new Error("Failed to save SKU work note");

      const confirmed = confirmedSkuWorkNotesRef.current[slotIndex];
      if (normalizedNote) confirmed[normalizedSku] = normalizedNote;
      else delete confirmed[normalizedSku];
    }).catch(() => {
      // Roll back only if this failed value is still the latest visible edit.
      // A newer queued edit owns the cell and must not be overwritten.
      if ((skuWorkNotesRef.current[slotIndex][normalizedSku] ?? "") !== normalizedNote) return;
      applyLocalValue(confirmedSkuWorkNotesRef.current[slotIndex][normalizedSku] ?? "");
    });
    skuWorkNoteSaveQueuesRef.current.set(queueKey, save);
    void save.finally(() => {
      if (skuWorkNoteSaveQueuesRef.current.get(queueKey) === save) {
        skuWorkNoteSaveQueuesRef.current.delete(queueKey);
      }
    });
  }, []);

  const handleToggleColumnVisibilityGroupOpen = useCallback((group: ColumnVisibilityGroup) => {
    setOpenColumnVisibilityGroups((current) => ({ ...current, [group]: !current[group] }));
  }, []);

  const handleToggleColumn = useCallback(
    (columnId: string) => {
      setCompactMode(false);
      setColumnVis((current) => {
        const next = { ...current, [columnId]: current[columnId] === false };
        setGroupVis(getGroupVisibilityFromColumns(next));

        const nextFreeze = freezeColumnAfterHiding(freezeUntil, layoutOrder, (id) => next[id] !== false);
        if (nextFreeze !== freezeUntil) setFreezeUntil(nextFreeze);
        return next;
      });
    },
    [layoutOrder, freezeUntil],
  );

  const handleHideColumns = useCallback((columnIds: string[]) => {
    const ids = [...new Set(columnIds)];
    if (!ids.length) return;
    setCompactMode(false);
    setColumnVis((current) => {
      const next = { ...current };
      for (const columnId of ids) next[columnId] = false;
      setGroupVis(getGroupVisibilityFromColumns(next));

      const nextFreeze = freezeColumnAfterHiding(freezeUntil, layoutOrder, (id) => next[id] !== false);
      if (nextFreeze !== freezeUntil) setFreezeUntil(nextFreeze);
      return next;
    });
    setSelectedColorColumns([]);
    setSelectedFullColumnIds([]);
    setSelectedAgCell(null);
    setSelectedAgCells([]);
  }, [layoutOrder, freezeUntil]);

  const handleHideContainer = useCallback((containerName: string, baseline: boolean) => {
    const nextBases = new Set(hiddenBases);
    const nextContainers = new Set(hiddenContainers);
    if (baseline) nextBases.add(containerName);
    else nextContainers.add(containerName);
    commitView({
      [CONTAINER_VISIBILITY_STORAGE_KEY]: {
        hiddenContainers: Array.from(nextContainers).sort(),
        hiddenBases: Array.from(nextBases).sort(),
        hiddenContainerColumns: Array.from(hiddenContainerColumns).sort(),
      },
    });
  }, [commitView, hiddenBases, hiddenContainerColumns, hiddenContainers]);

  const handlePinnedContainerColumnsChange = useCallback((pins: string[]) => {
    commitView({ [PINNED_CONTAINER_COLUMNS_KEY]: pins });
  }, [commitView]);

  const handleToggleContainerColumns = useCallback((columnIds: string[]) => {
    setHiddenContainerColumns((current) => {
      const next = new Set(current);
      for (const columnId of columnIds) {
        if (next.has(columnId)) next.delete(columnId);
        else next.add(columnId);
      }
      return next;
    });
    setSelectedColorColumns([]);
    setSelectedFullColumnIds([]);
    setSelectedAgCell(null);
    setSelectedAgCells([]);
  }, []);

  const hiddenColumnCount = columnVisibilityItems.filter((item) => columnVis[item.id] === false).length;

  // ─────────────────────────────────────────────────────────────────────────────

  // SKU sub-filters (Fabric/Seat/Size/Color/etc.) are shaped per base category. When multiple
  // base categories are checked, key off the first one in a fixed priority; hide the panel
  // entirely when only SWC is checked (it has no sub-filter shape).
  /** Every checked category gets its own SKU filters. One shared set could
   *  only ever describe one category's SKU shape, and was applied to all of
   *  them — a Seat Cover "Size" wiped out every Car Cover row. */
  const activeSkuFilterCategories = useMemo(
    () => BASE_CATEGORY_ORDER.filter((c) => categoryFilter.includes(c)),
    [categoryFilter],
  );
  const activeSkuFilterKeysByCategory = useMemo(
    () => Object.fromEntries(
      activeSkuFilterCategories.map((category) => [category, skuFilterKeysForProduct(category)]),
    ) as Record<BaseCategoryFilter, SkuPartFilterKey[]>,
    [activeSkuFilterCategories],
  );
  const activeSkuPartFilters = useMemo(() => {
    const next: SkuPartFiltersByCategory = {};
    for (const category of activeSkuFilterCategories) {
      const stored = skuPartFilters[category];
      if (!stored) continue;
      const scoped = emptySkuPartFilters();
      for (const key of activeSkuFilterKeysByCategory[category]) scoped[key] = stored[key];
      next[category] = scoped;
    }
    return next;
  }, [activeSkuFilterCategories, activeSkuFilterKeysByCategory, skuPartFilters]);

  const skuFilterOptions = useMemo(() => {
    const options: Partial<Record<BaseCategoryFilter, Record<SkuPartFilterKey, Set<string>>>> = {};
    for (const category of activeSkuFilterCategories) {
      options[category] = Object.fromEntries(
        activeSkuFilterKeysByCategory[category].map((key) => [key, new Set<string>()]),
      ) as Record<SkuPartFilterKey, Set<string>>;
    }
    for (const row of data.rows) {
      const category = baseCategoryForRow(row);
      const bucket = category ? options[category] : undefined;
      if (!category || !bucket) continue;
      const parts = skuPartsForRow(row);
      for (const key of activeSkuFilterKeysByCategory[category]) {
        if (parts[key]) bucket[key].add(parts[key]);
      }
    }
    return Object.fromEntries(
      activeSkuFilterCategories.map((category) => [
        category,
        Object.fromEntries(
          activeSkuFilterKeysByCategory[category].map((key) => [key, sortSkuFilterValues(options[category]![key])]),
        ) as Record<SkuPartFilterKey, string[]>,
      ]),
    ) as Partial<Record<BaseCategoryFilter, Record<SkuPartFilterKey, string[]>>>;
  }, [activeSkuFilterCategories, activeSkuFilterKeysByCategory, data.rows]);

  const handleColumnSettingsOpenChange = useCallback((open: boolean) => {
    setIsColumnSettingsOpen(open);
    setOpenSkuFilterKey(null);
    if (open) {
      setContainerNameSearch("");
      setColumnSettingsDraft({
        columnVis: { ...columnVis },
        compactMode,
        showZeroSales,
        freezeUntil,
        skuPartFilters: cloneSkuPartFilters(skuPartFilters),
        hiddenContainers: new Set(hiddenContainers),
        hiddenBases: new Set(hiddenBases),
        hiddenContainerColumns: new Set(hiddenContainerColumns),
      });
    } else {
      setColumnSettingsDraft(null);
    }
  }, [columnVis, compactMode, freezeUntil, hiddenBases, hiddenContainers, hiddenContainerColumns, showZeroSales, skuPartFilters]);

  const applyColumnSettingsDraft = useCallback(() => {
    if (!columnSettingsDraft) return;
    // The panel is already staged behind its own Apply, so the whole panel is
    // one undo step — not one per checkbox the reader ticked inside it.
    commitView({
      [COLUMN_SETTINGS_STORAGE_KEY]: {
        groupVis: getGroupVisibilityFromColumns(columnSettingsDraft.columnVis),
        columnVis: { ...columnSettingsDraft.columnVis },
        compactMode: columnSettingsDraft.compactMode,
        showMistake,
        showZeroSales: columnSettingsDraft.showZeroSales,
        freezeUntil: columnSettingsDraft.freezeUntil,
      },
      [CONTAINER_VISIBILITY_STORAGE_KEY]: {
        hiddenContainers: Array.from(columnSettingsDraft.hiddenContainers).sort(),
        hiddenBases: Array.from(columnSettingsDraft.hiddenBases).sort(),
        hiddenContainerColumns: Array.from(columnSettingsDraft.hiddenContainerColumns).sort(),
      },
      [DASHBOARD_FILTERS_STORAGE_KEY]: serializeDashboardFilters({
        columnFilters, salesStatusFilter, floorMatTypeFilter, urgencyFilter, sort: gridSort,
        skuPartFilters: cloneSkuPartFilters(columnSettingsDraft.skuPartFilters),
      }),
    });
    setIsColumnSettingsOpen(false);
    setColumnSettingsDraft(null);
    setOpenSkuFilterKey(null);
  }, [columnFilters, columnSettingsDraft, commitView, floorMatTypeFilter, gridSort, salesStatusFilter, showMistake, urgencyFilter]);

  const handleDraftPreset = useCallback((preset: "all" | "core" | "compact") => {
    setColumnSettingsDraft((current) => {
      if (!current) return current;
      const nextColumnVis = getColumnVisibilityForPreset(preset, columnVisibilityItems);
      return {
        ...current,
        columnVis: nextColumnVis,
        compactMode: preset === "compact",
        freezeUntil: preset === "compact" ? "sod" : freezeColumnForVisibility(nextColumnVis, current.freezeUntil, layoutOrder),
      };
    });
  }, [layoutOrder, columnVisibilityItems]);

  const handleDraftToggleContainerColumns = useCallback(() => {
    setColumnSettingsDraft((current) => {
      if (!current) return current;
      const containerItems = COLUMN_VISIBILITY_ITEMS.filter((item) => item.group === "con");
      const allVisible = containerItems.every((item) => current.columnVis[item.id] !== false);
      const nextColumnVis = { ...current.columnVis };
      containerItems.forEach((item) => { nextColumnVis[item.id] = !allVisible; });
      return { ...current, columnVis: nextColumnVis, compactMode: false };
    });
  }, []);

  const handleDraftToggleColumnRun = useCallback((columnIds: string[]) => {
    setColumnSettingsDraft((current) => {
      if (!current) return current;
      const allVisible = columnIds.every((id) => current.columnVis[id] !== false);
      const nextColumnVis = { ...current.columnVis };
      columnIds.forEach((id) => { nextColumnVis[id] = !allVisible; });
      return {
        ...current,
        columnVis: nextColumnVis,
        compactMode: false,
        freezeUntil: freezeColumnForVisibility(nextColumnVis, current.freezeUntil, layoutOrder),
      };
    });
  }, [layoutOrder]);

  const handleDraftToggleColumn = useCallback((columnId: string) => {
    setColumnSettingsDraft((current) => {
      if (!current) return current;
      const nextColumnVis = { ...current.columnVis, [columnId]: current.columnVis[columnId] === false };
      return {
        ...current,
        columnVis: nextColumnVis,
        compactMode: false,
        freezeUntil: freezeColumnForVisibility(nextColumnVis, current.freezeUntil, layoutOrder),
      };
    });
  }, [layoutOrder]);

  const handleDraftSkuPartFilterToggle = useCallback((
    category: BaseCategoryFilter,
    key: SkuPartFilterKey,
    value: string,
  ) => {
    setColumnSettingsDraft((current) => {
      if (!current) return current;
      const group = current.skuPartFilters[category] ?? emptySkuPartFilters();
      const selected = new Set(group[key]);
      if (selected.has(value)) selected.delete(value); else selected.add(value);
      return {
        ...current,
        skuPartFilters: {
          ...current.skuPartFilters,
          [category]: { ...group, [key]: sortSkuFilterValues(selected) },
        },
      };
    });
  }, []);

  const draftColumnVis = columnSettingsDraft?.columnVis ?? columnVis;
  const draftCompactMode = columnSettingsDraft?.compactMode ?? compactMode;
  const draftShowZeroSales = columnSettingsDraft?.showZeroSales ?? showZeroSales;
  const draftFreezeUntil = columnSettingsDraft?.freezeUntil ?? freezeUntil;
  const draftSkuPartFilters = columnSettingsDraft?.skuPartFilters ?? skuPartFilters;
  const draftHiddenContainers = columnSettingsDraft?.hiddenContainers ?? hiddenContainers;
  const draftHiddenBases = columnSettingsDraft?.hiddenBases ?? hiddenBases;
  const draftHiddenContainerColumns = columnSettingsDraft?.hiddenContainerColumns ?? hiddenContainerColumns;
  const orderedColumnVisibilityItems = useMemo(() => {
    // Reflect the rendered grid, including pinning/group layout. Saved order is
    // only a fallback for columns absent from the current grid (e.g. hidden groups).
    const order = gridMode === "ag-grid" && displayedColumnOrder.length
      ? mergeMovedColumnOrder(effectiveColumnOrder, displayedColumnOrder)
      : effectiveColumnOrder;
    const orderIndex = new Map(order.map((columnId, index) => [columnId, index]));
    const fallbackOffset = order.length + 10_000;
    const rank = (item: ColumnVisibilityItem, fallbackIndex: number) => {
      if (item.kind !== "container") return orderIndex.get(item.id) ?? fallbackOffset + fallbackIndex;
      // Every container can have a different leaf-column order in the grid.
      // The settings popup therefore keeps the shared container visibility
      // list in its canonical order instead of implying one container's order
      // is the global order for all containers.
      return fallbackOffset + fallbackIndex;
    };

    return columnVisibilityItems
      // A column the current category does not use is not in the grid, so it
      // has no business offering a checkbox here either.
      .filter((item) => item.kind !== "base" || columnAppliesToCategories(item.id, categoryFilter))
      .map((item, fallbackIndex) => ({
        ...item,
        label: item.kind === "formula" ? item.label : columnHeaderNames[item.id] ?? item.label,
        orderRank: rank(item, fallbackIndex),
        fallbackIndex,
      }))
      .sort((a, b) => a.orderRank - b.orderRank || a.fallbackIndex - b.fallbackIndex);
  }, [categoryFilter, columnHeaderNames, columnVisibilityItems, displayedColumnOrder, effectiveColumnOrder, gridMode]);
  const orderedColumnVisibilityRuns = useMemo(() => {
    // A leaf column dragged across a group boundary used to split its group
    // into two runs here, so the picker showed two "Inventory" sections with
    // different contents and a column added later looked missing. One section
    // per group: items keep the grid's order within it, and sections follow
    // the grid position of their first column.
    const runs: Array<{
      key: string;
      group: ColumnVisibilityGroup;
      items: typeof orderedColumnVisibilityItems;
    }> = [];
    const byGroup = new Map<ColumnVisibilityGroup, (typeof runs)[number]>();
    for (const item of orderedColumnVisibilityItems) {
      let run = byGroup.get(item.group);
      if (!run) {
        run = { key: item.group, group: item.group, items: [] };
        byGroup.set(item.group, run);
        runs.push(run);
      }
      run.items.push(item);
    }
    return runs;
  }, [orderedColumnVisibilityItems]);
  const draftActiveSkuPartFilters = useMemo(() => {
    const next: SkuPartFiltersByCategory = {};
    for (const category of activeSkuFilterCategories) {
      const stored = draftSkuPartFilters[category];
      const scoped = emptySkuPartFilters();
      if (stored) {
        for (const key of activeSkuFilterKeysByCategory[category]) scoped[key] = stored[key];
      }
      next[category] = scoped;
    }
    return next;
  }, [activeSkuFilterCategories, activeSkuFilterKeysByCategory, draftSkuPartFilters]);
  const draftHasSkuPartFilters = hasAnySkuPartFilter(draftActiveSkuPartFilters);
  const draftAllPresetActive = columnVisibilityEquals(draftColumnVis, getColumnVisibilityForPreset("all", columnVisibilityItems), columnVisibilityItems);
  const draftCorePresetActive = columnVisibilityEquals(draftColumnVis, getColumnVisibilityForPreset("core", columnVisibilityItems), columnVisibilityItems);
  const draftCompactPresetActive = draftCompactMode && columnVisibilityEquals(draftColumnVis, getColumnVisibilityForPreset("compact", columnVisibilityItems), columnVisibilityItems);
  const draftAllContainerColumnsVisible = orderedColumnVisibilityItems
    .filter((item) => item.group === "con")
    .every((item) => draftColumnVis[item.id] !== false);
  const draftVisColsForFreeze = useMemo(
    () => orderedColumnVisibilityItems.filter(
      (column) => column.kind === "base" && draftColumnVis[column.id] !== false,
    ),
    [draftColumnVis, orderedColumnVisibilityItems],
  );
  const columnSettingsChangeCount = useMemo(() => {
    if (!columnSettingsDraft) return 0;
    let count = 0;
    for (const item of orderedColumnVisibilityItems) {
      if ((columnSettingsDraft.columnVis[item.id] !== false) !== (columnVis[item.id] !== false)) count += 1;
    }
    if (columnSettingsDraft.compactMode !== compactMode) count += 1;
    if (columnSettingsDraft.showZeroSales !== showZeroSales) count += 1;
    if (columnSettingsDraft.freezeUntil !== freezeUntil) count += 1;
    for (const category of BASE_CATEGORY_ORDER) {
      const draftGroup = columnSettingsDraft.skuPartFilters[category];
      const appliedGroup = skuPartFilters[category];
      for (const key of Object.keys(emptySkuPartFilters()) as SkuPartFilterKey[]) {
        if ((draftGroup?.[key] ?? []).join("\u0000") !== (appliedGroup?.[key] ?? []).join("\u0000")) count += 1;
      }
    }
    const draftContainers = Array.from(columnSettingsDraft.hiddenContainers).sort().join("\u0000");
    const appliedContainers = Array.from(hiddenContainers).sort().join("\u0000");
    if (draftContainers !== appliedContainers) count += 1;
    const draftBases = Array.from(columnSettingsDraft.hiddenBases).sort().join("\u0000");
    const appliedBases = Array.from(hiddenBases).sort().join("\u0000");
    if (draftBases !== appliedBases) count += 1;
    const draftContainerColumns = Array.from(columnSettingsDraft.hiddenContainerColumns).sort().join("\u0000");
    const appliedContainerColumns = Array.from(hiddenContainerColumns).sort().join("\u0000");
    if (draftContainerColumns !== appliedContainerColumns) count += 1;
    return count;
  }, [columnSettingsDraft, columnVis, compactMode, freezeUntil, hiddenBases, hiddenContainers, hiddenContainerColumns, orderedColumnVisibilityItems, showZeroSales, skuPartFilters]);

  const handleAgGridExportReady = useCallback((exporter: (() => Promise<void>) | null) => {
    agGridExportRef.current = exporter;
  }, []);

  const handleAgGridEditActionsReady = useCallback((actions: EditMenuActions | null) => {
    agGridEditActionsRef.current = actions;
  }, []);

  const clearAllFilters = useCallback(() => {
    // One history step for the whole reset. It used to record only the column
    // filters — through the grid — and clear the other four silently, so a
    // Ctrl+Z afterwards put the column filters back and left the rest cleared.
    commitDashboardFilters({
      columnFilters: new Map(),
      salesStatusFilter: [],
      floorMatTypeFilter: [],
      urgencyFilter: [],
      skuPartFilters: {},
    });
    // Not recorded: a search is typed, and undoing it a character at a time
    // reads as the box fighting back.
    setSearch("");
    // The ?status= a Command Center card arrived with has been acted on;
    // leaving it in the URL would re-apply the band on the next reload.
    if (searchParams.get("status")) {
      const params = new URLSearchParams(searchParams.toString());
      params.delete("status");
      const query = params.toString();
      router.replace(query ? `?${query}` : window.location.pathname, { scroll: false });
    }
  }, [commitDashboardFilters, router, searchParams]);

  const handleEditMenuOpenChange = useCallback((open: boolean) => {
    setIsEditMenuOpen(open);
    if (open) {
      setEditMenuAvailability(agGridEditActionsRef.current?.getAvailability() ?? {
        canUndo: false, canRedo: false, canCut: false, canCopy: false, canPaste: false, canDelete: false,
      });
    }
  }, []);

  const handleExport = useCallback(() => {
    if (gridMode === "ag-grid" && agGridExportRef.current) {
      void agGridExportRef.current();
      return;
    }

    const header = [
      "#",
      "SKU",
      "West",
      "East",
      "Total",
      "Back",
      "Status",
      "W30D",
      "E30D",
      "Total30D",
      "TAvgCurr",
      "Inbound",
      "ContainersList",
      "NextETA",
      "SOD",
    ];
    const csvRows = [
      header,
      ...filteredRows.map((row, index) => [
        index + 1,
        row.sku,
        row.west_stock,
        row.east_stock,
        row.total_stock,
        row.back,
        row.sales_status,
        row.west_30d,
        row.east_30d,
        row.total_30d,
        row.total_avg_curr,
        row.total_inbound_qty,
        row.containers_list,
        row.next_eta ?? "",
        row.sod ?? "",
      ]),
    ];
    const csv = csvRows
      .map((row) => row.map((value) => `"${String(value ?? "").replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `planning_${getPlanningAnchor()}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  }, [filteredRows, gridMode]);

  const hasData = data.rows.length > 0;

  return (
    <div
      style={{
        position: "fixed",
        top: "var(--app-header-height, 56px)",
        left: 0,
        right: 0,
        bottom: 0,
        display: "flex",
        flexDirection: "column",
        fontFamily: "Inter, ui-sans-serif, system-ui, 'Malgun Gothic', 'Apple SD Gothic Neo', sans-serif",
        fontSize: 12,
        background: "#F0EEE9",
        color: "#1A1917",
        overflow: "hidden",
        zIndex: 10,
      }}
    >
      <style>{`
        @keyframes dashboard-spin {
          to { transform: rotate(360deg); }
        }
      `}</style>
      <div
        style={{
          background: "#fff",
          borderBottom: "1px solid #D8D6CE",
          height: 42,
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          gap: 5,
          padding: "0 12px",
          overflowX: "auto",
          overflowY: "hidden",
        }}
      >
        <ToolbarMultiSelect<CategoryFilter>
          ariaLabel="Product category"
          allLabel={pick("전체 카테고리", "All categories")}
          options={CATEGORY_CODE_OPTIONS}
          value={categoryFilter}
          onChange={(next) => commitView({ [CATEGORY_FILTER_HISTORY_KEY]: serializeCategoryCodes(next) })}
          presets={CATEGORY_GROUP_OPTIONS.map((group) => ({ label: group.label, values: group.codes }))}
          commit="apply"
          width={170}
        />

        <div style={{ width: 1, height: 18, background: "#C2BFB5", margin: "0 2px", flexShrink: 0 }} />

        <ToolbarMultiSelect<SalesStatus>
          ariaLabel="Product type filter"
          allLabel="All Types"
          options={SALES_STATUS_FILTER_OPTIONS}
          value={salesStatusFilter}
          onChange={(next) => commitDashboardFilters({ salesStatusFilter: next })}
          width={150}
        />

        {categoryFilter.includes("fm") ? (
          <>
            <div style={{ width: 1, height: 18, background: "#C2BFB5", margin: "0 2px", flexShrink: 0 }} />
            <ToolbarMultiSelect<FloorMatType>
              ariaLabel={pick("플로어매트 유형 필터", "Floor Mat type filter")}
              allLabel={pick("전체 Floor Mat 유형", "All Floor Mat Types")}
              options={FLOOR_MAT_TYPE_FILTER_OPTIONS}
              value={floorMatTypeFilter}
              onChange={(next) => commitDashboardFilters({ floorMatTypeFilter: next })}
              width={170}
            />
          </>
        ) : null}

        <div style={{ width: 1, height: 18, background: "#C2BFB5", margin: "0 2px", flexShrink: 0 }} />

        <ToolbarMultiSelect<UrgencyFilter>
          ariaLabel="Urgency filter"
          allLabel="— All Status"
          options={URGENCY_FILTER_OPTIONS}
          value={urgencyFilter}
          onChange={(next) => commitDashboardFilters({ urgencyFilter: next })}
          width={140}
        />

        <div style={{ width: 1, height: 18, background: "#C2BFB5", margin: "0 2px", flexShrink: 0 }} />

        <button
          type="button"
          onClick={clearAllFilters}
          disabled={activeFilterCount === 0}
          aria-label={pick("모든 필터 해제", "Clear all filters")}
          title={activeFilterCount === 0
            ? pick("적용된 필터가 없습니다", "No filters applied")
            : pick(`${activeFilterCount}개 필터 해제 (카테고리는 유지)`, `Clear ${activeFilterCount} filters (category is kept)`)}
          style={{
            alignItems: "center",
            background: activeFilterCount > 0 ? "#FEF2F2" : "#fff",
            border: `1px solid ${activeFilterCount > 0 ? "#FCA5A5" : "#C2BFB5"}`,
            borderRadius: 4,
            color: activeFilterCount > 0 ? "#B91C1C" : "#9A968E",
            cursor: activeFilterCount > 0 ? "pointer" : "default",
            display: "inline-flex",
            flexShrink: 0,
            fontSize: 11,
            fontWeight: 600,
            gap: 4,
            height: 26,
            padding: "0 8px",
            whiteSpace: "nowrap",
          }}
        >
          <FilterX aria-hidden="true" size={13} />
          {pick("필터 해제", "Clear filters")}
          {activeFilterCount > 0 ? (
            <span style={{ background: "#B91C1C", borderRadius: 8, color: "#fff", fontSize: 10, lineHeight: "14px", minWidth: 14, padding: "0 4px", textAlign: "center" }}>
              {activeFilterCount}
            </span>
          ) : null}
        </button>

        <div style={{ width: 1, height: 18, background: "#C2BFB5", margin: "0 2px", flexShrink: 0 }} />

        <div style={{ position: "relative", width: 210, flexShrink: 0 }}>
          <Search
            aria-hidden="true"
            size={14}
            style={{
              position: "absolute",
              left: 9,
              top: "50%",
              transform: "translateY(-50%)",
              color: "#7A766F",
              pointerEvents: "none",
            }}
          />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search SKU / container..."
            style={{
              padding: "5px 30px 5px 30px",
              border: "1px solid #C2BFB5",
              borderRadius: 4,
              fontSize: 12,
              fontFamily: "ui-monospace, SFMono-Regular, Consolas, monospace",
              outline: "none",
              width: "100%",
              background: "#F5F4EF",
              color: "#1A1917",
              boxSizing: "border-box",
            }}
          />
          {search ? (
            <button
              type="button"
              aria-label="Reset search"
              title="Reset search"
              onClick={() => setSearch("")}
              style={{
                position: "absolute",
                right: 5,
                top: "50%",
                transform: "translateY(-50%)",
                width: 20,
                height: 20,
                border: "1px solid #C2BFB5",
                borderRadius: 10,
                background: "#fff",
                color: "#5A5750",
                cursor: "pointer",
                fontSize: 12,
                fontWeight: 700,
                lineHeight: "18px",
                padding: 0,
              }}
            >
              X
            </button>
          ) : null}
        </div>

        {hasData && (
          <>
          {gridMode === "ag-grid" && (
            <Popover open={isEditMenuOpen} onOpenChange={handleEditMenuOpenChange}>
              <PopoverTrigger asChild>
                <button
                  ref={editMenuButtonRef}
                  type="button"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                    height: 30,
                    boxSizing: "border-box",
                    padding: "0 10px",
                    borderRadius: 4,
                    border: "1px solid #C2BFB5",
                    cursor: "pointer",
                    color: "#1A1917",
                    background: "#fff",
                    fontSize: 11,
                    fontWeight: 600,
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                  }}
                >
                  {pick("편집", "Edit")} ▾
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-56 p-1">
                <EditMenuItem
                  icon={<Undo2 size={14} aria-hidden="true" />}
                  label={pick("실행 취소", "Undo")}
                  shortcut="Ctrl+Z"
                  disabled={!editMenuAvailability.canUndo}
                  onSelect={() => { agGridEditActionsRef.current?.undo(); setIsEditMenuOpen(false); }}
                />
                <EditMenuItem
                  icon={<Redo2 size={14} aria-hidden="true" />}
                  label={pick("다시 실행", "Redo")}
                  shortcut="Ctrl+Y"
                  disabled={!editMenuAvailability.canRedo}
                  onSelect={() => { agGridEditActionsRef.current?.redo(); setIsEditMenuOpen(false); }}
                />
                <div style={{ height: 1, background: "#F1F5F9", margin: "4px 0" }} />
                <EditMenuItem
                  icon={<Scissors size={14} aria-hidden="true" />}
                  label={pick("잘라내기", "Cut")}
                  shortcut="Ctrl+X"
                  disabled={!editMenuAvailability.canCut}
                  onSelect={() => { agGridEditActionsRef.current?.cut(); setIsEditMenuOpen(false); }}
                />
                <EditMenuItem
                  icon={<Copy size={14} aria-hidden="true" />}
                  label={pick("복사", "Copy")}
                  shortcut="Ctrl+C"
                  disabled={!editMenuAvailability.canCopy}
                  onSelect={() => { agGridEditActionsRef.current?.copy(); setIsEditMenuOpen(false); }}
                />
                <EditMenuItem
                  icon={<ClipboardPaste size={14} aria-hidden="true" />}
                  label={pick("붙여넣기", "Paste")}
                  shortcut="Ctrl+V"
                  disabled={!editMenuAvailability.canPaste}
                  onSelect={() => { agGridEditActionsRef.current?.paste(); setIsEditMenuOpen(false); }}
                />
                <div style={{ height: 1, background: "#F1F5F9", margin: "4px 0" }} />
                <EditMenuItem
                  icon={<Trash2 size={14} aria-hidden="true" />}
                  label={pick("삭제", "Delete")}
                  shortcut="Delete"
                  disabled={!editMenuAvailability.canDelete}
                  onSelect={() => { agGridEditActionsRef.current?.deleteSelection(); setIsEditMenuOpen(false); }}
                />
              </PopoverContent>
            </Popover>
          )}
          <Popover open={isColumnSettingsOpen} onOpenChange={handleColumnSettingsOpenChange}>
            <PopoverTrigger asChild>
              <button
                ref={columnSettingsButtonRef}
                type="button"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  height: 30,
                  boxSizing: "border-box",
                  padding: "0 10px",
                  borderRadius: 4,
                  border: "1px solid #C2BFB5",
                  cursor: "pointer",
                  color: "#1A1917",
                  background: "#fff",
                  fontSize: 11,
                  fontWeight: 600,
                  whiteSpace: "nowrap",
                  flexShrink: 0,
                }}
              >
                ⊞ {pick("컬럼", "Columns")}
                {compactMode ? (
                  <span style={{ fontSize: 9, fontWeight: 700, padding: "1px 5px", borderRadius: 8, background: "#E5EEFF", color: "#1A4FC0" }}>
                    {pick("간단히", "Compact")}
                  </span>
                ) : hiddenColumnCount > 0 ? (
                  <span style={{ fontSize: 9, fontWeight: 700, padding: "1px 5px", borderRadius: 8, background: "#FFEDED", color: "#C42020" }}>
                    {hiddenColumnCount} {pick("숨김", "hidden")}
                  </span>
                ) : null}
                {" ▾"}
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              className="dashboard-columns-popover"
              style={{
                width: "min(1100px, calc(100vw - 24px))",
                maxHeight: "min(920px, calc(100vh - 60px))",
                padding: 0,
                overflow: "auto",
                display: "grid",
                gridTemplateColumns: "minmax(280px, 0.95fr) minmax(360px, 1fr) minmax(200px, 0.65fr)",
                alignItems: "start",
              }}
            >
              {/* Header with close button */}
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "8px 14px", borderBottom: "1px solid #E2E8F0", gridColumn: "1 / -1", position: "sticky", top: 0, zIndex: 1, background: "#fff" }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: "#1E293B" }}>
                  {pick("컬럼 설정", "Columns")}
                  {columnSettingsChangeCount > 0 ? (
                    <span style={{ marginLeft: 7, color: "#2563EB", fontSize: 10 }}>
                      {pick(`${columnSettingsChangeCount}개 변경 대기`, `${columnSettingsChangeCount} pending`)}
                    </span>
                  ) : null}
                </span>
                <PopoverClose asChild>
                  <button
                    type="button"
                    aria-label="닫기"
                    style={{
                      width: 24, height: 24, display: "flex", alignItems: "center", justifyContent: "center",
                      borderRadius: 4, border: "none", background: "transparent", cursor: "pointer",
                      color: "#94A3B8", fontSize: 16, lineHeight: 1,
                    }}
                    onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = "#F1F5F9"; (e.currentTarget as HTMLButtonElement).style.color = "#475569"; }}
                    onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = "transparent"; (e.currentTarget as HTMLButtonElement).style.color = "#94A3B8"; }}
                  >
                    ✕
                  </button>
                </PopoverClose>
              </div>
              <div style={{ gridColumn: 1, gridRow: "2 / 5", minWidth: 0, maxHeight: "min(700px, calc(100vh - 200px))", overflowY: "auto" }}>
              {/* Quick Presets */}
              <div style={{ padding: "8px 14px", borderBottom: "1px solid #E2E8F0" }}>
                <div style={{ ...SETTINGS_SECTION_TITLE_STYLE, marginBottom: 6 }}>
                  {pick("빠른 컬럼 표시 설정", "Quick Column Visibility Settings")}
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  {([
                    { label: pick("전체", "All"), action: () => handleDraftPreset("all"), active: draftAllPresetActive },
                    { label: pick("핵심", "Core"), action: () => handleDraftPreset("core"), active: draftCorePresetActive },
                    { label: pick("간단히", "Compact"), action: () => handleDraftPreset("compact"), active: draftCompactPresetActive },
                  ] as { label: string; action: () => void; active: boolean }[]).map(({ label, action, active }) => (
                    <button
                      key={label}
                      type="button"
                      onClick={action}
                      style={{
                        fontSize: 12,
                        fontWeight: 600,
                        padding: "4px 12px",
                        borderRadius: 5,
                        border: active ? "1px solid #3B82F6" : "1px solid #CBD5E1",
                        cursor: "pointer",
                        background: active ? "#EFF6FF" : "#F8FAFC",
                        color: active ? "#1D4ED8" : "#475569",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {label}
                    </button>
                  ))}
                  <span
                    aria-hidden="true"
                    style={{
                      alignSelf: "center",
                      width: 1,
                      height: 22,
                      flexShrink: 0,
                      margin: "0 1px",
                      background: "#CBD5E1",
                    }}
                  />
                  <button
                    type="button"
                    onClick={handleDraftToggleContainerColumns}
                    style={{
                      flex: 1,
                      minWidth: 0,
                      fontSize: 12,
                      fontWeight: 600,
                      padding: "4px 10px",
                      borderRadius: 5,
                      border: draftAllContainerColumnsVisible ? "1px solid #3B82F6" : "1px solid #CBD5E1",
                      cursor: "pointer",
                      background: draftAllContainerColumnsVisible ? "#EFF6FF" : "#F8FAFC",
                      color: draftAllContainerColumnsVisible ? "#1D4ED8" : "#475569",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {pick("컨테이너 컬럼", "Container Columns")}
                  </button>
                </div>
              </div>

              {/* Options — placed before Column Visibility in DOM so stacked layout keeps it below Quick Preset */}
              {/* Options */}
              <div style={{ padding: "10px 14px 8px", borderBottom: "1px solid #E2E8F0" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                  <div style={{ ...SETTINGS_SECTION_TITLE_STYLE, flexShrink: 0 }}>
                    {pick("옵션", "Options")}
                  </div>
                  <label style={{ display: "flex", flex: 1, minWidth: 0, alignItems: "center", gap: 8, padding: "3px 6px", borderRadius: 4, cursor: "pointer", background: draftShowZeroSales ? "rgba(59,130,246,.06)" : "transparent", whiteSpace: "nowrap" }}>
                    <input type="checkbox" checked={draftShowZeroSales} onChange={() => setColumnSettingsDraft((current) => current ? { ...current, showZeroSales: !current.showZeroSales } : current)} style={{ width: 14, height: 14, flexShrink: 0, cursor: "pointer", accentColor: "#3B82F6" }} />
                    <span style={{ minWidth: 0, fontSize: 12, fontWeight: 500, color: draftShowZeroSales ? "#1E3A5F" : "#94A3B8" }}>{pick("판매 0인 SKU 표시", "Show Zero-Sales SKUs")}</span>
                  </label>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
                  <div ref={skuFiltersRef} style={{ marginTop: 8, padding: "8px 6px 2px", borderTop: "1px solid #E2E8F0" }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 6 }}>
                      <button
                        type="button"
                        aria-expanded={isSkuFiltersOpen}
                        onClick={() => {
                          setIsSkuFiltersOpen((open) => !open);
                          setOpenSkuFilterKey(null);
                        }}
                        style={{ ...SETTINGS_SECTION_TITLE_STYLE, flex: 1, padding: 0, border: "none", background: "transparent", cursor: "pointer", textAlign: "left" }}
                      >
                        {pick("SKU 필터", "SKU Filters")}
                      </button>
                      <button
                        type="button"
                        disabled={!draftHasSkuPartFilters}
                        onClick={() => {
                          setColumnSettingsDraft((current) => current ? { ...current, skuPartFilters: {} } : current);
                        }}
                        style={{
                          fontSize: 10,
                          padding: "2px 7px",
                          borderRadius: 4,
                          border: "1px solid #CBD5E1",
                          cursor: draftHasSkuPartFilters ? "pointer" : "default",
                          background: "#F8FAFC",
                          color: draftHasSkuPartFilters ? "#475569" : "#A8B0BA",
                        }}
                      >
                        {pick("초기화", "Reset")}
                      </button>
                      <button
                        type="button"
                        aria-label={isSkuFiltersOpen ? "Collapse SKU filters" : "Expand SKU filters"}
                        aria-expanded={isSkuFiltersOpen}
                        onClick={() => {
                          setIsSkuFiltersOpen((open) => !open);
                          setOpenSkuFilterKey(null);
                        }}
                        style={{ width: 18, height: 18, flexShrink: 0, padding: 0, border: "none", background: "transparent", color: "#64748B", cursor: "pointer", fontSize: 10, lineHeight: "18px" }}
                      >
                        {isSkuFiltersOpen ? "▼" : "▶"}
                      </button>
                    </div>
                    {isSkuFiltersOpen ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                      {activeSkuFilterCategories.map((category) => (
                      <div key={category} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        {activeSkuFilterCategories.length > 1 ? (
                          <span style={{ fontSize: 10, fontWeight: 700, color: "#94A3B8", textTransform: "uppercase", letterSpacing: .4 }}>
                            {CATEGORY_CODE_OPTIONS.find((option) => option.value === category)?.label ?? category}
                          </span>
                        ) : null}
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                      {activeSkuFilterKeysByCategory[category].map((key) => {
                        const openKey = `${category}::${key}`;
                        const selectedValues = draftActiveSkuPartFilters[category]?.[key] ?? [];
                        const optionValues = skuFilterOptions[category]?.[key] ?? [];
                        return (
                          <div key={openKey} style={{ display: "flex", flexDirection: "column", gap: 3, minWidth: 0 }}>
                            <span style={{ fontSize: 11, fontWeight: 700, color: "#64748B" }}>{skuFilterLabel(key, category)}</span>
                            <details open={openSkuFilterKey === openKey} style={{ position: "relative" }}>
                              <summary
                                title={selectedValues.length ? selectedValues.join(", ") : "All"}
                                onClick={(event) => {
                                  event.preventDefault();
                                  setOpenSkuFilterKey((current) => current === openKey ? null : openKey);
                                }}
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 6,
                                  width: "100%",
                                  minHeight: 28,
                                  boxSizing: "border-box",
                                  padding: "4px 7px",
                                  borderRadius: 5,
                                  border: "1px solid #CBD5E1",
                                  background: selectedValues.length ? "#EFF6FF" : "#F8FAFC",
                                  color: selectedValues.length ? "#1D4ED8" : "#1E293B",
                                  cursor: "pointer",
                                  fontSize: 12,
                                  fontWeight: 600,
                                  listStyle: "none",
                                  overflow: "hidden",
                                }}
                              >
                                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  {skuFilterSummary(selectedValues)}
                                </span>
                                <span style={{ flexShrink: 0, color: "#64748B", fontSize: 10 }}>▼</span>
                              </summary>
                              <div
                                style={{
                                  position: "absolute",
                                  top: "calc(100% + 4px)",
                                  left: 0,
                                  right: 0,
                                  zIndex: 4,
                                  maxHeight: 180,
                                  overflow: "auto",
                                  borderRadius: 5,
                                  border: "1px solid #CBD5E1",
                                  background: "#fff",
                                  boxShadow: "0 8px 20px rgba(15, 23, 42, .16)",
                                  padding: 5,
                                }}
                              >
                                <button
                                  type="button"
                                  disabled={!selectedValues.length}
                                  onClick={() => setColumnSettingsDraft((current) => current ? {
                                    ...current,
                                    skuPartFilters: {
                                      ...current.skuPartFilters,
                                      [category]: { ...(current.skuPartFilters[category] ?? emptySkuPartFilters()), [key]: [] },
                                    },
                                  } : current)}
                                  style={{
                                    width: "100%",
                                    marginBottom: 4,
                                    padding: "4px 6px",
                                    borderRadius: 4,
                                    border: "1px solid #E2E8F0",
                                    background: "#F8FAFC",
                                    color: selectedValues.length ? "#475569" : "#A8B0BA",
                                    cursor: selectedValues.length ? "pointer" : "default",
                                    fontSize: 11,
                                    fontWeight: 600,
                                    textAlign: "left",
                                  }}
                                >
                                  All
                                </button>
                                {optionValues.map((value) => {
                                  const checked = selectedValues.includes(value);
                                  return (
                                    <label
                                      key={value}
                                      style={{
                                        display: "flex",
                                        alignItems: "center",
                                        gap: 6,
                                        padding: "3px 5px",
                                        borderRadius: 4,
                                        cursor: "pointer",
                                        background: checked ? "rgba(59,130,246,.08)" : "transparent",
                                      }}
                                    >
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={() => handleDraftSkuPartFilterToggle(category, key, value)}
                                        style={{ width: 13, height: 13, cursor: "pointer", accentColor: "#3B82F6" }}
                                      />
                                      <span style={{ fontSize: 12, color: checked ? "#1D4ED8" : "#334155", fontWeight: checked ? 700 : 500 }}>
                                        {value}
                                      </span>
                                    </label>
                                  );
                                })}
                              </div>
                            </details>
                          </div>
                        );
                      })}
                        </div>
                      </div>
                      ))}
                    </div>
                    ) : null}
                  </div>
                  <div style={{ marginTop: 10, padding: "8px 6px 2px", borderTop: "1px solid #E2E8F0" }}>
                    <div style={{ ...SETTINGS_SECTION_TITLE_STYLE, marginBottom: 6 }}>
                      {pick("컬럼 고정", "Freeze Column")}
                    </div>
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <select
                        value={draftFreezeUntil}
                        onChange={(e) => setColumnSettingsDraft((current) => current ? { ...current, freezeUntil: e.target.value } : current)}
                        style={{ flex: 1, minWidth: 0, fontSize: 12, padding: "4px 8px", borderRadius: 5, border: "1px solid #CBD5E1", background: "#F8FAFC", color: "#1E293B", cursor: "pointer" }}
                      >
                        {draftVisColsForFreeze.map((col) => (
                          <option key={col.id} value={col.id}>
                            {col.label.replace("\n", " ")}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          setColumnSettingsDraft((current) => current ? { ...current, freezeUntil: DEFAULT_FREEZE } : current);
                        }}
                        style={{ fontSize: 11, padding: "4px 8px", borderRadius: 5, border: "1px solid #CBD5E1", cursor: "pointer", background: "#F1F5F9", color: "#64748B", whiteSpace: "nowrap" }}
                      >
                        {pick("초기화", "Reset")}
                      </button>
                    </div>
                  </div>
                  {/* Row height is an AG Grid feature (the native grid's row
                      height is baked into its own virtual-scroll arithmetic),
                      so the control is not offered on the native dashboard —
                      better absent than present and inert. */}
                  {gridMode === "ag-grid" && (
                  <div style={{ marginTop: 10, padding: "8px 6px 2px", borderTop: "1px solid #E2E8F0" }}>
                    <div style={{ ...SETTINGS_SECTION_TITLE_STYLE, marginBottom: 6 }}>
                      {pick("행 높이", "Row Height")}
                    </div>
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <DeferredFontSizeControl
                        value={rowHeight}
                        onCommit={handleRowHeightChange}
                        min={MIN_ROW_HEIGHT}
                        max={MAX_ROW_HEIGHT}
                        label={pick("행 높이", "Row height")}
                      />
                      <span style={{ fontSize: 11, color: "#64748B", flex: 1, minWidth: 0 }}>
                        {pick("px · 전체 기본값 (행별은 # 경계 드래그)", "px · default for all rows (drag a # border per row)")}
                      </span>
                      <button
                        type="button"
                        onClick={resetRowHeight}
                        style={{ fontSize: 11, padding: "4px 8px", borderRadius: 5, border: "1px solid #CBD5E1", cursor: "pointer", background: "#F1F5F9", color: "#64748B", whiteSpace: "nowrap" }}
                      >
                        {pick("초기화", "Reset")}
                      </button>
                    </div>
                  </div>
                  )}
                  <div style={{ marginTop: 8, padding: "8px 6px", borderTop: "1px solid #E2E8F0", borderBottom: "1px solid #E2E8F0" }}>
                    <div style={{ ...SETTINGS_SECTION_TITLE_STYLE, marginBottom: 6 }}>
                      {pick("컬럼 레이아웃", "Column Layout")}
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                      <button
                        type="button"
                        onClick={() => {
                          if (confirmReset("컬럼 너비", "all column widths")) resetColumnWidths();
                        }}
                        style={{ fontSize: 11, padding: "6px 8px", borderRadius: 5, border: "1px solid #CBD5E1", cursor: "pointer", background: "#F8FAFC", color: "#475569", textAlign: "center" }}
                      >
                        {pick("컬럼 너비 초기화", "Reset Column Widths")}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (confirmReset("컬럼 순서", "the column order")) resetColumnOrder();
                        }}
                        style={{ fontSize: 11, padding: "6px 8px", borderRadius: 5, border: "1px solid #CBD5E1", cursor: "pointer", background: "#F8FAFC", color: "#475569", textAlign: "center" }}
                      >
                        {pick("컬럼 순서 초기화", "Reset Column Order")}
                      </button>
                    </div>
                  </div>
                  <div style={{ marginTop: 8, padding: "0 6px 2px" }}>
                  <button
                    type="button"
                    aria-expanded={isColorSettingsOpen}
                    onClick={() => setIsColorSettingsOpen((open) => !open)}
                    style={{
                      ...SETTINGS_SECTION_TITLE_STYLE,
                      width: "100%",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "2px 0 7px",
                      border: "none",
                      background: "transparent",
                      cursor: "pointer",
                    }}
                  >
                    <span>{pick("색상 및 서식", "Colors & Formatting")}</span>
                    <span aria-hidden="true" style={{ fontSize: 10, lineHeight: 1 }}>
                      {isColorSettingsOpen ? "▼" : "▶"}
                    </span>
                  </button>
                  {isColorSettingsOpen ? (
                    <>
                  <div style={{ paddingTop: 2, display: "grid", gridTemplateColumns: "auto 1fr 1fr", gap: 6, alignItems: "center" }}>
                    <span style={{ fontSize: 10, fontWeight: 700, color: "#64748B", whiteSpace: "nowrap" }}>{pick("헤더 색상", "Header Color")}</span>
                    <button
                      type="button"
                      disabled={!selectedColorColumns.length}
                      onClick={() => {
                        if (confirmReset("선택한 컬럼 색상", "the selected column colors")) resetSelectedColumnColor();
                      }}
                      style={{ fontSize: 11, padding: "4px 8px", borderRadius: 5, border: "1px solid #CBD5E1", cursor: selectedColorColumns.length ? "pointer" : "default", background: "#F1F5F9", color: "#64748B", opacity: selectedColorColumns.length ? 1 : 0.5 }}
                    >
                      {pick("선택 초기화", "Reset Selected")}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (confirmReset("모든 컬럼 색상", "all column colors")) resetColumnColors();
                      }}
                      style={{ fontSize: 11, padding: "4px 8px", borderRadius: 5, border: "1px solid #CBD5E1", cursor: "pointer", background: "#F8FAFC", color: "#475569" }}
                    >
                      {pick("전체 초기화", "Reset All")}
                    </button>

                    <span style={{ fontSize: 10, fontWeight: 700, color: "#64748B", whiteSpace: "nowrap" }}>{pick("셀 색상", "Cell Color")}</span>
                    <button
                      type="button"
                      disabled={!selectedAgCell}
                      onClick={() => {
                        if (confirmReset("선택한 셀 색상", "the selected cell colors")) resetSelectedCellColor();
                      }}
                      style={{ fontSize: 11, padding: "4px 8px", borderRadius: 5, border: "1px solid #CBD5E1", cursor: selectedAgCell ? "pointer" : "default", background: "#F1F5F9", color: selectedAgCell ? "#64748B" : "#A8B0BA" }}
                    >
                      {pick("선택 초기화", "Reset Selected")}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (confirmReset("모든 셀 색상", "all cell colors")) resetCellColors();
                      }}
                      style={{ fontSize: 11, padding: "4px 8px", borderRadius: 5, border: "1px solid #CBD5E1", cursor: "pointer", background: "#F8FAFC", color: "#475569" }}
                    >
                      {pick("모든 셀 초기화", "Reset All Cells")}
                    </button>

                    <span style={{ fontSize: 10, fontWeight: 700, color: "#64748B", whiteSpace: "nowrap" }}>{pick("텍스트 색상", "Text Color")}</span>
                    <button
                      type="button"
                      disabled={!selectedAgCell}
                      onClick={() => {
                        if (confirmReset("선택한 셀의 텍스트 색상", "the selected cell text colors")) resetSelectedCellTextColor();
                      }}
                      style={{ fontSize: 11, padding: "4px 8px", borderRadius: 5, border: "1px solid #CBD5E1", cursor: selectedAgCell ? "pointer" : "default", background: "#F1F5F9", color: selectedAgCell ? "#64748B" : "#A8B0BA" }}
                    >
                      {pick("선택 초기화", "Reset Selected")}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (confirmReset("모든 텍스트 색상", "all text colors")) resetAllTextColors();
                      }}
                      style={{ fontSize: 11, padding: "4px 8px", borderRadius: 5, border: "1px solid #CBD5E1", cursor: "pointer", background: "#F8FAFC", color: "#475569" }}
                    >
                      {pick("전체 초기화", "Reset All")}
                    </button>
                  </div>

                  {/* Text Formatting */}
                  <div style={{ marginTop: 10 }}>
                    <div style={{ ...SETTINGS_SECTION_TITLE_STYLE, fontSize: 10, marginBottom: 6 }}>
                      {pick("텍스트 서식", "Text Formatting")}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (confirmReset("모든 텍스트 서식", "all text formatting")) resetAllTextFormatting();
                      }}
                      style={{ width: "100%", fontSize: 11, fontWeight: 600, padding: "5px 8px", borderRadius: 5, border: "1px solid #CBD5E1", cursor: "pointer", background: "#F8FAFC", color: "#334155" }}
                    >
                      {pick("모든 텍스트 서식 초기화", "Reset All Text Formatting")}
                    </button>
                  </div>
                    </>
                  ) : null}
                  </div>
                  <div style={{ marginTop: 12, padding: "10px 6px 2px", borderTop: "1px solid #E2E8F0" }}>
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <button
                          type="button"
                          style={{ width: "100%", fontSize: 12, fontWeight: 700, padding: "8px 10px", borderRadius: 5, border: "1px solid #FCA5A5", cursor: "pointer", background: "#FEF2F2", color: "#B91C1C" }}
                        >
                          {pick("모든 컬럼 설정 초기화", "Reset All Column Settings")}
                        </button>
                      </AlertDialogTrigger>
                      <AlertDialogContent size="sm">
                        <AlertDialogHeader>
                          <AlertDialogTitle>
                            {pick("모든 컬럼 설정을 초기화할까요?", "Reset all column settings?")}
                          </AlertDialogTitle>
                          <AlertDialogDescription>
                            {pick("컬럼 너비, 순서, 색상, 셀 색상 및", "Column widths, order, colors, cell colors,")}
                            <br />
                            {pick("텍스트 서식이 기본값으로 돌아갑니다.", "and text formatting will return to their defaults.")}
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>{pick("취소", "Cancel")}</AlertDialogCancel>
                          <AlertDialogAction
                            variant="destructive"
                            onClick={() => {
                              resetAllColumnSettings();
                              setIsColumnSettingsOpen(false);
                              setColumnSettingsDraft(null);
                              setOpenSkuFilterKey(null);
                            }}
                          >
                            {pick("초기화", "Reset")}
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
               </div>
              </div>
              </div>

              {/* Columns */}
              <div style={{ gridColumn: 2, gridRow: "2 / 4", padding: "10px 14px 8px", borderBottom: "1px solid #E2E8F0", maxHeight: "min(700px, calc(100vh - 200px))", overflowY: "auto" }}>
                <div style={{ ...SETTINGS_SECTION_TITLE_STYLE, marginBottom: 6 }}>
                  {pick("컬럼 표시", "Column Visibility")}
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 4, paddingRight: 4 }}>
                  {orderedColumnVisibilityRuns.map((run) => {
                    const { group, items: groupItems } = run;
                    const groupLabel = group === "custom-formulas" ? pick("사용자 계산", "Custom calculations") : columnHeaderNames[`group:${group}`]
                      ?? GROUP_LABELS[group]
                      ?? GROUP_BTN_LABELS[group]
                      ?? group;
                    const checkedCount = groupItems.filter((item) => draftColumnVis[item.id] !== false).length;
                    const allChecked = checkedCount === groupItems.length;
                    const someChecked = checkedCount > 0 && checkedCount < groupItems.length;
                    const isOpen = openColumnVisibilityGroups[group];
                    return (
                      <div key={run.key} style={{ borderRadius: 5, background: checkedCount ? "rgba(59,130,246,.04)" : "transparent" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, padding: "4px 5px" }}>
                          <button
                            type="button"
                            aria-label={isOpen ? "Collapse group" : "Expand group"}
                            onClick={() => handleToggleColumnVisibilityGroupOpen(group)}
                            style={{ width: 18, height: 18, border: "none", background: "transparent", cursor: "pointer", color: "#64748B", fontSize: 10, padding: 0, lineHeight: "18px" }}
                          >
                            {isOpen ? "▼" : "▶"}
                          </button>
                          <input
                            type="checkbox"
                            checked={allChecked}
                            ref={(node) => {
                              if (node) node.indeterminate = someChecked;
                            }}
                            onChange={() => handleDraftToggleColumnRun(groupItems.map((item) => item.id))}
                            style={{ width: 14, height: 14, cursor: "pointer", accentColor: "#3B82F6" }}
                          />
                          <button
                            type="button"
                            onClick={() => handleToggleColumnVisibilityGroupOpen(group)}
                            title={groupLabel}
                            style={{ minWidth: 0, flex: 1, border: "none", background: "transparent", cursor: "pointer", padding: 0, textAlign: "left", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 12, fontWeight: 700, color: checkedCount ? "#1E3A5F" : "#94A3B8" }}
                          >
                            {groupLabel}
                            <span style={{ marginLeft: 5, fontSize: 10, fontWeight: 700, color: "#64748B" }}>
                              {checkedCount}/{groupItems.length}
                            </span>
                          </button>
                        </div>
                        {isOpen ? (
                          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 1, padding: "0 0 4px 28px" }}>
                            {group === "custom-formulas" && <p style={{ gridColumn: "1 / -1", margin: "2px 5px", fontSize: 11, color: "#64748B" }}>{pick("계산 컬럼의 표시 여부는 여기에서 설정합니다. 수식 편집기를 닫아도 컬럼은 유지됩니다.", "Control calculation column visibility here. Columns remain visible when the formula editor is closed.")}</p>}
                            {groupItems.map((item) => {
                              const checked = draftColumnVis[item.id] !== false;
                              return (
                                <label
                                  key={item.id}
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: 6,
                                    minWidth: 0,
                                    padding: "3px 5px",
                                    borderRadius: 4,
                                    cursor: "pointer",
                                    background: checked ? "rgba(59,130,246,.06)" : "transparent",
                                  }}
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => handleDraftToggleColumn(item.id)}
                                    style={{ width: 14, height: 14, cursor: "pointer", accentColor: "#3B82F6" }}
                                  />
                                  <span
                                    title={`${groupLabel} / ${labelWithSalesWindowWeight(item.id, item.label, salesWindowWeights)}`}
                                    style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 12, fontWeight: 500, color: checked ? "#1E3A5F" : "#94A3B8" }}
                                  >
                                    {labelWithSalesWindowWeight(item.id, item.label, salesWindowWeights)}
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Column Colors + Selected Cell Color / Container Visibility */}
             {gridMode === "ag-grid" ? (
               <div style={{ display: "contents" }}>

                 {/* Container Visibility */}
                  {(() => {
                    const containerOrderIndex = new Map<string, number>();
                    effectiveColumnOrder.forEach((columnId, index) => {
                      const separator = columnId.lastIndexOf("::");
                      if (separator <= 0) return;
                      const containerName = columnId.slice(0, separator);
                      if (!containerOrderIndex.has(containerName)) containerOrderIndex.set(containerName, index);
                    });
                    const allContainers = containersWithEtaOverrides
                      .filter((c) => c.status !== "baseline")
                      .map((container, fallbackIndex) => ({ container, fallbackIndex }))
                      .sort((a, b) => {
                        const rankA = containerOrderIndex.get(a.container.name) ?? effectiveColumnOrder.length + a.fallbackIndex;
                        const rankB = containerOrderIndex.get(b.container.name) ?? effectiveColumnOrder.length + b.fallbackIndex;
                        return rankA - rankB || a.fallbackIndex - b.fallbackIndex;
                      })
                      .map(({ container }) => container);
                    if (!allContainers.length) return null;

                    const STATUS_GROUPS: { status: string; label: string; color: string; accentColor: string }[] = [
                      { status: "shipped",          label: pick("선적", "Shipped"), color: "#3B82F6", accentColor: "#3B82F6" },
                      { status: "packing_received", label: pick("최종", "Final"), color: "#F59E0B", accentColor: "#F59E0B" },
                      { status: "draft",            label: pick("초안", "Draft"),   color: "#EF4444", accentColor: "#EF4444" },
                    ];
                    const statusMetadata = new Map(STATUS_GROUPS.map((group) => [group.status, group]));
                    const query = containerNameSearch.trim().toLowerCase();
                    const matchingContainers = query ? allContainers.filter(({ name }) =>
                      name.toLowerCase().includes(query) || columnHeaderNames[`container:${name}`]?.toLowerCase().includes(query)
                    ) : allContainers;
                    const orderedContainerStatusRuns = matchingContainers.reduce<Array<{
                      key: string;
                      status: string;
                      containers: typeof allContainers;
                    }>>((runs, container) => {
                      const status = container.status;
                      if (!status || !statusMetadata.has(status)) return runs;
                      const previousRun = runs.at(-1);
                      if (previousRun && previousRun.status === status) {
                        previousRun.containers.push(container);
                      } else {
                        runs.push({
                          key: `${status}:${runs.length}`,
                          status,
                          containers: [container],
                        });
                      }
                      return runs;
                    }, []);

                    return (
                      <div style={{ gridColumn: 3, gridRow: "2 / 5", padding: "10px 14px 8px", borderBottom: "1px solid #E2E8F0", maxHeight: "min(700px, calc(100vh - 200px))", overflowY: "auto" }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
                          <div style={SETTINGS_SECTION_TITLE_STYLE}>
                            {pick("컨테이너 표시", "Container Visibility")}
                          </div>
                          <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                            <button
                              type="button"
                              title={pick("기준(현재고)을 맨 앞에 두고 나머지 컨테이너를 ETA와 이름순으로 정렬", "Place Base first, then sort containers by ETA and name")}
                              onClick={handleResetContainerOrder}
                              style={{ display: "inline-flex", alignItems: "center", gap: 3, fontSize: 10, fontWeight: 600, padding: "2px 6px", borderRadius: 4, border: "1px solid #CBD5E1", cursor: "pointer", background: "#fff", color: "#475569" }}
                            >
                              <RotateCcw size={11} aria-hidden="true" />
                              {pick("순서 초기화", "Reset Order")}
                            </button>
                            {(draftHiddenContainers.size > 0 || draftHiddenContainerColumns.size > 0) && (
                            <button
                              type="button"
                              title={pick("숨긴 컨테이너와 컨테이너 컬럼 모두 표시", "Show all hidden containers and container columns")}
                              onClick={() => setColumnSettingsDraft((current) => current ? {
                                ...current,
                                hiddenContainers: new Set(),
                                hiddenContainerColumns: new Set(),
                              } : current)}
                              style={{ fontSize: 10, padding: "2px 6px", borderRadius: 4, border: "1px solid #CBD5E1", cursor: "pointer", background: "#F1F5F9", color: "#64748B" }}
                            >
                              {pick("모두 표시", "Show All")}
                            </button>
                            )}
                          </div>
                        </div>
                        <div className="relative mb-2">
                          <Search size={13} aria-hidden="true" className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-slate-500" />
                          <input
                            type="search"
                            aria-label={pick("컨테이너 이름 검색", "Search container names")}
                            placeholder={pick("컨테이너 이름 검색", "Search container names")}
                            value={containerNameSearch}
                            onChange={(event) => setContainerNameSearch(event.target.value)}
                            className="h-8 w-full rounded border border-slate-300 bg-white pl-7 pr-2 text-xs text-slate-800 placeholder:text-slate-500 focus-visible:outline-2 focus-visible:outline-blue-600"
                          />
                        </div>
                        {/* Base container toggles */}
                        <div style={{ display: "flex", flexDirection: "column", gap: 2, marginBottom: 8 }}>
                          {[
                            { name: "Base",          label: pick("기준 (현재고)", "Base (on-hand)"), color: "#94A3B8" },
                          ].map(({ name, label, color }) => {
                            const visible = !draftHiddenBases.has(name);
                            return (
                              <label key={name} style={{ display: "flex", alignItems: "center", gap: 6, padding: "3px 5px", borderRadius: 4, cursor: "pointer", background: visible ? "rgba(59,130,246,.06)" : "transparent" }}>
                                <input
                                  type="checkbox"
                                  checked={visible}
                                  onChange={() => setColumnSettingsDraft((current) => {
                                    if (!current) return current;
                                    const next = new Set(current.hiddenBases);
                                    if (next.has(name)) next.delete(name); else next.add(name);
                                    return { ...current, hiddenBases: next };
                                  })}
                                  style={{ width: 14, height: 14, cursor: "pointer", accentColor: "#3B82F6" }}
                                />
                                <span style={{ flex: 1, fontSize: 12, fontWeight: 500, color: visible ? "#1E3A5F" : "#94A3B8" }}>{label}</span>
                                <span style={{ fontSize: 10, fontWeight: 600, color, whiteSpace: "nowrap" }}>Base</span>
                              </label>
                            );
                          })}
                        </div>
                        <div style={{ borderTop: "1px solid #E2E8F0", marginBottom: 8 }} />
                        <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingRight: 2 }}>
                          {query && orderedContainerStatusRuns.length === 0 && (
                            <p role="status" className="px-1 text-xs text-slate-500">
                              {pick("일치하는 컨테이너가 없습니다.", "No matching containers.")}
                            </p>
                          )}
                          {orderedContainerStatusRuns.map(({ key, status, containers: group }) => {
                            const { label, color, accentColor } = statusMetadata.get(status)!;
                            const allVisible  = group.every((c) => !draftHiddenContainers.has(c.name));
                            const someVisible = group.some((c)  => !draftHiddenContainers.has(c.name));
                            const isOpen = Boolean(query) || openContainerStatusGroups[status] !== false;
                            const toggleGroup = () => setColumnSettingsDraft((current) => {
                              if (!current) return current;
                              const next = new Set(current.hiddenContainers);
                              if (allVisible) group.forEach((c) => next.add(c.name));
                              else            group.forEach((c) => next.delete(c.name));
                              return { ...current, hiddenContainers: next };
                            });
                            return (
                              <div key={key}>
                                {/* Group header */}
                                <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "3px 5px", borderRadius: 4, marginBottom: 2 }}>
                                  <button
                                    type="button"
                                    disabled={Boolean(query)}
                                    aria-label={isOpen ? `Collapse ${label}` : `Expand ${label}`}
                                    aria-expanded={isOpen}
                                    onClick={() => setOpenContainerStatusGroups((previous) => ({
                                      ...previous,
                                      [status]: !isOpen,
                                    }))}
                                    style={{ width: 18, height: 18, border: "none", background: "transparent", visibility: query ? "hidden" : "visible", cursor: "pointer", color: "#64748B", fontSize: 10, padding: 0, lineHeight: "18px", flexShrink: 0 }}
                                  >
                                    {isOpen ? "▼" : "▶"}
                                  </button>
                                  <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer", minWidth: 0 }}>
                                    <input
                                      type="checkbox"
                                      checked={allVisible}
                                      ref={(el) => { if (el) el.indeterminate = !allVisible && someVisible; }}
                                      onChange={toggleGroup}
                                      style={{ width: 14, height: 14, cursor: "pointer", accentColor }}
                                    />
                                    <span style={{ fontSize: 11, fontWeight: 700, color, textTransform: "uppercase", letterSpacing: "0.05em" }}>
                                      {label} ({group.length})
                                    </span>
                                  </label>
                                </div>
                                {/* Individual containers */}
                                {isOpen ? group.map((c) => {
                                  const visible = !draftHiddenContainers.has(c.name);
                                  return (
                                    <label
                                      key={c.name}
                                      style={{
                                        display: "flex", alignItems: "center", gap: 6,
                                        padding: "3px 5px 3px 29px", borderRadius: 4, cursor: "pointer",
                                        background: visible ? "rgba(59,130,246,.06)" : "transparent",
                                      }}
                                    >
                                      <input
                                        type="checkbox"
                                        checked={visible}
                                        onChange={() => setColumnSettingsDraft((current) => {
                                          if (!current) return current;
                                          const next = new Set(current.hiddenContainers);
                                          if (next.has(c.name)) next.delete(c.name); else next.add(c.name);
                                          return { ...current, hiddenContainers: next };
                                        })}
                                        style={{ width: 13, height: 13, cursor: "pointer", accentColor: "#3B82F6" }}
                                      />
                                      <span style={{ flex: 1, fontSize: 12, fontWeight: 500, color: visible ? "#1E3A5F" : "#94A3B8", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                        {columnHeaderNames[`container:${c.name}`] ?? c.name}
                                      </span>
                                      {c.eta && (
                                        <span style={{ fontSize: 12, fontWeight: 600, color: "#64748B", whiteSpace: "nowrap", fontFamily: "ui-monospace, monospace" }}>
                                          {c.eta.slice(5)}
                                        </span>
                                      )}
                                    </label>
                                  );
                                }) : null}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}

                </div>
              ) : null}
              <div style={{ gridColumn: "1 / -1", position: "sticky", bottom: 0, zIndex: 2, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "10px 14px", borderTop: "1px solid #CBD5E1", background: "rgba(255,255,255,.98)", boxShadow: "0 -4px 12px rgba(15,23,42,.06)" }}>
                <span style={{ fontSize: 11, color: columnSettingsChangeCount > 0 ? "#1D4ED8" : "#64748B", fontWeight: columnSettingsChangeCount > 0 ? 700 : 500 }}>
                  {columnSettingsChangeCount > 0
                    ? pick(`${columnSettingsChangeCount}개 변경사항이 선택되었습니다. Apply를 눌러 적용하세요.`, `${columnSettingsChangeCount} change${columnSettingsChangeCount === 1 ? "" : "s"} selected. Click Apply to confirm.`)
                    : pick("변경사항이 없습니다.", "No pending changes.")}
                </span>
                <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
                  <button
                    type="button"
                    onClick={() => handleColumnSettingsOpenChange(false)}
                    style={{ minWidth: 78, padding: "6px 14px", borderRadius: 5, border: "1px solid #CBD5E1", background: "#fff", color: "#475569", cursor: "pointer", fontSize: 12, fontWeight: 600 }}
                  >
                    {pick("취소", "Cancel")}
                  </button>
                  <button
                    type="button"
                    disabled={columnSettingsChangeCount === 0}
                    onClick={applyColumnSettingsDraft}
                    style={{ minWidth: 86, padding: "6px 14px", borderRadius: 5, border: "1px solid", borderColor: columnSettingsChangeCount > 0 ? "#1D4ED8" : "#CBD5E1", background: columnSettingsChangeCount > 0 ? "#2563EB" : "#F1F5F9", color: columnSettingsChangeCount > 0 ? "#fff" : "#94A3B8", cursor: columnSettingsChangeCount > 0 ? "pointer" : "default", fontSize: 12, fontWeight: 700 }}
                  >
                    {pick("적용", "Apply")}
                  </button>
                </div>
              </div>
            </PopoverContent>
          </Popover>
          <TextFormatPopover
            enabled={fillPaletteEnabled}
            format={currentTextFormat}
            targetLabel={fillPaletteTargetLabel}
            onChange={handleTextFormatApply}
            onReset={handleTextFormatReset}
            fontSizeDisabled={isContainerHeaderTextTarget}
          />
          <FillColorPopover
            enabled={fillPaletteEnabled}
            currentColor={fillPaletteColor}
            targetLabel={fillPaletteTargetLabel}
            onApply={handleFillColorApply}
            onReset={handleFillColorReset}
          />
          <button
            type="button"
            title={pick("조건부 서식 규칙 편집", "Edit conditional formatting rules")}
            onClick={() => setIsConditionalFormattingOpen(true)}
            style={{ height: 30, display: "inline-flex", alignItems: "center", gap: 6, padding: "0 10px", border: "1px solid #CBD5E1", borderRadius: 5, background: isConditionalFormattingOpen ? "#EFF6FF" : "#fff", color: "#334155", cursor: "pointer", fontSize: 11, fontWeight: 650, flexShrink: 0, whiteSpace: "nowrap" }}
          >
            <WandSparkles size={15} /> {pick("조건부 서식", "Conditional formatting")}
          </button>
          </>
        )}

        <StatusBar
          rows={filteredRows}
          inline
          settingsAnchorRef={columnSettingsButtonRef}
          seasonalFactors={seasonalFactors}
          onSeasonalFactorsChange={handleSeasonalFactorsChange}
          salesWindowWeights={salesWindowWeights}
          onSalesWindowWeightsChange={handleSalesWindowWeightsChange}
          oosLostDemandWeights={oosLostDemandWeights}
          onOosLostDemandWeightsChange={handleOosLostDemandWeightsChange}
          onApplyAndSync={reload}
          gradient={gradient}
          gradientSC={gradientSC}
          onGradientChange={handleGradientChange}
          onGradientSCChange={handleGradientSCChange}
        />
        {gridMode === "ag-grid" && <div ref={setFormulaToolbarTarget} className="flex shrink-0 items-center" />}

        <div style={{ marginLeft: "auto", flexShrink: 0, display: "flex", alignItems: "center", gap: 10 }}>
          {loadError && (
            <span style={{ color: "#C42020", fontSize: 11 }}>Error: {loadError}</span>
          )}
          <span
            suppressHydrationWarning
            title={pick(
              "Synced: 통계(fc_stats) 계산 시각 · Sales: 판매 스냅샷을 Supabase에서 마지막으로 받아온 시각. 두 시각이 다르면 판매 컬럼이 Sync 시점보다 오래된 주문 데이터로 계산된 것입니다.",
              "Synced: when the stats were computed · Sales: when the sales snapshot was last pulled from Supabase. If they differ, the sales columns were computed from order data older than the Sync.",
            )}
            style={{ color: "#7A766F", fontFamily: "ui-monospace, SFMono-Regular, Consolas, monospace", fontSize: 11 }}
          >
            {data.last_sync ? `Synced ${data.last_sync.slice(0, 16).replace("T", " ")}` : "—"}
            {data.sales_synced_at && data.sales_synced_at.slice(0, 16) !== (data.last_sync ?? "").slice(0, 16)
              ? ` · Sales ${data.sales_synced_at.slice(0, 16).replace("T", " ")}`
              : ""}
          </span>
          <label style={{ display: "flex", alignItems: "center", gap: 5 }}>
            <input
              type="date"
              value={asOfDate}
              max={todayStr || undefined}
              min={data.as_of_min_date ?? undefined}
              title={pick(
                `선택한 날짜 기준으로 판매와 재고를 다시 계산합니다.${
                  data.as_of_min_date
                    ? `\n${data.as_of_min_date} 이전은 판매·재고 이력이 그 날짜를 온전히 답할 만큼 남아 있지 않아 선택할 수 없습니다.`
                    : ""
                }`,
                `Recomputes sales and stock for the chosen date.${
                  data.as_of_min_date
                    ? `\nDates before ${data.as_of_min_date} cannot be chosen — neither the sales nor the inventory history reaches far enough to answer them in full.`
                    : ""
                }`,
              )}
              onChange={(e) => setAsOfDate(e.target.value || todayStr)}
              style={{
                height: 26,
                padding: "2px 6px",
                borderRadius: 4,
                border: isHistoricalDate ? "1px solid #aac0f0" : "1px solid #C2BFB5",
                background: isHistoricalDate ? "#E5EEFF" : "#F5F4EF",
                color: isHistoricalDate ? "#1A4FC0" : "#1A1917",
                fontSize: 11,
                fontWeight: isHistoricalDate ? 600 : 400,
                cursor: "pointer",
              }}
            />
            {isHistoricalDate && (
              <button
                type="button"
                onClick={() => {
                  if (confirmReset("기준 날짜", "the date to today")) setAsOfDate(todayStr);
                }}
                title="Reset to today"
                style={{
                  fontSize: 10,
                  fontWeight: 700,
                  padding: "2px 6px",
                  borderRadius: 4,
                  border: "1px solid #aac0f0",
                  background: "#E5EEFF",
                  color: "#1A4FC0",
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                }}
              >
                Today
              </button>
            )}
            {isHistoricalDate && (
              <span
                title={data.inventory_by_warehouse
                  ? pick(
                      "판매는 이 날짜 기준으로 다시 집계됩니다.\n재고는 Workbench가 그날 끝에 기록한 창고별 재고입니다 (2026-12-02부터).\nTransit 재고, Remaining/Mistake, 컨테이너 목록·수량은 이력이 없어 현재 값 그대로입니다.",
                      "Sales are re-aggregated for this date.\nStock is Workbench's record of each warehouse at the end of that day (from 2026-12-02).\nTransit stock, remaining/mistake and the container list and quantities have no history, so they stay at today's values.",
                    )
                  : pick(
                      "판매는 이 날짜 기준으로 다시 집계됩니다.\n재고는 SKU 합계만 재현되며, 창고별 재고는 이력이 없어 —로 표시됩니다 (2026-12-02 이전).\nTransit 재고, Remaining/Mistake, 컨테이너 목록·수량은 이력이 없어 현재 값 그대로입니다.",
                      "Sales are re-aggregated for this date.\nStock is replayed as SKU totals only — per-warehouse figures have no history before 2026-12-02 and show as —.\nTransit stock, remaining/mistake and the container list and quantities have no history either, so they stay at today's values.",
                    )}
                style={{
                  fontSize: 10,
                  color: "#1A4FC0",
                  whiteSpace: "nowrap",
                  cursor: "help",
                  borderBottom: "1px dotted #aac0f0",
                }}
              >
                {data.inventory_historical
                  ? pick(
                      `재고 ${data.inventory_snapshot_date ?? asOfDate} 기준 · Transit/컨테이너는 현재값`,
                      `stock to ${data.inventory_snapshot_date ?? asOfDate} · transit + containers current`,
                    )
                  : pick("판매만 과거 기준 · 재고는 현재값", "sales only · stock is current")}
              </span>
            )}
          </label>
          <button
            type="button"
            onClick={handleExport}
            disabled={!hasData}
            style={{
              fontSize: 11,
              fontWeight: 600,
              padding: "5px 10px",
              borderRadius: 4,
              border: "1px solid #C2BFB5",
              background: "#fff",
              cursor: hasData ? "pointer" : "default",
              color: hasData ? "#1A1917" : "#A8A49E",
              whiteSpace: "nowrap",
            }}
          >
            {gridMode === "ag-grid" ? "Excel" : "CSV"}
          </button>
          <div style={{ display: "flex", borderRadius: 4, border: "1px solid #C2BFB5", overflow: "hidden" }}>
            {(["custom", "link"] as VelocityMode[]).map((m, i) => (
              <button
                key={m}
                type="button"
                onClick={() => setVelocityMode(m)}
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  padding: "5px 10px",
                  border: "none",
                  borderRight: i === 0 ? "1px solid #C2BFB5" : undefined,
                  background: velocityMode === m ? "#1A1917" : "#fff",
                  color: velocityMode === m ? "#fff" : "#1A1917",
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                }}
              >
                {m === "link" ? "Link" : "Custom"}
              </button>
            ))}
          </div>
          <SyncHistoryDialog />
          <SyncConfirmationDialog onConfirm={() => reload()}>
            <button
              type="button"
              disabled={loading}
              style={{
                fontSize: 11,
                fontWeight: 600,
                padding: "5px 12px",
                borderRadius: 4,
                border: "1px solid #C2BFB5",
                background: loading ? "#F5F4EF" : "#1A1917",
                cursor: loading ? "default" : "pointer",
                color: loading ? "#7A766F" : "#fff",
                whiteSpace: "nowrap",
              }}
            >
              {loading ? "Loading…" : "Sync"}
            </button>
          </SyncConfirmationDialog>
        </div>
      </div>

      <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden", position: "relative" }}>
        {!hasData && !loading && (
          <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12, background: "#F0EEE9", zIndex: 5 }}>
            <span style={{ fontSize: 13, color: "#7A766F" }}>Press Sync to load planning data</span>
            <SyncConfirmationDialog onConfirm={() => reload()}>
              <button
                type="button"
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  padding: "7px 20px",
                  borderRadius: 4,
                  border: "1px solid #C2BFB5",
                  background: "#1A1917",
                  cursor: "pointer",
                  color: "#fff",
                }}
              >
                Sync
              </button>
            </SyncConfirmationDialog>
          </div>
        )}
        {!hasData && loading && (
          <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", background: "#F0EEE9", zIndex: 5, fontSize: 13, color: "#7A766F" }}>
            Loading…
          </div>
        )}
        {hasData && (isCategoryLoading || isCategoryPending) && (
          <div
            style={{
              position: "absolute",
              inset: 0,
              zIndex: 6,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              background: "rgba(240,238,233,0.52)",
              backdropFilter: "blur(1px)",
              pointerEvents: "auto",
            }}
          >
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                padding: "9px 14px",
                borderRadius: 4,
                border: "1px solid #C2BFB5",
                background: "rgba(255,255,255,0.96)",
                boxShadow: "0 8px 24px rgba(26,25,23,0.16)",
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              <span
                style={{
                  width: 12,
                  height: 12,
                  borderRadius: "50%",
                  border: "2px solid #C2BFB5",
                  borderTopColor: "#1A1917",
                  animation: "dashboard-spin 0.8s linear infinite",
                }}
              />
              <span
                style={{
              color: "#5A5750",
                }}
              >
                Loading...
              </span>
            </div>
          </div>
        )}
        {permissionsReady && !canEditDemandPlanning ? (
          <div className="flex shrink-0 items-center justify-center border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800">
            {pick(
              "읽기 전용: 수요 계획 수정 권한이 없어 CBM, ETA, 컨테이너 수량, 메모 및 자동 발주 저장이 비활성화되었습니다.",
              "Read only: Demand Planning edit permission is required to update CBM, ETA, container quantities, notes, or automatic orders.",
            )}
          </div>
        ) : activeScenario && !activeScenario.can_edit ? (
          <div className="flex shrink-0 items-center justify-center border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800">
            {pick(
              `"${activeScenario.name}" 탭은 수정 잠금 상태입니다. 잠근 사람이나 탭 소유자만 수정할 수 있습니다.`,
              `The "${activeScenario.name}" tab is locked for editing. Only whoever locked it or the tab owner can change it.`,
            )}
          </div>
        ) : null}
        {activeScenarioId === null && liveFormulaError && (
          <div role="alert" className="flex shrink-0 items-center gap-3 border-b border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900">
            <span>{pick("공용 수식을 저장하지 못했습니다.", "Could not save shared formulas.")} {liveFormulaError} {pick("입력한 수식은 이 페이지에 남아 있습니다. 새로 고치기 전에 다시 저장하세요.", "Your edits are still on this page. Retry before reloading.")}</span>
            <button type="button" className="shrink-0 font-semibold underline" disabled={!canEditActiveTab || !dbPrefsLoaded || scenarioBusy}
              onClick={() => handleFormulaConfigChange(formulaConfig)}>{pick("다시 저장", "Retry save")}</button>
          </div>
        )}
        {gridMode === "ag-grid" ? <AgDemandPlanningGrid
          formulaToolbarTarget={formulaToolbarTarget}
          formulaConfig={formulaConfig}
          onFormulaConfigChange={handleFormulaConfigChange}
          formulaEditingEnabled={canEditActiveTab && dbPrefsLoaded && !scenarioBusy}
          data={gridData}
          loading={loading}
          categoryFilter={categoryFilter}
          salesStatusFilter={salesStatusFilter}
          floorMatTypeFilter={floorMatTypeFilter}
          urgencyFilter={urgencyFilter}
          search={search}
          skuPartFilters={activeSkuPartFilters}
          onFilteredRowsChange={setFilteredRows}
          onLoadContainerDetails={loadContainerDetails}
          containerDetailsLoading={containerDetailsLoading}
          containerDetailsLoaded={containerDetailsLoaded}
          groupVis={groupVis}
          columnVis={columnVis}
          compactMode={compactMode}
          showMistake={showMistake}
          showZeroSales={showZeroSales}
          freezeUntil={freezeUntil}
          columnWidths={columnWidths}
          columnWidthsRef={columnWidthsRef}
          onColumnWidthsChange={handleColumnWidthsChange}
          columnFilterMenuSize={columnFilterMenuSize}
          rowHeight={rowHeight}
          rowHeights={rowHeights}
          headerHeight={headerHeight}
          onHeaderHeightChange={handleHeaderHeightChange}
          onRowHeightsChange={handleRowHeightsChange}
          columnFilters={columnFilters}
          onColumnFiltersChange={setColumnFilters}
          sort={gridSort}
          onSortChange={handleSortChange}
          onColumnFilterCountChange={setColumnFilterCount}
          onColumnFilterMenuSizeChange={handleColumnFilterMenuSizeChange}
          columnOrder={effectiveColumnOrder}
          onColumnOrderChange={handleColumnOrderChange}
          onColumnDisplayOrderChange={handleColumnDisplayOrderChange}
          pinnedContainerColumns={pinnedContainerColumns}
          onPinnedContainerColumnsChange={handlePinnedContainerColumnsChange}
          onContainerEtaChange={handleContainerEtaChange}
          seasonalFactors={seasonalFactors}
          gradient={gradient}
          gradientSC={gradientSC}
          columnColors={columnColors}
          cellColors={cellColors}
          columnTextFormats={columnTextFormats}
          cellTextFormats={cellTextFormats}
          conditionalFormatRules={conditionalFormatPreviewRules ?? conditionalFormatRules}
          onFormatHistoryRecorderReady={handleFormatHistoryRecorderReady}
          onApplyFormatHistoryChanges={applyFormatHistoryChanges}
          onViewHistoryRecorderReady={handleViewHistoryRecorderReady}
          onApplyViewStatePatch={applyViewStatePatch}
          skuCellNotes={skuCellNotes}
          onSkuCellNoteChange={canEditActiveTabSkuNotes ? handleSkuCellNoteChange : undefined}
          skuWorkNotes={skuWorkNotes}
          skuWorkNotes2={skuWorkNotes2}
          skuWorkNotes3={skuWorkNotes3}
          onSkuWorkNoteChange={canEditActiveTabSkuNotes ? handleSkuWorkNoteChange : undefined}
          canEditSkuNotes={canEditActiveTabSkuNotes}
          canEditPlanning={canEditActiveTab}
          canCreatePlanning={canCreateDemandPlanning && canEditActiveTab}
          scenario={gridScenario}
          scenarioOverlay={scenarioOverlay}
          selectedColumnIds={selectedColorColumns}
          onColumnHeaderSelect={handleGridColumnSelect}
          selectedFullColumnIds={selectedFullColumnIds}
          onFullColumnSelect={handleFullColumnSelect}
          columnHeaderNames={columnHeaderNames}
          onColumnHeaderRename={handleGridColumnRename}
          onAgCellSelected={handleAgCellSelected}
          onCellSelectionChange={handleCellSelectionChange}
          onExportReady={handleAgGridExportReady}
          onEditActionsReady={handleAgGridEditActionsReady}
          hiddenContainers={hiddenContainers}
          hiddenBases={hiddenBases}
          hiddenContainerColumns={hiddenContainerColumns}
          salesWindowWeights={salesWindowWeights}
          onHideColumn={handleToggleColumn}
          onHideColumns={handleHideColumns}
          onHideContainer={handleHideContainer}
          onToggleContainerColumns={handleToggleContainerColumns}
        /> : <DemandPlanningGrid
          data={gridData}
          loading={loading}
          categoryFilter={categoryFilter}
          salesStatusFilter={salesStatusFilter}
          floorMatTypeFilter={floorMatTypeFilter}
          urgencyFilter={urgencyFilter}
          search={search}
          skuPartFilters={activeSkuPartFilters}
          onFilteredRowsChange={setFilteredRows}
          onLoadContainerDetails={loadContainerDetails}
          containerDetailsLoading={containerDetailsLoading}
          containerDetailsLoaded={containerDetailsLoaded}
          groupVis={groupVis}
          columnVis={columnVis}
          compactMode={compactMode}
          showMistake={showMistake}
          showZeroSales={showZeroSales}
          freezeUntil={freezeUntil}
          columnWidths={columnWidths}
          columnWidthsRef={columnWidthsRef}
          onColumnWidthsChange={handleColumnWidthsChange}
          seasonalFactors={seasonalFactors}
          columnColors={columnColors}
          cellColors={cellColors}
          columnTextFormats={columnTextFormats}
          cellTextFormats={cellTextFormats}
          conditionalFormatRules={conditionalFormatPreviewRules ?? conditionalFormatRules}
          skuCellNotes={skuCellNotes}
          onSkuCellNoteChange={canEditSkuNotes ? handleSkuCellNoteChange : undefined}
          canEditSkuNotes={canEditSkuNotes}
          selectedCellKeys={selectedCellKeys}
        />}
        <ScenarioTabBar
          scenarios={scenarios}
          activeId={activeScenarioId}
          busy={scenarioBusy}
          canEditPlanning={canEditDemandPlanning}
          canCreatePlanning={canCreateDemandPlanning}
          onSelect={handleSelectTab}
          onDuplicate={(id) => { void handleDuplicateTab(id); }}
          onRename={(id, name) => { void handleRenameTab(id, name); }}
          onToggleShared={(scenario) => { void handleToggleShared(scenario); }}
          onToggleLock={(scenario) => { void handleToggleLock(scenario); }}
          onDelete={(scenario) => { void handleDeleteTab(scenario); }}
          onApplyToLive={(scenario) => { void handleApplyToLive(scenario); }}
          onReorder={(orderedIds) => { void handleReorderTabs(orderedIds); }}
        />
      </div>
      {applyDialog && (
        <ApplyToLiveDialog
          scenarioName={applyDialog.scenario.name}
          diff={applyDialog.diff}
          onCancel={() => setApplyDialog(null)}
          onConfirm={(selection) => { void confirmApplyToLive(selection); }}
        />
      )}
      {isConditionalFormattingOpen && <ConditionalFormattingPanel
        open={isConditionalFormattingOpen}
        rules={conditionalFormatRules}
        currentRange={conditionalFormatRange}
        sourceColumns={[
          ...columnVisibilityItems.filter((column) => column.kind !== "container").map((column) => ({
            id: column.id, label: columnHeaderNames[column.id] ?? column.label,
          })),
          ...gridData.containers.flatMap((container) => CON_SUBCOLS.map((column) => ({
            id: `${container.name}::${column.id}`,
            label: `${container.name} / ${columnHeaderNames[`con:${column.id}`] ?? column.label.replace(/\n/g, " ")}`,
          }))),
        ]}
        defaultFillColor={conditionalFormatDefaultFillColor}
        onChange={handleConditionalFormatRulesChange}
        onPreview={setConditionalFormatPreviewRules}
        onClose={() => setIsConditionalFormattingOpen(false)}
      />}
    </div>
  );
}
