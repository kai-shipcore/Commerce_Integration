// Saves one DP container to Workbench through Workbench's container API
// (`POST/PATCH /api/v1/inbound-containers`, `update-status`, `archive`).
//
// Planning team, 2026-12-18: Workbench is the only place a container is
// written, and DP's container tables are a copy to read. Every container
// save in DP (`saveContainer` in `src/lib/container-planning/service.ts`)
// comes here before DP's own transaction, drafts included.
//
// What is sent is what the save changed, not the whole container. The save
// gives the container as it was (`before`) and as the change leaves it
// (`after`); a field is sent when those differ and Workbench holds something
// else. So an edit made in Workbench to anything this save did not touch is
// kept: a stop staff added, a time they recorded, a quantity of another SKU.
// The first save of a container that has no Workbench id yet (or whose id
// Workbench no longer knows) sends every field DP keeps, once, to link it.
//
// The item list goes out whole, as Workbench takes it: the list Workbench
// holds now, with this save's SKUs changed in it. Every write carries the
// `updatedAt` read just before it, so a change made in Workbench between the
// read and the write answers 409 and the save is tried once more on a fresh
// read.
//
// Not sent: received quantities (Workbench's own), each line's CBM (DP keeps
// its copy of the SKU's CBM), the factory, loading and confirmed dates, SKU
// memos, product types, the packing list. Workbench has nowhere for them.

import {
  WorkbenchApiError,
  workbenchConfig,
  workbenchRequest,
  type WorkbenchConfig,
} from "@/lib/workbench/client";
import { ConflictError, ServiceUnavailableError, ValidationError } from "@/lib/errors";
import { workbenchStatusForFinal } from "@/lib/planning/workbench-container-status";
import type { PushableContainerRow } from "@/lib/workbench-container-push/repository";
import {
  cachedPortLocationId,
  cachedWarehouses,
  findWarehouseTarget,
  type WarehouseTarget,
} from "@/lib/workbench-container-push/service";

/**
 * The Workbench status each DP status is saved as. Final is Purchase Order
 * Sent (Taeho, 2026-12-28; Loaded until then), and only for a container
 * Workbench still holds in Draft: see `workbenchStatusForFinal`.
 */
export const WORKBENCH_STATUS_FOR_DP = {
  draft: "DRAFT",
  packing_received: "PURCHASE_ORDER_SENT",
  shipped: "IN_TRANSIT",
  complete: "ARRIVED",
} as const;

/** Workbench's statuses in their order; CANCELLED stands outside it. */
const STATUS_ORDER = [
  "DRAFT",
  "PURCHASE_ORDER_SENT",
  "CONTAINER_LIST_SENT",
  "PACKING_LIST_CONFIRMED",
  "CARGO_LOADED",
  "IN_TRANSIT",
  "ARRIVED",
  "RECEIVING",
  "RECEIVED",
] as const;

const REQUEST_TIMEOUT_MS = 20_000;
const ITEM_PAGE_SIZE = 100;
const MAX_ITEMS = 500;
const SEARCH_PAGE_SIZE = 100;
/** Code Workbench answers a stale `expectedUpdatedAt` with; a number clash (34016) is not retried. */
const STALE_CODE = 34017;
const SINGLE_REJECTION_PREFIX = /^Inbound container rejected; nothing was saved:\s*/;

type WorkbenchStop = {
  place: { kind: string; id: string; name: string };
  estimatedArrival: string | null;
};

export type WorkbenchContainer = {
  id: string;
  containerNumber: string;
  status: string;
  warehouse: { id: string; name: string };
  /** Stops in order; the last one is always the warehouse's. */
  route: WorkbenchStop[];
  capacityCbm: number | string | null;
  note: string | null;
  calendarColor: string | null;
  archivedAt: string | null;
  updatedAt: string;
};

type WorkbenchItem = {
  masterProduct: { sku: string };
  loadedQuantity: number;
};

type ItemInput = { sku: string; loadedQuantity: number };

/** `sent`: Workbench has the change; DP records the link. `not_sent`: the container cannot be saved there as it is, and why. */
export type WorkbenchWriteResult =
  | {
      status: "sent";
      workbenchContainerId: string;
      /** Workbench's `updatedAt` after the save; null when it held changes DP has not read, so the next pull reads them. */
      updatedAt: string | null;
      /** Workbench's own status after the save. */
      workbenchStatus: string;
    }
  | { status: "not_sent"; reason: string };

function statusRank(status: string): number {
  const rank = STATUS_ORDER.indexOf(status as (typeof STATUS_ORDER)[number]);
  return rank === -1 ? Number.POSITIVE_INFINITY : rank;
}

