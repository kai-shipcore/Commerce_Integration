// Reads containers back from Workbench into DP's copy (planning team,
// 2026-12-18).
//
// Workbench is where a container is written; DP's container tables are a
// copy that every DP screen and calculation reads. A save made in DP goes to
// Workbench first and records the `updatedAt` Workbench answered
// (`fc_containers.workbench_updated_at`). A change made in Workbench by staff
// is brought here by this pull: every Workbench container whose `updatedAt`
// differs from the one DP recorded is read, and DP's copy is set to it.
//
// - Containers made in Workbench are added here once they are past Draft,
//   with nothing in the fields DP keeps for itself (factory, loading and
//   confirmed dates, SKU memo, packing list).
// - A draft is DP's alone (Taeho, 2026-12-18): a Workbench container in
//   DRAFT is neither added nor read, and a DP container whose Workbench one
//   was archived is unlinked and stays here as a DP draft.
// - Workbench's own status is kept as `workbench_status` and shown on the
//   screens; `status` is the step the calculations count the container in
//   (`DP_STATUS_FOR_WORKBENCH`). A cancelled container stays, out of every
//   calculation.
// - A SKU's line keeps its id, memo and remaining-stock allocations when only
//   its quantity changes; allocations are trimmed to the new quantity.
// - DP containers Workbench does not have are left alone (the completed ones
//   never sent there).
//
// Each container is written in its own transaction, one at a time with the
// saves from DP screens (`oneAtATime`), and only when Workbench's `updatedAt`
// is still newer than DP's when its turn comes.

import { workbenchConfig, workbenchRequest, type WorkbenchConfig } from "@/lib/workbench/client";
import { oneAtATime } from "@/lib/container-planning/one-at-a-time";
import { ContainerPlanningRepository, withTransaction } from "@/lib/container-planning/repository";
import { invalidatePlanningDashboardCache } from "@/lib/planning/dashboard-cache";
import { PORT_LOCATION_NAME, warehouseNameKey } from "@/lib/workbench-container-push/service";
import {
  WorkbenchContainerPullRepository,
  type DpWarehouseRow,
  type LinkedContainerRow,
  type PulledContainerFields,
} from "@/lib/workbench-container-pull/repository";
import type { PoolClient } from "pg";

/**
 * The step each Workbench status is counted in (planning team, 2026-12-18):
 * Final from the packing list on, arrived from the warehouse arrival on.
 */
export const DP_STATUS_FOR_WORKBENCH: Record<string, string> = {
  DRAFT: "draft",
  PURCHASE_ORDER_SENT: "draft",
  CONTAINER_LIST_SENT: "draft",
  PACKING_LIST_CONFIRMED: "packing_received",
  CARGO_LOADED: "packing_received",
  IN_TRANSIT: "shipped",
  ARRIVED: "complete",
  RECEIVING: "complete",
  RECEIVED: "complete",
  CANCELLED: "cancelled",
};

const PAGE_SIZE = 100;
const ITEM_CONTAINERS_PER_READ = 100;
const REQUEST_TIMEOUT_MS = 20_000;

type WorkbenchStop = {
  place: { kind: string; id: string; name: string };
  estimatedArrival: string | null;
};

export type WorkbenchListedContainer = {
  id: string;
  containerNumber: string;
  status: string;
  warehouse: { id: string; name: string };
  route: WorkbenchStop[];
  capacityCbm: number | string | null;
  note: string | null;
  calendarColor: string | null;
  archivedAt: string | null;
  updatedAt: string;
};

type WorkbenchItem = {
  inboundContainerId: string;
  masterProduct: { sku: string };
  loadedQuantity: number;
};

export type PullOutcome = {
  containerNumber: string;
  outcome: "added" | "updated" | "unlinked" | "skipped" | "failed";
  /** For skipped and failed. */
  reason?: string;
};

export type PullResult =
  | { status: "skipped"; reason: string }
  | {
      status: "done";
      /** Workbench containers read. */
      read: number;
      /** Those whose `updatedAt` differed from DP's. */
      changed: number;
      outcomes: PullOutcome[];
    };

function day(value: string | null | undefined): string | null {
  return value ? value.slice(0, 10) : null;
}

