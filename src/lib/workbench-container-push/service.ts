// Sends DP's containers to Workbench's inbound-container import
// (POST /api/v1/inbound-containers/import).
//
// Workbench treats each sent container as the sender's complete current state,
// matched by containerNumber: unknown numbers are created, known ones replaced
// (status, destination, route, item list). Repeating an unchanged state
// changes nothing. Containers not sent are left as Workbench stored them — a
// container deleted in DP stays in Workbench. Received quantities are
// Workbench's own and never sent.
//
// Two ways in:
//  - `sendContainer`: one container, as it is being saved. Since 2026-12-16
//    this is how Workbench gets a container; the planning Sync job no longer
//    sends them. It throws when Workbench refuses or cannot be reached, so the
//    caller can leave the change unsaved.
//  - `push`: every sendable container at once, for a write that does not go
//    through ContainerPlanningService (the admin sheet import). It never
//    throws. One request saves entirely or not at all (422 lists every
//    problem), so a rejected batch is retried container by container to keep
//    one bad container from blocking the rest.

import {
  WorkbenchApiError,
  workbenchConfig,
  workbenchRequest,
  workbenchTarget,
  type WorkbenchConfig,
} from "@/lib/workbench/client";
import { ServiceUnavailableError, ValidationError } from "@/lib/errors";
import {
  WorkbenchContainerPushRepository,
  type PushableContainerRow,
} from "@/lib/workbench-container-push/repository";

/**
 * DP status → Workbench status. A DP status missing here is not sent.
 * Decided 2026-11-16: draft is a plan, not a movement, so it stays in DP.
 * packing_received ("Final" / 최종) is an order whose list is final but which
 * may not be loaded yet; Workbench has no earlier state than CARGO_LOADED.
 */
export const WORKBENCH_STATUS_BY_DP_STATUS = {
  packing_received: "CARGO_LOADED",
  shipped: "IN_TRANSIT",
  // Workbench renamed DELIVERED to ARRIVED (in production since 2026-12-15).
  complete: "ARRIVED",
} as const;

type WorkbenchStatus = (typeof WORKBENCH_STATUS_BY_DP_STATUS)[keyof typeof WORKBENCH_STATUS_BY_DP_STATUS];

/**
 * The port is always LA / Long Beach (`eta_lax_lgb_date`), which does not say
 * which of the two, so it is one Workbench route location with no code. It is
 * registered on the first push that needs it and found by name after that.
 * Workbench reads a route location's times in its own time zone, and the
 * warehouse stop's in the Workbench warehouse's: DP's dates are sent as the
 * day alone and no time zone is sent.
 */
const PORT_LOCATION = {
  type: "SEAPORT",
  name: "Los Angeles / Long Beach",
  code: null,
  countryCode: "US",
  timeZone: "America/Los_Angeles",
} as const;

// A request carries at most 25 containers (50 until 2026-11-23) and Workbench
// takes at most 500 items per container. The
// per-request item cap is ours: it keeps one request well inside Workbench's
// 20-second transaction and 4 MB body limit.
const MAX_CONTAINERS_PER_REQUEST = 25;
const MAX_ITEMS_PER_CONTAINER = 500;
const MAX_ITEMS_PER_REQUEST = 5_000;
const MAX_RECORDED_ERRORS = 20;
const MAX_ERROR_LENGTH = 500;
const WAREHOUSE_PAGE_SIZE = 100;
// Kept bounded so one job row stays small; the counts beside them stay exact.
const MAX_RECORDED_MISSING_SKUS = 3_000;
const MAX_RECORDED_FAILED_CONTAINERS = 500;
const MAX_PROBLEMS_PER_CONTAINER = 5;
// Reading Workbench's whole catalogue only happens when a rejection was cut short.
const CATALOGUE_PAGE_SIZE = 100;
const MAX_CATALOGUE_PAGES = 300;
// A person is waiting on a container sent as it is saved.
const SEND_TIMEOUT_MS = 20_000;
// Workbench's warehouses and the port location are read once and reused for
// this long, so a run of cell edits does not read them again for every cell.
const LOOKUP_TTL_MS = 5 * 60_000;
const MAX_SKUS_NAMED = 10;