/** A Workbench stop time as DP keeps it: the day alone. */
function day(value: string | null | undefined): string | null {
  return value ? value.slice(0, 10) : null;
}

function capacityOf(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number * 1000) / 1000 : null;
}

function noteOf(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, 2000) : null;
}

function colorOf(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && /^#[0-9A-Fa-f]{6}$/.test(trimmed) ? trimmed.toUpperCase() : null;
}

/** Quantity per SKU, case ignored as Workbench matches SKUs; repeated lines added up. */
export function quantitiesBySku(items: { sku: string; qty: number }[]): Map<string, { sku: string; qty: number }> {
  const bySku = new Map<string, { sku: string; qty: number }>();
  for (const item of items) {
    const sku = item.sku?.trim();
    if (!sku || !Number.isInteger(item.qty) || item.qty <= 0) continue;
    const key = sku.toLowerCase();
    const existing = bySku.get(key);
    if (existing) existing.qty += item.qty;
    else bySku.set(key, { sku, qty: item.qty });
  }
  return bySku;
}

/**
 * The item list to send: what Workbench holds, with the SKUs whose quantity
 * this save changed set to their new quantity (left out at 0). With no
 * `before`, DP's list as a whole. Null when the result is what Workbench holds.
 */
export function itemListToSend(
  workbenchItems: WorkbenchItem[],
  before: PushableContainerRow["items"] | null,
  after: PushableContainerRow["items"],
): ItemInput[] | null {
  const held = new Map<string, ItemInput>();
  for (const item of workbenchItems) {
    held.set(item.masterProduct.sku.toLowerCase(), { sku: item.masterProduct.sku, loadedQuantity: item.loadedQuantity });
  }
  const afterBySku = quantitiesBySku(after);

  const next = new Map(held);
  if (before === null) {
    next.clear();
    for (const [key, { sku, qty }] of afterBySku) next.set(key, { sku: held.get(key)?.sku ?? sku, loadedQuantity: qty });
  } else {
    const beforeBySku = quantitiesBySku(before);
    for (const key of new Set([...beforeBySku.keys(), ...afterBySku.keys()])) {
      const was = beforeBySku.get(key)?.qty ?? 0;
      const now = afterBySku.get(key);
      if ((now?.qty ?? 0) === was) continue;
      if (now) next.set(key, { sku: held.get(key)?.sku ?? now.sku, loadedQuantity: now.qty });
      else next.delete(key);
    }
  }

  const unchanged =
    next.size === held.size &&
    [...next].every(([key, item]) => held.get(key)?.loadedQuantity === item.loadedQuantity);
  return unchanged ? null : [...next.values()];
}

function rejectionText(error: WorkbenchApiError): string {
  const text = (error.apiMessage ?? error.message).replace(SINGLE_REJECTION_PREFIX, "").trim();
  return text.replace(/[.\s]+$/, "");
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500);
}

async function getContainer(config: WorkbenchConfig, id: string): Promise<WorkbenchContainer | null> {
  try {
    const { data } = await workbenchRequest<WorkbenchContainer>(config, "GET", `/api/v1/inbound-containers/${encodeURIComponent(id)}`, {
      timeoutMs: REQUEST_TIMEOUT_MS,
    });
    return data;
  } catch (error) {
    // A removed container, or an id from another Workbench (staging vs production).
    if (error instanceof WorkbenchApiError && (error.status === 404 || error.status === 400)) return null;
    throw error;
  }
}

/** The container with exactly this number, archived ones included: numbers stay taken in Workbench. */
async function findByNumber(config: WorkbenchConfig, containerNumber: string): Promise<WorkbenchContainer | null> {
  const wanted = containerNumber.trim();
  const { data } = await workbenchRequest<WorkbenchContainer[]>(config, "GET", "/api/v1/inbound-containers", {
    query: { search: wanted, includeArchived: "true", pageSize: SEARCH_PAGE_SIZE },
    timeoutMs: REQUEST_TIMEOUT_MS,
  });
  return data.find((container) => container.containerNumber === wanted) ?? null;
}

async function readItems(config: WorkbenchConfig, id: string): Promise<WorkbenchItem[]> {
  const items: WorkbenchItem[] = [];
  for (let page = 1; ; page += 1) {
    const { data, meta } = await workbenchRequest<WorkbenchItem[]>(
      config,
      "GET",
      `/api/v1/inbound-containers/${encodeURIComponent(id)}/items`,
      { query: { page, pageSize: ITEM_PAGE_SIZE }, timeoutMs: REQUEST_TIMEOUT_MS },
    );
    items.push(...data);
    const total = (meta as { pagination?: { total?: number } } | undefined)?.pagination?.total ?? 0;
    if (data.length < ITEM_PAGE_SIZE || page * ITEM_PAGE_SIZE >= total) return items;
  }
}