function sameInstant(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  return Date.parse(a) === Date.parse(b);
}

/** True when Workbench's stamp is newer than DP's, or DP has none. */
function isNewer(workbench: string, dp: string | null): boolean {
  return !dp || Date.parse(workbench) > Date.parse(dp);
}

function capacityOf(value: number | string | null): number | null {
  if (value === null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

/**
 * The DP warehouse code for a Workbench warehouse, matched by name as the
 * save matches the other way. DP's current code stays when it is already that
 * warehouse; a warehouse DP has no code for is stored by its Workbench name.
 */
export function destinationFor(
  workbenchWarehouseName: string,
  current: string | null,
  warehouses: DpWarehouseRow[],
): string {
  const key = warehouseNameKey(workbenchWarehouseName);
  const matches = (row: DpWarehouseRow) =>
    warehouseNameKey(row.warehouse_code) === key || (row.warehouse_name ? warehouseNameKey(row.warehouse_name) === key : false);
  if (current?.trim()) {
    const code = current.trim();
    if (warehouseNameKey(code) === key) return code;
    const row = warehouses.find((w) => w.warehouse_code.trim().toUpperCase() === code.toUpperCase());
    if (row && matches(row)) return code;
  }
  return warehouses.find(matches)?.warehouse_code ?? workbenchWarehouseName;
}

/** The container row's fields as Workbench holds them. */
export function fieldsFrom(
  container: WorkbenchListedContainer,
  destWarehouse: string,
): PulledContainerFields {
  const warehouseStop = container.route[container.route.length - 1];
  const portKey = PORT_LOCATION_NAME.toLowerCase();
  const portStop = container.route
    .slice(0, -1)
    .find((stop) => stop.place.kind === "ROUTE_LOCATION" && stop.place.name.toLowerCase() === portKey);
  return {
    containerNumber: container.containerNumber.trim(),
    status: DP_STATUS_FOR_WORKBENCH[container.status] ?? "draft",
    workbenchStatus: container.status,
    destWarehouse,
    etaDate: day(warehouseStop?.estimatedArrival),
    etaLaxLgbDate: day(portStop?.estimatedArrival),
    cbmCapacity: capacityOf(container.capacityCbm),
    note: container.note?.trim() || null,
    calendarColor: container.calendarColor?.trim() || null,
    workbenchContainerId: container.id,
    workbenchUpdatedAt: container.updatedAt,
  };
}

async function listWorkbenchContainers(config: WorkbenchConfig): Promise<WorkbenchListedContainer[]> {
  const containers: WorkbenchListedContainer[] = [];
  for (let page = 1; ; page += 1) {
    const { data, meta } = await workbenchRequest<WorkbenchListedContainer[]>(config, "GET", "/api/v1/inbound-containers", {
      query: { includeArchived: "true", sortBy: "CREATED_AT", page, pageSize: PAGE_SIZE },
      timeoutMs: REQUEST_TIMEOUT_MS,
    });
    containers.push(...data);
    const total = (meta as { pagination?: { total?: number } } | undefined)?.pagination?.total ?? 0;
    if (data.length < PAGE_SIZE || page * PAGE_SIZE >= total) return containers;
  }
}

/** Items of up to 100 containers per read, grouped by container. */
async function readItems(config: WorkbenchConfig, containerIds: string[]): Promise<Map<string, WorkbenchItem[]>> {
  const byContainer = new Map<string, WorkbenchItem[]>(containerIds.map((id) => [id, []]));
  for (let start = 0; start < containerIds.length; start += ITEM_CONTAINERS_PER_READ) {
    const ids = containerIds.slice(start, start + ITEM_CONTAINERS_PER_READ).join(",");
    for (let page = 1; ; page += 1) {
      const { data, meta } = await workbenchRequest<WorkbenchItem[]>(config, "GET", "/api/v1/inbound-container-items", {
        query: { inboundContainerIds: ids, page, pageSize: PAGE_SIZE },
        timeoutMs: REQUEST_TIMEOUT_MS,
      });
      for (const item of data) byContainer.get(item.inboundContainerId)?.push(item);
      const total = (meta as { pagination?: { total?: number } } | undefined)?.pagination?.total ?? 0;
      if (data.length < PAGE_SIZE || page * PAGE_SIZE >= total) break;
    }
  }
  return byContainer;
}

/** Sets DP's lines to Workbench's: same SKU keeps its line, memo and allocations. */
async function setItems(containerId: string, items: WorkbenchItem[], client: PoolClient): Promise<void> {
  const wanted = new Map<string, { sku: string; qty: number }>();
  for (const item of items) {
    const sku = item.masterProduct.sku.trim();
    const key = sku.toUpperCase();
    const existing = wanted.get(key);
    if (existing) existing.qty += item.loadedQuantity;
    else wanted.set(key, { sku, qty: item.loadedQuantity });
  }

  const remove: string[] = [];
  for (const line of await WorkbenchContainerPullRepository.listItems(containerId, client)) {
    const key = line.master_sku.trim().toUpperCase();
    const want = wanted.get(key);
    if (!want) {
      remove.push(line.id);
      continue;
    }
    if (Number(line.qty) !== want.qty) await WorkbenchContainerPullRepository.setItemQuantity(line.id, want.qty, client);
    wanted.delete(key);
  }
  await WorkbenchContainerPullRepository.deleteItems(remove, client);

  if (wanted.size > 0) {
    // Written in SKU Master's spelling; a SKU it does not have, in upper case.
    const spellings = await ContainerPlanningRepository.getStoredSkuSpellings([...wanted.keys()], client);
    const added = [...wanted].map(([key, item]) => ({ sku: spellings.get(key) ?? key, qty: item.qty }));
    const cbm = await ContainerPlanningRepository.getProductCbmMap(added.map((item) => item.sku), client);
    await ContainerPlanningRepository.insertContainerItems(
      containerId,
      added.map((item) => ({ sku: item.sku, qty: item.qty, cbm: cbm.get(item.sku) ?? 0 })),
      client,
    );
  }

  await ContainerPlanningRepository.trimAllocationsToItemQuantities(containerId, client);
  await ContainerPlanningRepository.saveProductTypes(containerId, null, client);
}

async function applyOne(
  container: WorkbenchListedContainer,
  dpId: string | null,
  items: WorkbenchItem[],
  warehouses: DpWarehouseRow[],
): Promise<PullOutcome> {
  const number = container.containerNumber.trim();
  return withTransaction(async (client) => {
    if (dpId === null) {
      if (container.archivedAt) return { containerNumber: number, outcome: "skipped", reason: "archived in Workbench" };
      if (container.status === "DRAFT") return { containerNumber: number, outcome: "skipped", reason: "a draft in Workbench" };
      if (await WorkbenchContainerPullRepository.findIdByNumber(number, null, client)) {
        return { containerNumber: number, outcome: "skipped", reason: "the number is another DP container's" };
      }
      const id = await WorkbenchContainerPullRepository.insertContainer(
        fieldsFrom(container, destinationFor(container.warehouse.name, null, warehouses)),
        client,
      );
      await setItems(id, items, client);
      return { containerNumber: number, outcome: "added" };
    }

    const row = await WorkbenchContainerPullRepository.lockContainer(dpId, client);
    if (!row) return { containerNumber: number, outcome: "skipped", reason: "deleted in DP meanwhile" };
    // A save from a DP screen may have landed while this waited its turn.
    if (
      row.workbench_container_id === container.id &&
      row.workbench_status !== null &&
      !isNewer(container.updatedAt, row.workbench_updated_at)
    ) {
      return { containerNumber: number, outcome: "skipped", reason: "already up to date" };
    }

    if (container.archivedAt) {
      // Archived there: the container is DP's alone again, as a draft.
      await WorkbenchContainerPullRepository.clearLink(dpId, client);
      return { containerNumber: number, outcome: "unlinked" };
    }
    if (await WorkbenchContainerPullRepository.findIdByNumber(number, dpId, client)) {
      return { containerNumber: number, outcome: "skipped", reason: "the number is another DP container's" };
    }
    const current = await WorkbenchContainerPullRepository.getDestWarehouse(dpId, client);
    await WorkbenchContainerPullRepository.updateContainer(
      dpId,
      fieldsFrom(container, destinationFor(container.warehouse.name, current, warehouses)),
      client,
    );
    await setItems(dpId, items, client);
    return { containerNumber: number, outcome: "updated" };
  });
}

function isDraftOrArchived(container: WorkbenchListedContainer): boolean {
  return Boolean(container.archivedAt) || container.status === "DRAFT";
}

/** Which DP container each Workbench container is: by link, else by number when DP's is not linked yet. */
export function matchContainers(
  workbench: WorkbenchListedContainer[],
  dp: LinkedContainerRow[],
): { container: WorkbenchListedContainer; dp: LinkedContainerRow | null }[] {
  const byLink = new Map(dp.filter((row) => row.workbench_container_id).map((row) => [row.workbench_container_id!, row]));
  const unlinkedByNumber = new Map(
    dp.filter((row) => !row.workbench_container_id).map((row) => [row.container_number.trim(), row]),
  );
  return workbench.map((container) => ({
    container,
    // A DP draft and a Workbench draft (or an archived one) of the same number are not the same container.
    dp:
      byLink.get(container.id) ??
      (isDraftOrArchived(container) ? null : unlinkedByNumber.get(container.containerNumber.trim()) ?? null),
  }));
}

let running: Promise<PullResult> | null = null;
let lastFinishedAt = 0;

export const WorkbenchContainerPullService = {
  /**
   * Reads every Workbench container and sets DP's copy of each one that
   * changed there. One pull runs at a time; a call during one joins it.
   */
  pull(): Promise<PullResult> {
    if (!running) {
      running = this.pullNow().finally(() => {
        lastFinishedAt = Date.now();
        running = null;
      });
    }
    return running;
  },

  /**
   * A pull, at most once per `minIntervalMs`, waited for at most `waitMs`:
   * for a screen that is opening. A pull that takes longer goes on and the
   * screen reads DP as it is; a failed one is logged and the screen still opens.
   */
  async pullIfDue(minIntervalMs = 60_000, waitMs = 8_000): Promise<void> {
    if (!workbenchConfig()) return;
    if (!running && Date.now() - lastFinishedAt < minIntervalMs) return;
    const pulled = this.pull().catch((error) => {
      console.warn("[workbench-container-pull] pull failed:", error instanceof Error ? error.message : error);
      return null;
    });
    await Promise.race([pulled, new Promise((resolve) => setTimeout(resolve, waitMs))]);
  },

  async pullNow(): Promise<PullResult> {
    const config = workbenchConfig();
    if (!config) return { status: "skipped", reason: "WORKBENCH_API_URL or WORKBENCH_API_KEY is not set" };

    const [workbench, dp, warehouses] = await Promise.all([
      listWorkbenchContainers(config),
      WorkbenchContainerPullRepository.listContainers(),
      WorkbenchContainerPullRepository.listWarehouses(),
    ]);

    const changed = matchContainers(workbench, dp).filter(({ container, dp: row }) => {
      if (!row) return !isDraftOrArchived(container);
      // A linked draft still in Draft there: DP's copy is the one being worked on.
      if (container.status === "DRAFT" && !container.archivedAt) return false;
      return (
        row.workbench_container_id !== container.id ||
        row.workbench_status === null ||
        !sameInstant(row.workbench_updated_at, container.updatedAt)
      );
    });
    if (changed.length === 0) return { status: "done", read: workbench.length, changed: 0, outcomes: [] };

    const items = await readItems(
      config,
      changed.filter(({ container }) => !container.archivedAt).map(({ container }) => container.id),
    );

    const outcomes: PullOutcome[] = [];
    for (const { container, dp: row } of changed) {
      const apply = () => applyOne(container, row?.id ?? null, items.get(container.id) ?? [], warehouses);
      try {
        outcomes.push(await (row ? oneAtATime(row.id, apply) : apply()));
      } catch (error) {
        outcomes.push({
          containerNumber: container.containerNumber,
          outcome: "failed",
          reason: error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300),
        });
      }
    }

    if (outcomes.some((o) => o.outcome === "added" || o.outcome === "updated" || o.outcome === "unlinked")) {
      await invalidatePlanningDashboardCache();
    }
    return { status: "done", read: workbench.length, changed: changed.length, outcomes };
  },
};