export type WorkbenchImportContainer = {
  containerNumber: string;
  status: WorkbenchStatus;
  warehouseId: string;
  /** The stops before the warehouse, in order, and the warehouse stop's arrival. */
  route: {
    stops: { routeLocationId: string; estimatedArrival: string | null; estimatedDeparture: string | null }[];
    warehouseStop: { estimatedArrival: string | null };
  };
  items: { sku: string; loadedQuantity: number }[];
};

type ImportResponse = {
  created: number;
  updated: number;
  unchanged: number;
  containers: { containerNumber: string; inboundContainerId: string; result: string }[];
};

type WorkbenchWarehouse = { id: string; name: string; status: "ACTIVE" | "INACTIVE"; timeZone: string | null };

/** A Workbench warehouse as a container is sent to it. */
export type WarehouseTarget = { id: string; timeZone: string | null };

export type WorkbenchContainerPushResult =
  | { status: "skipped"; reason: string }
  | {
      /** succeeded: nothing failed. partial: some containers failed. failed: none were saved. */
      status: "succeeded" | "partial" | "failed";
      /** Workbench host the push went to. */
      target: string;
      /** DP containers in a sendable status. */
      considered: number;
      /** Containers Workbench accepted: created + updated + unchanged. */
      sent: number;
      created: number;
      updated: number;
      unchanged: number;
      /** Containers Workbench rejected or never received. */
      failed: number;
      /** Containers DP could not send, by reason. */
      skipped: number;
      skipReasons: Record<string, number>;
      /**
       * SKUs that some failed container carries and Workbench has no master
       * product for, sorted, at most 3,000; `missingSkuCount` is the full count.
       * Absent on jobs recorded before 2026-11-17.
       */
      missingSkus?: string[];
      missingSkuCount?: number;
      /** false when Workbench cut a list short and its catalogue could not be read to finish it. */
      missingSkusComplete?: boolean;
      /** Why each rejected container failed (at most 500). */
      failedContainers?: WorkbenchFailedContainer[];
      /** Failures not about one container: auth, a missing route, an outage. */
      errors: string[];
      durationMs: number;
    };

export type WorkbenchFailedContainer = {
  containerNumber: string;
  /** Its SKUs Workbench does not know. */
  missingSkuCount: number;
  /** Its other problems, as Workbench words them (at most 5). */
  problems: string[];
};

type ParsedProblem = { containerNumber: string | null; text: string; unknownSku: string | null };

/**
 * Reads the problems out of a 422 import rejection. Workbench words it as
 * "... (N problems): container X: unknown SKU Y; container X: ...; and M more
 * problems", listing at most 50; `truncated` says the list is not all of them.
 */
export function parseImportRejection(
  message: string,
): { total: number; problems: ParsedProblem[]; truncated: boolean } | null {
  const match = /\((\d+) problems?\): ([\s\S]*)$/.exec(message);
  if (!match) return null;
  const total = Number(match[1]);
  let body = match[2];
  const more = /;? and \d+ more problems?$/.exec(body);
  if (more) body = body.slice(0, more.index);
  const problems = body
    .split("; ")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const located = /^container (.+?): ([\s\S]+)$/.exec(entry);
      const text = located ? located[2] : entry;
      const unknownSku = /^unknown SKU (.+)$/.exec(text)?.[1]?.trim() ?? null;
      return { containerNumber: located ? located[1] : null, text, unknownSku };
    });
  return { total, problems, truncated: problems.length < total };
}

type PrepareOutcome =
  | { kind: "ready"; container: WorkbenchImportContainer }
  | { kind: "skip"; reason: string };