function post(config: WorkbenchConfig, path: string, body: unknown) {
  return workbenchRequest<WorkbenchContainer>(config, "POST", path, { body, timeoutMs: REQUEST_TIMEOUT_MS }).then((r) => r.data);
}

function patch(config: WorkbenchConfig, id: string, body: unknown) {
  return workbenchRequest<WorkbenchContainer>(config, "PATCH", `/api/v1/inbound-containers/${encodeURIComponent(id)}`, {
    body,
    timeoutMs: REQUEST_TIMEOUT_MS,
  }).then((r) => r.data);
}

async function resolveWarehouse(config: WorkbenchConfig, row: PushableContainerRow): Promise<WarehouseTarget | null> {
  if (!row.dest_warehouse?.trim()) return null;
  // The warehouse may have been added, or given its time zone, since the list was read.
  return (
    findWarehouseTarget(row, await cachedWarehouses(config, null, false)) ??
    findWarehouseTarget(row, await cachedWarehouses(config, null, true))
  );
}

class NotSent extends Error {}

/** One try: read Workbench, then write what the save changed. */
async function attempt(
  config: WorkbenchConfig,
  before: PushableContainerRow | null,
  after: PushableContainerRow,
  createIfMissing: boolean,
): Promise<WorkbenchWriteResult> {
  const number = after.container_number.trim();
  if (after.status === "cancelled") {
    throw new ValidationError(`Container ${number} is cancelled in Workbench and cannot be changed. Nothing was saved.`);
  }
  let target: string = WORKBENCH_STATUS_FOR_DP[after.status as keyof typeof WORKBENCH_STATUS_FOR_DP];
  if (!target) throw new NotSent(`status ${after.status} is not saved to Workbench`);

  let container = after.workbench_container_id ? await getContainer(config, after.workbench_container_id) : null;
  // Not linked yet: everything DP keeps is sent once, as this save leaves it.
  const linking = container === null;
  if (!container) {
    container = await findByNumber(config, (before ?? after).container_number);
    if (!container && before && before.container_number.trim() !== number) container = await findByNumber(config, number);
  }

  if (container?.status === "CANCELLED") {
    throw new ValidationError(`Container ${number} is cancelled in Workbench and cannot be changed. Nothing was saved.`);
  }
  // DP's copy is Workbench's as of the last save or read only when nothing changed there since.
  const caughtUp = !linking && container !== null && Boolean(before?.workbench_updated_at) &&
    Date.parse(container.updatedAt) === Date.parse(before!.workbench_updated_at!);

  const warehouse = await resolveWarehouse(config, after);
  const destination = after.dest_warehouse?.trim();

  if (!container) {
    if (!createIfMissing) throw new NotSent("not in Workbench");
    if (!destination) throw new NotSent("no destination warehouse");
    if (!warehouse) throw new NotSent(`warehouse ${destination} not found in Workbench`);
    const items = [...quantitiesBySku(after.items).values()].map(({ sku, qty }) => ({ sku, loadedQuantity: qty }));
    if (items.length > MAX_ITEMS) throw new NotSent(`more than ${MAX_ITEMS} SKUs in one container`);
    container = await post(config, "/api/v1/inbound-containers", {
      containerNumber: number,
      warehouseId: warehouse.id,
      capacityCbm: capacityOf(after.cbm_capacity),
      note: noteOf(after.note),
      calendarColor: colorOf(after.calendar_color),
      items,
    });
  } else if (container.archivedAt) {
    // A draft deleted here, and a container of the same number made again.
    container = await post(config, `/api/v1/inbound-containers/${encodeURIComponent(container.id)}/unarchive`, {
      expectedUpdatedAt: container.updatedAt,
    });
  }

  const was = linking ? null : before;
  const changed = <K extends keyof PushableContainerRow>(key: K) =>
    was === null || JSON.stringify(was[key]) !== JSON.stringify(after[key]);

  const body: Record<string, unknown> = {};
  if (changed("container_number") && container.containerNumber !== number) body.containerNumber = number;
  if (changed("dest_warehouse") && warehouse && container.warehouse.id !== warehouse.id) body.warehouseId = warehouse.id;
  if (changed("cbm_capacity") && capacityOf(container.capacityCbm) !== capacityOf(after.cbm_capacity)) {
    body.capacityCbm = capacityOf(after.cbm_capacity);
  }
  if (changed("note") && noteOf(container.note) !== noteOf(after.note)) body.note = noteOf(after.note);
  if (changed("calendar_color") && colorOf(container.calendarColor) !== colorOf(after.calendar_color)) {
    body.calendarColor = colorOf(after.calendar_color);
  }

  if (changed("items")) {
    const items = itemListToSend(await readItems(config, container.id), was?.items ?? null, after.items);
    if (items && items.length > MAX_ITEMS) throw new NotSent(`more than ${MAX_ITEMS} SKUs in one container`);
    if (items) body.items = items;
  }

  if (changed("eta_date") || changed("eta_lax_lgb_date")) {
    const route = await routeToSend(config, container, after, warehouse);
    if (route) body.route = route;
  }

  const statusChanged = was === null || was.status !== after.status;
  let moveStatus = statusChanged && container.status !== target;
  if (after.status === "packing_received") {
    // Final is four statuses in Workbench. One of them already there is kept:
    // staff moved the container on, and DP's Final says nothing more exact.
    const finalStatus = workbenchStatusForFinal(container.status);
    if (finalStatus) target = finalStatus;
    else moveStatus = false;
  }
  const targetRank = statusRank(target);
  const currentRank = statusRank(container.status);
  if (moveStatus && target === "ARRIVED" && (container.status === "RECEIVING" || container.status === "RECEIVED")) {
    moveStatus = false; // Workbench is already past it.
  }
  if (moveStatus && target === "DRAFT") {
    // Workbench never takes a container back to Draft. Refused only when this
    // save is what set it back; a draft Workbench has moved on is left there.
    if (was !== null) {
      throw new ValidationError(
        `Workbench does not take container ${number} back to Draft. Nothing was saved. Set it to Final instead, or cancel it in Workbench.`,
      );
    }
    moveStatus = false;
  }

  const setStatus = async () => {
    container = await post(config, `/api/v1/inbound-containers/${encodeURIComponent(container!.id)}/update-status`, {
      status: target,
      expectedUpdatedAt: container!.updatedAt,
    });
  };

  // Back first, then the change: items are fixed from IN_TRANSIT on, so a
  // container set back to Final takes its new quantities after the move.
  // Forward the other way round: leaving Draft needs the items already there.
  const backward = moveStatus && targetRank < currentRank;
  if (backward) await setStatus();
  if (Object.keys(body).length > 0) {
    container = await patch(config, container.id, { ...body, expectedUpdatedAt: container.updatedAt });
  }
  if (moveStatus && !backward) await setStatus();

  return {
    status: "sent",
    workbenchContainerId: container.id,
    updatedAt: caughtUp ? container.updatedAt : null,
    workbenchStatus: container.status,
  };
}

/**
 * The route with DP's two dates set on it: the LA / Long Beach stop's arrival
 * and the warehouse's. Every other stop is sent by location alone, which keeps
 * its times. Null when Workbench already has both days.
 */
async function routeToSend(
  config: WorkbenchConfig,
  container: WorkbenchContainer,
  after: PushableContainerRow,
  warehouse: WarehouseTarget | null,
): Promise<Record<string, unknown> | null> {
  const stops = container.route.slice(0, -1);
  const warehouseStop = container.route[container.route.length - 1];
  const sendStops: Record<string, unknown>[] = stops.map((stop) => ({ routeLocationId: stop.place.id }));
  let changed = false;

  const portDay = after.eta_lax_lgb_date;
  const portId = portDay || stops.length > 0 ? await cachedPortLocationId(config, null) : null;
  const portIndex = stops.findIndex((stop) => stop.place.id === portId);
  if (portIndex >= 0) {
    if (day(stops[portIndex].estimatedArrival) !== portDay) {
      sendStops[portIndex].estimatedArrival = portDay;
      changed = true;
    }
  } else if (portDay && portId) {
    sendStops.push({ routeLocationId: portId, estimatedArrival: portDay });
    changed = true;
  }

  let sendWarehouseStop: Record<string, unknown> | undefined;
  if (day(warehouseStop?.estimatedArrival) !== after.eta_date) {
    // Workbench reads the warehouse stop in the warehouse's own time zone and takes no time without one.
    if (after.eta_date && warehouse && !warehouse.timeZone) {
      throw new NotSent(`warehouse ${after.dest_warehouse?.trim()} has no time zone in Workbench`);
    }
    sendWarehouseStop = { estimatedArrival: after.eta_date };
    changed = true;
  }

  if (!changed) return null;
  return { stops: sendStops, ...(sendWarehouseStop ? { warehouseStop: sendWarehouseStop } : {}) };
}