/** Case, spacing, and punctuation do not distinguish warehouse names ("LINK ONE" = "Link-One"). */
export function warehouseNameKey(name: string): string {
  return name.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** One import item per SKU: Workbench matches SKUs without regard to case and rejects repeats. */
function importItems(items: PushableContainerRow["items"]): WorkbenchImportContainer["items"] {
  const bySku = new Map<string, { sku: string; loadedQuantity: number }>();
  for (const item of items) {
    const sku = item.sku?.trim();
    if (!sku || !Number.isInteger(item.qty) || item.qty <= 0) continue;
    const key = sku.toLowerCase();
    const existing = bySku.get(key);
    if (existing) existing.loadedQuantity += item.qty;
    else bySku.set(key, { sku, loadedQuantity: item.qty });
  }
  return [...bySku.values()];
}

/**
 * `portLocationId` is the Workbench route location of LA / Long Beach; null only
 * when no row has a port date, so it is never needed.
 */
export function prepareContainer(
  row: PushableContainerRow,
  warehouses: ReadonlyMap<string, WarehouseTarget>,
  portLocationId: string | null,
): PrepareOutcome {
  const status = WORKBENCH_STATUS_BY_DP_STATUS[row.status as keyof typeof WORKBENCH_STATUS_BY_DP_STATUS];
  if (!status) return { kind: "skip", reason: `status ${row.status} is not sent` };

  const destination = row.dest_warehouse?.trim();
  if (!destination) return { kind: "skip", reason: "no destination warehouse" };
  // A Workbench warehouse may be named after DP's code (TTM) or DP's display
  // name for it (TTM Group (East)); either one identifies it.
  const warehouse = [destination, row.dest_warehouse_name]
    .filter((name): name is string => Boolean(name?.trim()))
    .map((name) => warehouses.get(warehouseNameKey(name)))
    .find((target): target is WarehouseTarget => Boolean(target));
  if (!warehouse) return { kind: "skip", reason: `warehouse ${destination} not found in Workbench` };
  // Workbench reads a warehouse arrival in the warehouse's own time zone and refuses one
  // for a warehouse without it, which would fail every container sent with this one.
  if (row.eta_date && !warehouse.timeZone) {
    return { kind: "skip", reason: `warehouse ${destination} has no time zone in Workbench` };
  }
  const warehouseId = warehouse.id;

  const items = importItems(row.items ?? []);
  if (items.length > MAX_ITEMS_PER_CONTAINER) {
    return { kind: "skip", reason: `more than ${MAX_ITEMS_PER_CONTAINER} SKUs in one container` };
  }

  return {
    kind: "ready",
    container: {
      containerNumber: row.container_number,
      status,
      warehouseId,
      route: {
        stops:
          row.eta_lax_lgb_date && portLocationId
            ? [{ routeLocationId: portLocationId, estimatedArrival: row.eta_lax_lgb_date, estimatedDeparture: null }]
            : [],
        warehouseStop: { estimatedArrival: row.eta_date },
      },
      items,
    },
  };
}

/** Splits into requests of at most 25 containers and 5,000 items. */
export function chunkContainers(containers: WorkbenchImportContainer[]): WorkbenchImportContainer[][] {
  const chunks: WorkbenchImportContainer[][] = [];
  let current: WorkbenchImportContainer[] = [];
  let currentItems = 0;
  for (const container of containers) {
    const items = container.items.length;
    if (current.length > 0 && (current.length >= MAX_CONTAINERS_PER_REQUEST || currentItems + items > MAX_ITEMS_PER_REQUEST)) {
      chunks.push(current);
      current = [];
      currentItems = 0;
    }
    current.push(container);
    currentItems += items;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/**
 * Workbench warehouse by name key. A name shared by several warehouses
 * resolves to the single ACTIVE one, or to none when that is still ambiguous.
 */
async function loadWarehouses(
  config: WorkbenchConfig,
  requestId: string | null,
  timeoutMs?: number,
): Promise<Map<string, WarehouseTarget>> {
  const byKey = new Map<string, WorkbenchWarehouse[]>();
  for (let page = 1; ; page += 1) {
    const { data, meta } = await workbenchRequest<WorkbenchWarehouse[]>(config, "GET", "/api/v1/warehouses", {
      query: { page, pageSize: WAREHOUSE_PAGE_SIZE },
      requestId,
      timeoutMs,
    });
    for (const warehouse of data) {
      const key = warehouseNameKey(warehouse.name);
      byKey.set(key, [...(byKey.get(key) ?? []), warehouse]);
    }
    const total = (meta as { pagination?: { total?: number } } | undefined)?.pagination?.total ?? 0;
    if (data.length < WAREHOUSE_PAGE_SIZE || page * WAREHOUSE_PAGE_SIZE >= total) break;
  }

  const targets = new Map<string, WarehouseTarget>();
  for (const [key, warehouses] of byKey) {
    const candidates = warehouses.length === 1 ? warehouses : warehouses.filter((w) => w.status === "ACTIVE");
    if (candidates.length === 1) targets.set(key, { id: candidates[0].id, timeZone: candidates[0].timeZone });
  }
  return targets;
}

type WorkbenchRouteLocation = { id: string; name: string };

/** The LA / Long Beach route location's id, registering it when Workbench has none by that name. */
export async function resolvePortLocationId(
  config: WorkbenchConfig,
  requestId: string | null,
  timeoutMs?: number,
): Promise<string> {
  const find = async () => {
    const { data } = await workbenchRequest<WorkbenchRouteLocation[]>(config, "GET", "/api/v1/route-locations", {
      query: { search: PORT_LOCATION.name, pageSize: 100 },
      requestId,
      timeoutMs,
    });
    const key = PORT_LOCATION.name.toLowerCase();
    return data.find((location) => location.name.toLowerCase() === key)?.id ?? null;
  };
  const found = await find();
  if (found) return found;
  try {
    const { data } = await workbenchRequest<WorkbenchRouteLocation>(config, "POST", "/api/v1/route-locations", {
      body: PORT_LOCATION,
      requestId,
      timeoutMs,
    });
    return data.id;
  } catch (error) {
    // 409: another push registered it first.
    if (error instanceof WorkbenchApiError && error.status === 409) {
      const registered = await find();
      if (registered) return registered;
    }
    throw error;
  }
}

function importChunk(
  config: WorkbenchConfig,
  containers: WorkbenchImportContainer[],
  requestId: string | null,
  timeoutMs?: number,
) {
  return workbenchRequest<ImportResponse>(config, "POST", "/api/v1/inbound-containers/import", {
    body: { containers },
    requestId,
    timeoutMs,
  });
}

/** One retry on 409: a concurrent import created the same number first, and resending is the documented fix. */
async function importWithRetry(
  config: WorkbenchConfig,
  containers: WorkbenchImportContainer[],
  requestId: string | null,
  timeoutMs?: number,
) {
  try {
    return await importChunk(config, containers, requestId, timeoutMs);
  } catch (error) {
    if (error instanceof WorkbenchApiError && error.status === 409) {
      return importChunk(config, containers, requestId, timeoutMs);
    }
    throw error;
  }
}

/** 422 is about the containers sent; anything else (auth, missing route, outage) would fail every request. */
function isRejectedBatch(error: unknown): boolean {
  return error instanceof WorkbenchApiError && error.status === 422;
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > MAX_ERROR_LENGTH ? `${message.slice(0, MAX_ERROR_LENGTH)}…` : message;
}

/**
 * Every master product SKU Workbench has, lowercased; null when the catalogue
 * is larger than we are willing to page through.
 */
export async function loadCatalogueSkus(config: WorkbenchConfig, requestId: string | null): Promise<Set<string> | null> {
  const skus = new Set<string>();
  for (let page = 1; page <= MAX_CATALOGUE_PAGES; page += 1) {
    const { data, meta } = await workbenchRequest<{ sku: string }[]>(config, "GET", "/api/v1/master-products", {
      query: { page, pageSize: CATALOGUE_PAGE_SIZE },
      requestId,
    });
    for (const product of data) skus.add(product.sku.toLowerCase());
    const total = (meta as { pagination?: { total?: number } } | undefined)?.pagination?.total ?? 0;
    if (data.length < CATALOGUE_PAGE_SIZE || page * CATALOGUE_PAGE_SIZE >= total) return skus;
  }
  return null;
}

/** Collects why containers failed: the SKUs Workbench lacks, and everything else it said. */
function createFailureLog() {
  const missing = new Map<string, string>();
  const failedContainers: WorkbenchFailedContainer[] = [];
  const cutShort: { container: WorkbenchImportContainer; entry: WorkbenchFailedContainer }[] = [];
  let complete = true;

  const addMissing = (sku: string) => {
    const key = sku.toLowerCase();
    if (!missing.has(key)) missing.set(key, sku);
  };

  return {
    /** One container's rejection. A 422 is read problem by problem; anything else is kept as its text. */
    reject(container: WorkbenchImportContainer, error: unknown): void {
      const parsed = error instanceof WorkbenchApiError && error.status === 422 && error.apiMessage
        ? parseImportRejection(error.apiMessage)
        : null;
      const entry: WorkbenchFailedContainer = { containerNumber: container.containerNumber, missingSkuCount: 0, problems: [] };
      if (!parsed) {
        entry.problems.push(errorText(error));
      } else {
        for (const problem of parsed.problems) {
          if (problem.unknownSku) {
            addMissing(problem.unknownSku);
            entry.missingSkuCount += 1;
          } else if (entry.problems.length < MAX_PROBLEMS_PER_CONTAINER) {
            entry.problems.push(problem.text);
          }
        }
        if (parsed.truncated) cutShort.push({ container, entry });
      }
      if (failedContainers.length < MAX_RECORDED_FAILED_CONTAINERS) failedContainers.push(entry);
    },

    /**
     * Workbench lists at most 50 problems per rejection, so a container
     * missing more SKUs than that is finished from Workbench's catalogue.
     */
    async completeFrom(read: () => Promise<Set<string> | null>): Promise<void> {
      if (cutShort.length === 0) return;
      try {
        const catalogue = await read();
        if (!catalogue) {
          complete = false;
          return;
        }
        for (const { container, entry } of cutShort) {
          const absent = container.items.filter((item) => !catalogue.has(item.sku.toLowerCase()));
          absent.forEach((item) => addMissing(item.sku));
          entry.missingSkuCount = absent.length;
        }
      } catch {
        complete = false;
      }
    },

    summary() {
      const sorted = [...missing.values()].sort((a, b) => a.localeCompare(b));
      return {
        missingSkus: sorted.slice(0, MAX_RECORDED_MISSING_SKUS),
        missingSkuCount: sorted.length,
        missingSkusComplete: complete,
        failedContainers,
      };
    },
  };
}

type Lookups = { warehouses: Map<string, WarehouseTarget>; readAt: number };
const lookupsByTarget = new Map<string, Lookups>();
const portLocationIdByTarget = new Map<string, string>();

async function cachedWarehouses(config: WorkbenchConfig, requestId: string | null, fresh: boolean) {
  const cached = lookupsByTarget.get(config.baseUrl);
  if (!fresh && cached && Date.now() - cached.readAt < LOOKUP_TTL_MS) return cached.warehouses;
  const warehouses = await loadWarehouses(config, requestId, SEND_TIMEOUT_MS);
  lookupsByTarget.set(config.baseUrl, { warehouses, readAt: Date.now() });
  return warehouses;
}

/** The port location's id does not change once registered, so it is kept for the life of the process. */
async function cachedPortLocationId(config: WorkbenchConfig, requestId: string | null) {
  const cached = portLocationIdByTarget.get(config.baseUrl);
  if (cached) return cached;
  const id = await resolvePortLocationId(config, requestId, SEND_TIMEOUT_MS);
  portLocationIdByTarget.set(config.baseUrl, id);
  return id;
}

/** For tests: forget what was read from Workbench. */
export function clearWorkbenchLookupCache(): void {
  lookupsByTarget.clear();
  portLocationIdByTarget.clear();
}

/** Why Workbench refused one container, in words a planner can act on. */
export function describeRejection(containerNumber: string, error: WorkbenchApiError): string {
  const parsed = error.apiMessage ? parseImportRejection(error.apiMessage) : null;
  if (!parsed) return `Workbench did not accept container ${containerNumber}: ${errorText(error)}`;
  const unknownSkus = parsed.problems.map((problem) => problem.unknownSku).filter((sku): sku is string => Boolean(sku));
  const others = parsed.problems.filter((problem) => !problem.unknownSku).map((problem) => problem.text);
  const parts: string[] = [];
  if (unknownSkus.length > 0) {
    const named = unknownSkus.slice(0, MAX_SKUS_NAMED).join(", ");
    // Workbench lists at most 50 problems, so past that the count is of all problems.
    const more = parsed.truncated
      ? ` and more (${parsed.total} problems in all)`
      : unknownSkus.length > MAX_SKUS_NAMED ? ` and ${unknownSkus.length - MAX_SKUS_NAMED} more` : "";
    parts.push(`Workbench has no master product for ${named}${more}`);
  }
  parts.push(...others.slice(0, MAX_PROBLEMS_PER_CONTAINER));
  return `Workbench did not accept container ${containerNumber}: ${parts.join("; ")}. Nothing was saved.`;
}

/** `sent`: Workbench has the container as given. `not_sent`: it cannot be sent as it is, and why. */
export type WorkbenchContainerSendResult =
  | { status: "sent"; result: string }
  | { status: "not_sent"; reason: string };

export const WorkbenchContainerPushService = {
  /** false when `WORKBENCH_API_URL` or `WORKBENCH_API_KEY` is unset: nothing is sent anywhere. */
  isConfigured(): boolean {
    return workbenchConfig() !== null;
  },

  /** Whether a container in this DP status is one Workbench stores. Drafts are not. */
  isSentStatus(dbStatus: string): boolean {
    return dbStatus in WORKBENCH_STATUS_BY_DP_STATUS;
  },

  /**
   * Sends one container as `row` describes it, which may be a state DP has not
   * saved yet. Throws `ValidationError` when Workbench refuses it (a SKU it
   * has no master product for, say) and `ServiceUnavailableError` when
   * Workbench cannot be reached or does not accept the key.
   */
  async sendContainer(
    row: PushableContainerRow,
    options: { requestId?: string | null } = {},
  ): Promise<WorkbenchContainerSendResult> {
    const config = workbenchConfig();
    if (!config) return { status: "not_sent", reason: "Workbench is not configured" };
    const requestId = options.requestId ?? null;

    try {
      const portLocationId = row.eta_lax_lgb_date ? await cachedPortLocationId(config, requestId) : null;
      let prepared = prepareContainer(row, await cachedWarehouses(config, requestId, false), portLocationId);
      // The warehouse may have been added, or given its time zone, since the list was read.
      if (prepared.kind === "skip" && /^warehouse /.test(prepared.reason)) {
        prepared = prepareContainer(row, await cachedWarehouses(config, requestId, true), portLocationId);
      }
      if (prepared.kind === "skip") return { status: "not_sent", reason: prepared.reason };
      const container = prepared.container;

      const { data } = await importWithRetry(config, [container], requestId, SEND_TIMEOUT_MS);
      return { status: "sent", result: data.containers[0]?.result ?? "sent" };
    } catch (error) {
      if (error instanceof WorkbenchApiError && error.status === 422) {
        throw new ValidationError(describeRejection(row.container_number, error));
      }
      throw new ServiceUnavailableError(
        `Container ${row.container_number} could not be saved to Workbench, so nothing was saved: ${errorText(error)}`,
      );
    }
  },

  async push(options: { requestId?: string | null } = {}): Promise<WorkbenchContainerPushResult> {
    const config = workbenchConfig();
    if (!config) return { status: "skipped", reason: "WORKBENCH_API_URL or WORKBENCH_API_KEY is not set" };

    const startedAt = Date.now();
    const requestId = options.requestId ?? null;
    const outcome = {
      target: workbenchTarget(config),
      considered: 0,
      sent: 0,
      created: 0,
      updated: 0,
      unchanged: 0,
      failed: 0,
      skipped: 0,
      skipReasons: {} as Record<string, number>,
      errors: [] as string[],
    };
    const recordError = (message: string) => {
      if (outcome.errors.length < MAX_RECORDED_ERRORS) outcome.errors.push(message);
    };
    const failures = createFailureLog();
    const finish = async (forced?: "failed"): Promise<WorkbenchContainerPushResult> => {
      await failures.completeFrom(() => loadCatalogueSkus(config, requestId));
      return {
        status: forced ?? (outcome.failed === 0 ? "succeeded" : outcome.sent > 0 ? "partial" : "failed"),
        ...outcome,
        ...failures.summary(),
        durationMs: Date.now() - startedAt,
      };
    };

    try {
      const rows = await WorkbenchContainerPushRepository.listContainers(Object.keys(WORKBENCH_STATUS_BY_DP_STATUS));
      outcome.considered = rows.length;
      if (rows.length === 0) return finish();

      const warehouses = await loadWarehouses(config, requestId);
      const portLocationId = rows.some((row) => row.eta_lax_lgb_date)
        ? await resolvePortLocationId(config, requestId)
        : null;
      const ready: WorkbenchImportContainer[] = [];
      for (const row of rows) {
        const prepared = prepareContainer(row, warehouses, portLocationId);
        if (prepared.kind === "ready") {
          ready.push(prepared.container);
        } else {
          outcome.skipped += 1;
          outcome.skipReasons[prepared.reason] = (outcome.skipReasons[prepared.reason] ?? 0) + 1;
        }
      }

      const accept = ({ data }: { data: ImportResponse }) => {
        outcome.created += data.created;
        outcome.updated += data.updated;
        outcome.unchanged += data.unchanged;
        outcome.sent += data.created + data.updated + data.unchanged;
      };

      const chunks = chunkContainers(ready);
      for (let index = 0; index < chunks.length; index += 1) {
        const chunk = chunks[index];
        // Containers in this chunk from `from` on, plus every later chunk.
        const unsentFrom = (from: number) =>
          chunk.length - from + chunks.slice(index + 1).reduce((sum, rest) => sum + rest.length, 0);

        try {
          accept(await importWithRetry(config, chunk, requestId));
          continue;
        } catch (error) {
          if (!isRejectedBatch(error)) {
            // Not about these containers (auth, missing route, outage): stop
            // rather than repeat the same failure for every request.
            recordError(errorText(error));
            outcome.failed += unsentFrom(0);
            return finish();
          }
          if (chunk.length === 1) {
            failures.reject(chunk[0], error);
            outcome.failed += 1;
            continue;
          }
        }

        // The batch was rejected as a whole: resend one by one so the
        // containers at fault fail alone and the rest are saved.
        for (let position = 0; position < chunk.length; position += 1) {
          try {
            accept(await importWithRetry(config, [chunk[position]], requestId));
          } catch (error) {
            if (!isRejectedBatch(error)) {
              recordError(errorText(error));
              outcome.failed += unsentFrom(position);
              return finish();
            }
            failures.reject(chunk[position], error);
            outcome.failed += 1;
          }
        }
      }
      return finish();
    } catch (error) {
      // Reading DP's containers, Workbench's warehouses or its port failed: nothing was sent.
      outcome.failed = Math.max(0, outcome.considered - outcome.skipped);
      recordError(errorText(error));
      return finish("failed");
    }
  },
};