export const WorkbenchContainerWriter = {
  /** false when `WORKBENCH_API_URL` or `WORKBENCH_API_KEY` is unset. */
  isConfigured(): boolean {
    return workbenchConfig() !== null;
  },

  /**
   * Saves to Workbench what this save changes in one container. `before` is
   * the container as DP has it (null for a new one), `after` as the save
   * leaves it.
   *
   * Throws `ValidationError` when Workbench refuses the change (with its
   * reasons), `ConflictError` when it keeps changing under the save, and
   * `ServiceUnavailableError` when it cannot be reached. Nothing is saved in
   * DP then. `not_sent` is a container that cannot be saved there as it is
   * (no destination, say); DP saves it and the screen warns.
   */
  async save(
    before: PushableContainerRow | null,
    after: PushableContainerRow,
    options: { createIfMissing?: boolean } = {},
  ): Promise<WorkbenchWriteResult> {
    const config = workbenchConfig();
    if (!config) return { status: "not_sent", reason: "Workbench is not configured" };
    const number = after.container_number.trim();

    for (let tries = 1; ; tries += 1) {
      try {
        return await attempt(config, before, after, options.createIfMissing ?? true);
      } catch (error) {
        if (error instanceof NotSent) return { status: "not_sent", reason: error.message };
        if (error instanceof ValidationError) throw error;
        if (error instanceof WorkbenchApiError) {
          if (error.status === 409 && error.code === STALE_CODE && tries < 2) continue;
          if (error.status === 409 && error.code === STALE_CODE) {
            throw new ConflictError(`Container ${number} is being changed in Workbench right now. Nothing was saved; try again.`);
          }
          if (error.status === 409 || error.status === 422) {
            throw new ValidationError(`Workbench did not accept container ${number}: ${rejectionText(error)}. Nothing was saved.`);
          }
        }
        throw new ServiceUnavailableError(
          `Container ${number} could not be saved to Workbench, so nothing was saved: ${errorText(error)}`,
        );
      }
    }
  },

  /**
   * One-off (Taeho, 2026-12-28): a Final container DP saved as Loaded before
   * Final became Purchase Order Sent is set to Purchase Order Sent. Only one
   * Workbench still holds as Loaded is moved; with `dryRun` nothing is.
   */
  async loadedToPurchaseOrderSent(
    row: PushableContainerRow,
    dryRun: boolean,
  ): Promise<{ status: "moved" | "would_move"; updatedAt: string; workbenchStatus: string } | { status: "not_sent"; reason: string }> {
    const config = workbenchConfig();
    if (!config) return { status: "not_sent", reason: "Workbench is not configured" };
    if (!row.workbench_container_id) return { status: "not_sent", reason: "not in Workbench" };
    const container = await getContainer(config, row.workbench_container_id);
    if (!container) return { status: "not_sent", reason: "not in Workbench" };
    if (container.status !== "CARGO_LOADED") return { status: "not_sent", reason: `${container.status} in Workbench` };
    if (dryRun) return { status: "would_move", updatedAt: container.updatedAt, workbenchStatus: container.status };
    try {
      const moved: WorkbenchContainer = await post(
        config,
        `/api/v1/inbound-containers/${encodeURIComponent(container.id)}/update-status`,
        { status: "PURCHASE_ORDER_SENT", expectedUpdatedAt: container.updatedAt },
      );
      return { status: "moved", updatedAt: moved.updatedAt, workbenchStatus: moved.status };
    } catch (error) {
      return { status: "not_sent", reason: errorText(error) };
    }
  },

  /**
   * A container deleted in DP. A draft is archived in Workbench (it keeps its
   * number there, and making a container of that number again brings it
   * back). Workbench deletes nothing, so a container past Draft stays as it
   * is, and the reason comes back to be shown.
   */
  async remove(row: PushableContainerRow): Promise<{ status: "removed" } | { status: "not_sent"; reason: string }> {
    const config = workbenchConfig();
    if (!config) return { status: "removed" };
    try {
      const container = row.workbench_container_id
        ? await getContainer(config, row.workbench_container_id)
        : await findByNumber(config, row.container_number);
      if (!container || container.archivedAt) return { status: "removed" };
      if (container.status !== "DRAFT") {
        return {
          status: "not_sent",
          reason: `Workbench keeps container ${container.containerNumber} (${container.status})`,
        };
      }
      await post(config, `/api/v1/inbound-containers/${encodeURIComponent(container.id)}/archive`, {
        expectedUpdatedAt: container.updatedAt,
      });
      return { status: "removed" };
    } catch (error) {
      throw new ServiceUnavailableError(
        `Container ${row.container_number.trim()} could not be archived in Workbench, so nothing was deleted: ${errorText(error)}`,
      );
    }
  },
};
