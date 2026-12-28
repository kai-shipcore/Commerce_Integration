/**
 * Business logic for the Container Planning domain: container CRUD, the
 * focused PATCH sub-contracts multiplexed onto /api/containers (status-only,
 * color-only, confirmed-only, details-only, eta-only, eta-lax-lgb-only, and full
 * replace), container item mutations, auto-fill, container audit history,
 * and the manual allocate/deallocate flow.
 *
 * PATCH's shared containers API also serves Demand Planning (requests carry
 * an `x-planning-permission-context: demand-planning` header, checked at the
 * controller layer) — this service does not need to know which UI a call
 * came from, only what to do.
 *
 * Every container is saved to Workbench as part of the same save, before
 * DP's own tables, drafts included: see `saveContainer`. Workbench is where a
 * container is written; DP's tables are a copy to read (2026-12-18).
 */

import type { PoolClient } from "pg";

import { getPrimaryPool } from "@/lib/db/primary-db";
import { logContainerAudit } from "@/lib/container-audit";
import { invalidatePlanningDashboardCache } from "@/lib/planning/dashboard-cache";
import { oneAtATime } from "@/lib/container-planning/one-at-a-time";
import { WorkbenchContainerPullRepository } from "@/lib/workbench-container-pull/repository";
import { isPOApproverRole } from "@/components/layout/navigation-config";
import { NotFoundError, ValidationError, ConflictError, ForbiddenError, ServiceUnavailableError } from "@/lib/errors";
import { normalizeContainerProductTypes } from "@/lib/planning/container-product-types";
import {
  ContainerPlanningRepository,
  withTransaction,
  withRolledBackTransaction,
  type ContainerListFilters,
  type ContainerListRow,
  type ContainerSaveInput,
  type ContainerDetailsInput,
  type ExistingContainerRow,
  type AuditHistoryFilters,
  type AuditHistoryRow,
} from "@/lib/container-planning/repository";
import { WorkbenchContainerPushRepository } from "@/lib/workbench-container-push/repository";
import { WorkbenchContainerWriter } from "@/lib/workbench-container-push/writer";
import { spellAsStored } from "@/lib/planning/stored-sku";

export type ContainerStatus = "draft" | "final-list-sent" | "packing-list-received" | "complete";

export interface Who {
  userId: string | null;
  userName: string | null;
  userEmail: string | null;
  ip: string | null;
}

function toDbStatus(status: ContainerStatus): string {
  if (status === "final-list-sent") return "packing_received";
  if (status === "packing-list-received") return "shipped";
  if (status === "complete") return "complete";
  return "draft";
}

function fromDbStatus(s: string): ContainerStatus {
  if (s === "shipped") return "packing-list-received";
  if (s === "packing_received") return "final-list-sent";
  if (s === "complete") return "complete";
  return "draft";
}

/**
 * On a save's result when the container is saved in DP but is not in
 * Workbench as DP has it, with the reason. Absent when Workbench has it, for
 * a draft, and when Workbench is not configured.
 */
export type WorkbenchNote = { status: "not_sent"; reason: string };

type Saved<T> = { saved: T; workbench?: WorkbenchNote };

type SaveTarget<T> =
  | { id: string | number }
  /** A container being created: how to read its id from what the write returns. */
  | { created: (saved: T) => string };

/**
 * Saves a container change to Workbench first, then to DP (since 2026-12-16;
 * through Workbench's container API since 2026-12-18, drafts included).
 *
 * `write` is run twice: once in a transaction that is rolled back, to read the
 * container as the change leaves it, and again for real once Workbench has
 * accepted the change. Workbench is given what changed between the container
 * as DP has it and that state (`WorkbenchContainerWriter.save`), and its id
 * for the container is recorded in the real transaction. If Workbench refuses
 * or cannot be reached, the error is thrown and DP is left unchanged. `write`
 * must touch nothing but the database through `client`.
 *
 * - No database connection is held while Workbench answers: the pool has five.
 * - Saves of one container run one at a time, so each is read and sent on
 *   the state the one before left. That holds within one server process,
 *   which is how the app is deployed.
 * - A container that cannot be saved to Workbench as it is (no destination, a
 *   warehouse Workbench lacks) is still saved; the reason comes back as
 *   `workbench`.
 */
/**
 * A draft is DP's alone until it leaves Draft (Taeho, 2026-12-18): it is a
 * plan still being worked out, and Workbench staff should not see it. Its
 * first save past Draft makes it in Workbench with everything DP keeps. A
 * draft that is linked is one still in Draft in Workbench from the day drafts
 * were written there (2026-12-18), so it is saved there.
 */
function staysInDp(row: { status: string; workbench_container_id: string | null }): boolean {
  return row.status === "draft" && !row.workbench_container_id;
}

/**
 * Reads how SKU Master spells these SKUs and answers each in that spelling
 * (see stored-sku.ts). A SKU that SKU Master does not have comes back in upper
 * case, as before.
 */
async function storedSkus(skus: string[], executor?: PoolClient): Promise<(sku: string) => string> {
  return spellAsStored(await ContainerPlanningRepository.getStoredSkuSpellings(skus, executor));
}

async function saveContainer<T>(target: SaveTarget<NoInfer<T>>, write: (client: PoolClient) => Promise<T>): Promise<Saved<T>> {
  if (!WorkbenchContainerWriter.isConfigured()) return { saved: await withTransaction(write) };

  const id = "id" in target ? String(target.id) : null;
  const throughWorkbench = async (): Promise<Saved<T>> => {
    const before = id === null ? null : await WorkbenchContainerPushRepository.getContainer(id);
    const after = await withRolledBackTransaction(async (client) => {
      const saved = await write(client);
      const containerId = "id" in target ? String(target.id) : target.created(saved);
      return WorkbenchContainerPushRepository.getContainer(containerId, client);
    });
    let workbench: WorkbenchNote | undefined;
    let link: { workbenchContainerId: string; updatedAt: string | null; workbenchStatus: string } | undefined;
    if (after && !staysInDp(after)) {
      const sent = await WorkbenchContainerWriter.save(before, after);
      if (sent.status === "not_sent") workbench = sent;
      else link = sent;
    }
    const saved = await withTransaction(async (client) => {
      const result = await write(client);
      if (link) {
        const containerId = "id" in target ? String(target.id) : target.created(result);
        await WorkbenchContainerPushRepository.setWorkbenchLink(containerId, link, client);
      }
      return result;
    });
    return workbench ? { saved, workbench } : { saved };
  };
  return id === null ? throughWorkbench() : oneAtATime(id, throughWorkbench);
}

/** A write to one item, saved through the container it is in. An item that is gone has no container to send. */
async function saveItem<T>(itemId: number, write: (client: PoolClient) => Promise<T>): Promise<Saved<T>> {
  const containerId = WorkbenchContainerWriter.isConfigured()
    ? await ContainerPlanningRepository.getItemContainerId(itemId)
    : null;
  if (containerId === null) return { saved: await withTransaction(write) };
  return saveContainer({ id: containerId }, write);
}

export type WorkbenchLinkOutcome = {
  containerNumber: string;
  status: string;
  outcome: "linked" | "unlinked" | "moved" | "would_move" | "not_sent" | "failed";
  /** The reason for not_sent and failed. */
  reason?: string;
};

export const ContainerPlanningService = {
  // ─── Workbench link (one-off, when saving moved to Workbench's API) ───

  /** Containers that have no Workbench id yet, by DP status. */
  countUnlinkedContainers(): Promise<Record<string, number>> {
    return WorkbenchContainerPushRepository.countUnlinkedByStatus();
  },

  /**
   * Links up to `limit` containers after `afterId` to their Workbench
   * container, as their first save through Workbench would: found by number,
   * and sent every field DP keeps. A container Workbench does not have is
   * created there, drafts included, except a Stock-in completed one, which is
   * left out (planning team, 2026-12-17: the completed containers Workbench
   * never took stay that way). One that fails is reported and skipped.
   */
  async linkContainersToWorkbench(afterId: string, limit: number): Promise<{ outcomes: WorkbenchLinkOutcome[]; nextAfterId: string | null }> {
    if (!WorkbenchContainerWriter.isConfigured()) throw new ServiceUnavailableError("Workbench is not configured.");
    const ids = await WorkbenchContainerPushRepository.listUnlinkedContainerIds(afterId, limit);
    const outcomes: WorkbenchLinkOutcome[] = [];
    for (const id of ids) {
      outcomes.push(await oneAtATime(id, async (): Promise<WorkbenchLinkOutcome> => {
        const row = await WorkbenchContainerPushRepository.getContainer(id);
        if (!row) return { containerNumber: `#${id}`, status: "gone", outcome: "not_sent", reason: "deleted" };
        const base = { containerNumber: row.container_number, status: row.status };
        if (row.workbench_container_id) return { ...base, outcome: "linked" };
        if (staysInDp(row)) return { ...base, outcome: "not_sent", reason: "a draft stays in DP" };
        try {
          const sent = await WorkbenchContainerWriter.save(row, row, { createIfMissing: row.status !== "complete" });
          if (sent.status === "not_sent") return { ...base, outcome: "not_sent", reason: sent.reason };
          await WorkbenchContainerPushRepository.setWorkbenchLink(id, sent);
          return { ...base, outcome: "linked" };
        } catch (error) {
          return { ...base, outcome: "failed", reason: error instanceof Error ? error.message : String(error) };
        }
      }));
    }
    if (outcomes.some((outcome) => outcome.outcome === "linked")) await invalidatePlanningDashboardCache();
    return { outcomes, nextAfterId: ids.length === limit ? ids[ids.length - 1] : null };
  },

  /**
   * Takes DP's drafts back out of Workbench (Taeho, 2026-12-18: a draft is
   * DP's alone). The drafts were put there on 2026-12-18 by the link. Each
   * linked DP draft whose Workbench container is still DRAFT is archived
   * there and unlinked here; one Workbench has moved on stays linked. A batch
   * answers `nextAfterId` until there are no more.
   */
  async releaseDraftsFromWorkbench(
    afterId: string,
    limit: number,
  ): Promise<{ outcomes: WorkbenchLinkOutcome[]; nextAfterId: string | null }> {
    if (!WorkbenchContainerWriter.isConfigured()) throw new ServiceUnavailableError("Workbench is not configured.");
    const ids = await WorkbenchContainerPullRepository.listLinkedDraftIds(afterId, limit);
    const outcomes: WorkbenchLinkOutcome[] = [];
    for (const id of ids) {
      outcomes.push(await oneAtATime(id, async (): Promise<WorkbenchLinkOutcome> => {
        const row = await WorkbenchContainerPushRepository.getContainer(id);
        if (!row) return { containerNumber: `#${id}`, status: "gone", outcome: "not_sent", reason: "deleted" };
        const base = { containerNumber: row.container_number, status: row.status };
        if (row.status !== "draft" || !row.workbench_container_id) return { ...base, outcome: "not_sent", reason: "not a linked draft" };
        try {
          const removed = await WorkbenchContainerWriter.remove(row);
          if (removed.status === "not_sent") return { ...base, outcome: "linked", reason: "Workbench has moved it past Draft" };
          await WorkbenchContainerPullRepository.clearLink(id);
          return { ...base, outcome: "unlinked" };
        } catch (error) {
          return { ...base, outcome: "failed", reason: error instanceof Error ? error.message : String(error) };
        }
      }));
    }
    if (outcomes.some((outcome) => outcome.outcome === "unlinked")) await invalidatePlanningDashboardCache();
    return { outcomes, nextAfterId: ids.length === limit ? ids[ids.length - 1] : null };
  },

  /**
   * One-off (Taeho, 2026-12-28): Final is Purchase Order Sent in Workbench.
   * The Final containers saved before that were set to Loaded there; each one
   * Workbench still holds as Loaded is set to Purchase Order Sent. `dryRun`
   * lists what would move and changes nothing. A batch answers `nextAfterId`
   * until there are no more.
   */
  async moveLoadedToPurchaseOrderSent(
    afterId: string,
    limit: number,
    dryRun: boolean,
  ): Promise<{ outcomes: WorkbenchLinkOutcome[]; nextAfterId: string | null }> {
    if (!WorkbenchContainerWriter.isConfigured()) throw new ServiceUnavailableError("Workbench is not configured.");
    const ids = await WorkbenchContainerPullRepository.listLoadedFinalIds(afterId, limit);
    const outcomes: WorkbenchLinkOutcome[] = [];
    for (const id of ids) {
      outcomes.push(await oneAtATime(id, async (): Promise<WorkbenchLinkOutcome> => {
        const row = await WorkbenchContainerPushRepository.getContainer(id);
        if (!row) return { containerNumber: `#${id}`, status: "gone", outcome: "not_sent", reason: "deleted" };
        const base = { containerNumber: row.container_number, status: row.status };
        if (row.status !== "packing_received") return { ...base, outcome: "not_sent", reason: "not Final" };
        try {
          const result = await WorkbenchContainerWriter.loadedToPurchaseOrderSent(row, dryRun);
          if (result.status === "not_sent") return { ...base, outcome: "not_sent", reason: result.reason };
          if (result.status === "would_move") return { ...base, outcome: "would_move" };
          // The stamp is left empty, so the next pull reads the container as Workbench now holds it.
          await WorkbenchContainerPushRepository.setWorkbenchLink(id, {
            workbenchContainerId: row.workbench_container_id!,
            updatedAt: null,
            workbenchStatus: result.workbenchStatus,
          });
          return { ...base, outcome: "moved" };
        } catch (error) {
          return { ...base, outcome: "failed", reason: error instanceof Error ? error.message : String(error) };
        }
      }));
    }
    return { outcomes, nextAfterId: ids.length === limit ? ids[ids.length - 1] : null };
  },

  // ─── List ───────────────────────────────────────────────────────────

  listContainers(filters: ContainerListFilters): Promise<ContainerListRow[]> {
    return ContainerPlanningRepository.listContainers(filters);
  },

  // ─── Create ─────────────────────────────────────────────────────────

  async createContainer(input: ContainerSaveInput, who: Who): Promise<{ id: string; workbench?: WorkbenchNote }> {
    const createStatus = input.status ?? "draft";
    if (createStatus === "packing-list-received") {
      throw new ValidationError("A Packing List file is required before changing the status to Shipped.");
    }
    // A new container says which product types it is for. Without that it
    // would show on every product type's page until someone set it, which is
    // the clutter this setting exists to remove (planning team, 2026-12-01).
    const requestedTypes = normalizeContainerProductTypes(input.productTypes);
    if (requestedTypes.length === 0) {
      throw new ValidationError("Select at least one product type for the container.");
    }
    const { saved: { containerId, productTypes }, workbench } = await saveContainer<{ containerId: string; productTypes: string[] }>({ created: (saved) => saved.containerId }, async (client) => {
      const stored = await storedSkus(input.items.map((item) => item.sku), client);
      const items = input.items.map((item) => ({ ...item, sku: stored(item.sku) }));
      const missingSkus = await ContainerPlanningRepository.findMissingSkus([...new Set(items.map((item) => item.sku))], client);
      if (missingSkus.length > 0) {
        throw new ValidationError(`SKU does not exist in fc_products: ${missingSkus.join(", ")}`);
      }

      const id = await ContainerPlanningRepository.insertContainer(input, toDbStatus(createStatus), client);
      await ContainerPlanningRepository.insertContainerItems(id, items, client);
      const saved = await ContainerPlanningRepository.saveProductTypes(id, requestedTypes, client);
      return { containerId: id, productTypes: saved };
    }).catch((error: unknown) => {
      if ((error as { constraint?: string })?.constraint === "fc_containers_number_uk") {
        throw new ConflictError("Container number already exists.");
      }
      throw error;
    });

    await invalidatePlanningDashboardCache();

    void logContainerAudit({
      containerId,
      containerNumber: input.number.trim(),
      userId: who.userId,
      userName: who.userName,
      userEmail: who.userEmail,
      action: "create",
      after: {
        status: createStatus,
        eta: input.eta,
        factory: input.factory ?? null,
        destWarehouse: input.destination ?? null,
        productTypes,
        skuCount: input.items.length,
        totalQty: input.items.reduce((s, i) => s + i.qty, 0),
      },
      ip: who.ip,
    });

    return { id: containerId, ...(workbench ? { workbench } : {}) };
  },

  // ─── PATCH branches ─────────────────────────────────────────────────

  async getExistingOrThrow(id: string): Promise<ExistingContainerRow> {
    const existing = await ContainerPlanningRepository.getContainer(id);
    if (!existing) throw new NotFoundError("Container not found");
    return existing;
  },

  assertNotComplete(existing: ExistingContainerRow): void {
    if (existing.status === "complete") {
      throw new ForbiddenError("Stock-in completed containers cannot be modified.");
    }
  },

  async updateStatus(
    id: string,
    existing: ExistingContainerRow,
    newStatus: ContainerStatus,
    who: Who,
  ): Promise<{ id: string; workbench?: WorkbenchNote }> {
    const oldStatus = fromDbStatus(existing.status);
    if (newStatus === "packing-list-received" && oldStatus !== newStatus && !existing.packingListFileId) {
      throw new ValidationError("A Packing List file is required before changing the status to Shipped.");
    }
    const { workbench: note } = await saveContainer({ id }, async (client) => {
      const updated = await ContainerPlanningRepository.updateStatus(id, toDbStatus(newStatus), client);
      if (!updated) throw new NotFoundError("Container not found");
    });

    await invalidatePlanningDashboardCache();

    if (oldStatus !== newStatus) {
      void logContainerAudit({
        containerId: id,
        containerNumber: existing.containerNumber,
        userId: who.userId,
        userName: who.userName,
        userEmail: who.userEmail,
        action: "status_change",
        before: { status: oldStatus },
        after: { status: newStatus },
        ip: who.ip,
      });
    }

    return { id, ...(note ? { workbench: note } : {}) };
  },

  async uploadPackingList(id: string, file: File, who: Who): Promise<{ id: string; originalName: string }> {
    const existing = await ContainerPlanningRepository.getContainer(id);
    if (!existing) throw new NotFoundError("Container not found");
    // A Stock-in completed container is otherwise frozen, but one that reached
    // that status without a Packing List (older data, or before the file became
    // mandatory) could never be reverted to Shipped, because that transition
    // requires the file and nothing could attach it. Allow attaching the missing
    // file at that status; replacing an existing one stays locked.
    if (existing.status === "complete" && existing.packingListFileId) {
      throw new ForbiddenError("The Packing List of a Stock-in completed container cannot be replaced.");
    }

    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) {
      throw new ValidationError("Packing List must be an Excel or CSV file.");
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    if (buffer.byteLength === 0) throw new ValidationError("Packing List file is empty.");
    if (buffer.byteLength > 20 * 1024 * 1024) throw new ValidationError("Packing List file must be 20 MB or smaller.");

    const saved = await ContainerPlanningRepository.upsertPackingListFile({
      containerId: id,
      originalName: file.name,
      mimeType: file.type || null,
      sizeBytes: buffer.byteLength,
      fileData: buffer,
      uploadedBy: who.userId,
    });

    void logContainerAudit({
      containerId: id,
      containerNumber: existing.containerNumber,
      userId: who.userId,
      userName: who.userName,
      userEmail: who.userEmail,
      action: "packing_list_upload",
      before: existing.packingListFileId ? { fileId: existing.packingListFileId } : null,
      after: { fileId: saved.id, fileName: saved.originalName },
      ip: who.ip,
    });

    return saved;
  },

  findPackingListFile(containerId: string) {
    return ContainerPlanningRepository.getPackingListFile(containerId);
  },

  async deletePackingList(id: string, who: Who): Promise<{ id: string }> {
    const existing = await ContainerPlanningRepository.getContainer(id);
    if (!existing) throw new NotFoundError("Container not found");
    this.assertNotComplete(existing);
    if (fromDbStatus(existing.status) === "packing-list-received") {
      throw new ConflictError("The Packing List cannot be deleted while the container status is Shipped.");
    }

    const deleted = await ContainerPlanningRepository.deletePackingListFile(id);
    if (!deleted) throw new NotFoundError("Packing List file not found");

    void logContainerAudit({
      containerId: id,
      containerNumber: existing.containerNumber,
      userId: who.userId,
      userName: who.userName,
      userEmail: who.userEmail,
      action: "packing_list_delete",
      before: { fileId: deleted.id, fileName: deleted.originalName },
      after: null,
      ip: who.ip,
    });

    return { id };
  },

  async updateCalendarColor(id: string, existing: ExistingContainerRow, calendarColor: string | null, who: Who): Promise<{ id: string }> {
    await saveContainer({ id }, async (client) => {
      const updated = await ContainerPlanningRepository.updateCalendarColor(id, calendarColor, client);
      if (!updated) throw new NotFoundError("Container not found");
    });

    if (existing.calendarColor !== calendarColor) {
      void logContainerAudit({
        containerId: id,
        containerNumber: existing.containerNumber,
        userId: who.userId,
        userName: who.userName,
        userEmail: who.userEmail,
        action: "color_change",
        before: { calendarColor: existing.calendarColor },
        after: { calendarColor },
        ip: who.ip,
      });
    }

    return { id };
  },

  async updateConfirmed(
    id: string,
    existing: ExistingContainerRow,
    confirmedDate: string | null,
    confirmedTime: string | null,
    who: Who,
  ): Promise<{ id: string }> {
    const updated = await ContainerPlanningRepository.updateConfirmed(id, confirmedDate, confirmedTime);
    if (!updated) throw new NotFoundError("Container not found");

    await invalidatePlanningDashboardCache();

    const oldConfirmedTime = existing.confirmedTime ? existing.confirmedTime.slice(0, 5) : null;
    if (existing.confirmedDate !== confirmedDate || oldConfirmedTime !== confirmedTime) {
      void logContainerAudit({
        containerId: id,
        containerNumber: existing.containerNumber,
        userId: who.userId,
        userName: who.userName,
        userEmail: who.userEmail,
        action: "confirmed_change",
        before: { confirmedDate: existing.confirmedDate, confirmedTime: oldConfirmedTime },
        after: { confirmedDate, confirmedTime },
        ip: who.ip,
      });
    }

    return { id };
  },

  async updateDetails(
    id: string,
    existing: ExistingContainerRow,
    details: ContainerDetailsInput,
    who: Who,
  ): Promise<{ id: string; updated: "details"; workbench?: WorkbenchNote }> {
    const { saved: productTypes, workbench } = await saveContainer({ id }, async (client) => {
      const updated = await ContainerPlanningRepository.updateDetails(id, details, client);
      if (!updated) throw new NotFoundError("Container not found");

      // A caller that does not send product types (the Timeline's date editor)
      // leaves them as they are. What comes back can be more than was asked
      // for: the type of a SKU the container holds is always kept.
      return details.productTypes === undefined
        ? existing.productTypes
        : ContainerPlanningRepository.saveProductTypes(id, normalizeContainerProductTypes(details.productTypes), client);
    });

    await invalidatePlanningDashboardCache();

    const beforeSnap = {
      status: fromDbStatus(existing.status), eta: existing.eta,
      factory: existing.factoryName, destWarehouse: existing.destWarehouse,
      cbmCapacity: existing.cbmCapacity, note: existing.note,
      estLoading: existing.estLoading, etdNgb: existing.etdNgb, etaLaxLgb: existing.etaLaxLgb,
      productTypes: existing.productTypes.join(", "),
    };
    const afterSnap = {
      status: fromDbStatus(existing.status), eta: details.eta,
      factory: details.factory ?? null, destWarehouse: details.destination ?? null,
      cbmCapacity: details.cbmCapacity, note: details.note ?? null,
      estLoading: details.estLoading ?? null, etdNgb: details.etdNgb ?? null, etaLaxLgb: details.etaLaxLgb ?? null,
      productTypes: productTypes.join(", "),
    };

    const statusChanged = beforeSnap.status !== afterSnap.status;
    if (statusChanged) {
      void logContainerAudit({
        containerId: id, containerNumber: existing.containerNumber,
        userId: who.userId, userName: who.userName, userEmail: who.userEmail,
        action: "status_change",
        before: { status: beforeSnap.status }, after: { status: afterSnap.status },
        ip: who.ip,
      });
    }
    const etaChanged = beforeSnap.eta !== afterSnap.eta;
    if (etaChanged) {
      void logContainerAudit({
        containerId: id, containerNumber: details.number,
        userId: who.userId, userName: who.userName, userEmail: who.userEmail,
        action: "eta_change",
        before: { eta: beforeSnap.eta }, after: { eta: afterSnap.eta },
        ip: who.ip,
      });
    }
    const otherFields = ["factory", "destWarehouse", "cbmCapacity", "note", "estLoading", "etdNgb", "etaLaxLgb", "productTypes"] as const;
    const otherChanged = otherFields.some((k) => String(beforeSnap[k] ?? "") !== String(afterSnap[k] ?? ""));
    if (otherChanged) {
      void logContainerAudit({
        containerId: id, containerNumber: details.number,
        userId: who.userId, userName: who.userName, userEmail: who.userEmail,
        action: "details_update",
        before: beforeSnap as Record<string, unknown>,
        after: afterSnap as Record<string, unknown>,
        ip: who.ip,
      });
    }

    return { id, updated: "details", ...(workbench ? { workbench } : {}) };
  },

  async updateEta(id: string, existing: ExistingContainerRow, eta: string, who: Who): Promise<{ id: string; workbench?: WorkbenchNote }> {
    const { workbench } = await saveContainer({ id }, async (client) => {
      const updated = await ContainerPlanningRepository.updateEta(id, eta, client);
      if (!updated) throw new NotFoundError("Container not found");
    });

    await invalidatePlanningDashboardCache();

    if (existing.eta !== eta) {
      void logContainerAudit({
        containerId: id, containerNumber: existing.containerNumber,
        userId: who.userId, userName: who.userName, userEmail: who.userEmail,
        action: "eta_change",
        before: { eta: existing.eta }, after: { eta },
        ip: who.ip,
      });
    }

    return { id, ...(workbench ? { workbench } : {}) };
  },

  async updateEtaLaxLgb(
    id: string,
    existing: ExistingContainerRow,
    etaLaxLgbDate: string,
    who: Who,
  ): Promise<{ id: string; workbench?: WorkbenchNote }> {
    const { workbench } = await saveContainer({ id }, async (client) => {
      const updated = await ContainerPlanningRepository.updateEtaLaxLgb(id, etaLaxLgbDate, client);
      if (!updated) throw new NotFoundError("Container not found");
    });

    await invalidatePlanningDashboardCache();

    if (existing.etaLaxLgb !== etaLaxLgbDate) {
      void logContainerAudit({
        containerId: id, containerNumber: existing.containerNumber,
        userId: who.userId, userName: who.userName, userEmail: who.userEmail,
        action: "eta_lax_lgb_change",
        before: { etaLaxLgbDate: existing.etaLaxLgb }, after: { etaLaxLgbDate },
        ip: who.ip,
      });
    }

    return { id, ...(workbench ? { workbench } : {}) };
  },

  async replaceContainer(
    id: string,
    existing: ExistingContainerRow,
    validated: ContainerSaveInput,
    who: Who,
  ): Promise<{ id: string; workbench?: WorkbenchNote }> {
    const { saved: itemsBefore, workbench } = await saveContainer({ id }, async (client) => {
      const locked = await ContainerPlanningRepository.lockContainer(id, client);
      if (!locked) throw new NotFoundError("Container not found");

      const before = await ContainerPlanningRepository.getItemSummary(id, client);

      const stored = await storedSkus(validated.items.map((item) => item.sku), client);
      const items = validated.items.map((item) => ({ ...item, sku: stored(item.sku) }));
      const missingSkus = await ContainerPlanningRepository.findMissingSkus([...new Set(items.map((item) => item.sku))], client);
      if (missingSkus.length > 0) {
        throw new ValidationError(`SKU does not exist in fc_products: ${missingSkus.join(", ")}`);
      }

      await ContainerPlanningRepository.replaceContainerFull(id, { ...validated, items }, client);
      // After the items, so the types of the SKUs just written are included.
      await ContainerPlanningRepository.saveProductTypes(
        id,
        validated.productTypes === undefined ? null : normalizeContainerProductTypes(validated.productTypes),
        client,
      );
      return before;
    });

    await invalidatePlanningDashboardCache();

    const detailsBefore = {
      status: fromDbStatus(existing.status), eta: existing.eta,
    };
    const detailsAfter = {
      status: fromDbStatus(existing.status), eta: validated.eta,
    };
    if (detailsBefore.status !== detailsAfter.status) {
      void logContainerAudit({
        containerId: id, containerNumber: validated.number.trim(),
        userId: who.userId, userName: who.userName, userEmail: who.userEmail,
        action: "status_change",
        before: { status: detailsBefore.status }, after: { status: detailsAfter.status },
        ip: who.ip,
      });
    }
    if (detailsBefore.eta !== detailsAfter.eta) {
      void logContainerAudit({
        containerId: id, containerNumber: validated.number.trim(),
        userId: who.userId, userName: who.userName, userEmail: who.userEmail,
        action: "eta_change",
        before: { eta: detailsBefore.eta }, after: { eta: detailsAfter.eta },
        ip: who.ip,
      });
    }
    if (validated.items.length > 0) {
      const itemsAfter = {
        skuCount: validated.items.length,
        totalQty: validated.items.reduce((s, i) => s + i.qty, 0),
      };
      if (itemsBefore.skuCount !== itemsAfter.skuCount || itemsBefore.totalQty !== itemsAfter.totalQty) {
        void logContainerAudit({
          containerId: id, containerNumber: validated.number.trim(),
          userId: who.userId, userName: who.userName, userEmail: who.userEmail,
          action: "items_update",
          before: itemsBefore as Record<string, unknown>,
          after: itemsAfter as Record<string, unknown>,
          ip: who.ip,
        });
      }
    }

    return { id, ...(workbench ? { workbench } : {}) };
  },

  // ─── Delete ─────────────────────────────────────────────────────────

  async deleteContainer(id: string, who: Who & { role: string | null }): Promise<{ id: string; workbench?: WorkbenchNote }> {
    return oneAtATime(id, () => this.deleteContainerNow(id, who));
  },

  async deleteContainerNow(id: string, who: Who & { role: string | null }): Promise<{ id: string; workbench?: WorkbenchNote }> {
    // Workbench first: a linked container still in Draft there is archived
    // before it goes here. One Workbench keeps (past Draft, or cancelled) is
    // not deleted: the next read from Workbench would bring it straight back.
    if (WorkbenchContainerWriter.isConfigured()) {
      const found = await ContainerPlanningRepository.getContainerForDelete(id, getPrimaryPool());
      if (!found) throw new NotFoundError("Container not found");
      if (found.status === "complete" && !isPOApproverRole(who.role)) {
        throw new ForbiddenError("Only Planner or Admin can delete Stock-in completed containers.");
      }
      const row = await WorkbenchContainerPushRepository.getContainer(id);
      if (row && !staysInDp(row)) {
        const removed = await WorkbenchContainerWriter.remove(row);
        if (removed.status === "not_sent") {
          throw new ValidationError(
            `${removed.reason}, so it cannot be deleted here. Cancel it in Workbench: it then shows here as cancelled, out of every calculation.`,
          );
        }
      }
    }

    const { deletedId, existing } = await withTransaction(async (client) => {
      const found = await ContainerPlanningRepository.getContainerForDelete(id, client);
      if (!found) throw new NotFoundError("Container not found");

      if (found.status === "complete" && !isPOApproverRole(who.role)) {
        throw new ForbiddenError("Only Planner or Admin can delete Stock-in completed containers.");
      }

      const deletedId = await ContainerPlanningRepository.deleteContainerCascade(id, client);
      return { deletedId, existing: found };
    });

    await invalidatePlanningDashboardCache();

    void logContainerAudit({
      containerId: id,
      containerNumber: existing.containerNumber,
      userId: who.userId,
      userName: who.userName,
      userEmail: who.userEmail,
      action: "delete",
      before: {
        status: fromDbStatus(existing.status),
        eta: existing.eta,
        containerNumber: existing.containerNumber,
      },
      ip: who.ip,
    });

    return { id: deletedId };
  },

  // ─── Audit history ──────────────────────────────────────────────────

  listHistory(containerId: string, filters: AuditHistoryFilters): Promise<AuditHistoryRow[]> {
    return ContainerPlanningRepository.listAuditLog(containerId, filters);
  },

  async addHistoryNote(containerId: string, note: string, who: Who): Promise<void> {
    const containerNumber = await ContainerPlanningRepository.getContainerNumber(containerId);
    if (containerNumber === null) throw new NotFoundError("Container not found");

    await logContainerAudit({
      containerId,
      containerNumber,
      userId: who.userId,
      userName: who.userName,
      userEmail: who.userEmail,
      action: "note_added",
      note,
      ip: who.ip,
    });
  },

  async editHistoryNote(noteId: string, containerId: string, note: string, userId: string): Promise<void> {
    const updated = await ContainerPlanningRepository.updateNote(noteId, containerId, note, userId);
    if (!updated) throw new NotFoundError("Note not found");
  },

  async deleteHistoryNote(noteId: string, containerId: string, userId: string): Promise<void> {
    const deleted = await ContainerPlanningRepository.softDeleteNote(noteId, containerId, userId);
    if (!deleted) throw new NotFoundError("Note not found");
  },

  // ─── Container items ────────────────────────────────────────────────

  /**
   * Which of these SKUs `upsertItem` would reject for having no CBM on file.
   * Lets a bulk caller check the whole batch up front instead of discovering
   * the problem partway through and leaving half of it written.
   */
  async findSkusMissingCbm(skus: string[]): Promise<string[]> {
    if (skus.length === 0) return [];
    const stored = await storedSkus(skus);
    const normalized = [...new Set(skus.map(stored))];
    const cbmMap = await ContainerPlanningRepository.getProductCbmMap(normalized);
    return normalized.filter((sku) => !((cbmMap.get(sku) ?? 0) > 0));
  },

  async upsertItem(
    containerId: number,
    masterSku: string,
    qty: number,
    rawCbmUnit: number,
    skuMemo: string | null,
  ): Promise<{ item_id: number; qty: number; allocated_qty: number; cbm_unit: number; total_cbm: number; sku_memo: string | null }> {
    const { saved: result } = await saveContainer({ id: containerId }, async (client) => {
      const normalizedSku = (await storedSkus([masterSku], client))(masterSku);
      let cbmUnit = rawCbmUnit;
      if (cbmUnit <= 0) {
        cbmUnit = (await ContainerPlanningRepository.getProductCbm(normalizedSku, client)) ?? 0;
      }
      if (cbmUnit <= 0) {
        throw new ValidationError("No CBM per unit on file for this SKU. Set it in SKU Master first.");
      }

      const row = await ContainerPlanningRepository.upsertItem(containerId, normalizedSku, qty, cbmUnit, skuMemo, client);
      // A SKU of a product type the container was not set to adds that type.
      await ContainerPlanningRepository.saveProductTypes(containerId, null, client);
      const allocatedQty = await ContainerPlanningRepository.syncRemainingAllocationForContainerItem(client, {
        containerId,
        masterSku: normalizedSku,
        targetQty: qty,
      });

      return { row, allocatedQty };
    });

    await invalidatePlanningDashboardCache();

    return {
      item_id: result.row.id,
      qty,
      allocated_qty: result.allocatedQty,
      cbm_unit: result.row.cbmUnit,
      total_cbm: result.row.totalCbm,
      sku_memo: result.row.skuMemo,
    };
  },

  async updateItem(itemId: number, qty: number, skuMemo: string | null): Promise<{ qty: number; allocated_qty: number; cbm_unit: number; total_cbm: number }> {
    const { saved: result } = await saveItem(itemId, async (client) => {
      const existing = await ContainerPlanningRepository.getItemForUpdate(itemId, client);
      if (!existing) throw new NotFoundError("Item not found");

      const updated = await ContainerPlanningRepository.updateItemQty(itemId, qty, skuMemo, client);
      const allocatedQty = await ContainerPlanningRepository.syncRemainingAllocationForContainerItem(client, {
        containerId: existing.containerId,
        masterSku: existing.masterSku,
        targetQty: qty,
      });

      return { updated, allocatedQty };
    });

    await invalidatePlanningDashboardCache();

    return { qty, allocated_qty: result.allocatedQty, cbm_unit: result.updated.cbmUnit, total_cbm: result.updated.totalCbm };
  },

  async deleteItem(itemId: number): Promise<void> {
    await saveItem(itemId, async (client) => {
      const existing = await ContainerPlanningRepository.getItemForUpdate(itemId, client);
      // DELETE is intentionally idempotent. The dashboard can briefly hold a
      // cached item id after another request already removed the row; treating
      // that stale id as success keeps the cleared cell from rolling back.
      if (!existing) return;

      await ContainerPlanningRepository.deleteRemainingAllocationsForContainerItem(client, {
        containerId: existing.containerId,
        masterSku: existing.masterSku,
      });
      await ContainerPlanningRepository.deleteItem(itemId, client);
    });

    await invalidatePlanningDashboardCache();
  },

  /**
   * Deletes several items of one container as one save.
   *
   * Workbench takes a container whole and refuses it while any SKU in it has
   * no Workbench master product. Deleting such SKUs one request at a time
   * therefore never gets through when there are two or more: each delete is
   * refused for the ones still there (237-CA-SEAT, 2026-12-16: seven dead
   * seat cover part SKUs, cleared by hand). In one save the state Workbench
   * is given has none of them.
   *
   * Like `deleteItem`, an item that is already gone is skipped.
   */
  async deleteItems(itemIds: number[]): Promise<{ deleted: number }> {
    const ids = [...new Set(itemIds)];
    if (ids.length === 0) return { deleted: 0 };
    const containerIds = await ContainerPlanningRepository.getItemContainerIds(ids);
    if (containerIds.length === 0) return { deleted: 0 };
    if (containerIds.length > 1) throw new ValidationError("Selected SKUs must belong to the same container.");

    const { saved: deleted } = await saveContainer({ id: containerIds[0] }, async (client) => {
      let count = 0;
      for (const itemId of ids) {
        const existing = await ContainerPlanningRepository.getItemForUpdate(itemId, client);
        if (!existing) continue;
        await ContainerPlanningRepository.deleteRemainingAllocationsForContainerItem(client, {
          containerId: existing.containerId,
          masterSku: existing.masterSku,
        });
        await ContainerPlanningRepository.deleteItem(itemId, client);
        count += 1;
      }
      return count;
    });

    await invalidatePlanningDashboardCache();
    return { deleted };
  },

  // ─── Auto-fill ──────────────────────────────────────────────────────

  async autoFill(
    containerId: number,
    items: Array<{ sku: string; qty: number }>,
  ): Promise<Array<{ sku: string; item_id: number; qty: number; cbm_unit: number; total_cbm: number; allocated_qty: number }>> {
    const { saved: results } = await saveContainer({ id: containerId }, async (client) => {
      const stored = await storedSkus(items.map((i) => i.sku), client);
      const skus = items.map((i) => stored(i.sku));
      const cbmMap = await ContainerPlanningRepository.getProductCbmMap(skus, client);
      const out: Array<{ sku: string; item_id: number; qty: number; cbm_unit: number; total_cbm: number; allocated_qty: number }> = [];

      for (const item of items) {
        const sku = stored(item.sku);
        const cbmUnit = cbmMap.get(sku) ?? 0;
        if (cbmUnit <= 0) continue;

        const row = await ContainerPlanningRepository.upsertItemForAutoFill(containerId, sku, item.qty, cbmUnit, client);
        const allocatedQty = await ContainerPlanningRepository.syncRemainingAllocationForContainerItem(client, {
          containerId,
          masterSku: sku,
          targetQty: item.qty,
        });

        out.push({ sku, item_id: row.id, qty: item.qty, cbm_unit: row.cbmUnit, total_cbm: row.totalCbm, allocated_qty: allocatedQty });
      }

      if (out.length > 0) await ContainerPlanningRepository.saveProductTypes(containerId, null, client);
      return out;
    });

    await invalidatePlanningDashboardCache();

    return results;
  },

  // ─── Manual allocate / deallocate ───────────────────────────────────

  async allocateStock(containerId: string, allocations: Array<{ stockId: string; qty: number }>): Promise<void> {
    await saveContainer({ id: containerId }, async (client) => {
      const status = await ContainerPlanningRepository.lockContainerStatus(containerId, client);
      if (status === null) throw new NotFoundError("Container not found");
      if (status !== "draft") throw new ConflictError("Available stock can be added only while the container is Draft.");

      const qtyByStockId = new Map<string, number>();
      for (const requested of allocations) {
        qtyByStockId.set(requested.stockId, (qtyByStockId.get(requested.stockId) ?? 0) + requested.qty);
      }

      const stockIds = [...qtyByStockId.keys()];
      const stockRows = await ContainerPlanningRepository.lockAvailableStockForAllocate(stockIds, client);

      if (stockRows.length !== stockIds.length) {
        throw new ValidationError("One or more available stock records were not found.");
      }

      const itemQtyBySku = new Map<string, { qty: number; cbm: number }>();
      for (const stock of stockRows) {
        const requestedQty = qtyByStockId.get(stock.id) ?? 0;
        if (requestedQty > stock.availableQty) {
          throw new ValidationError(`Requested quantity exceeds available quantity for ${stock.masterSku}`);
        }
        const current = itemQtyBySku.get(stock.masterSku);
        itemQtyBySku.set(stock.masterSku, { qty: (current?.qty ?? 0) + requestedQty, cbm: stock.cbm });
      }

      const allocationQtys = stockIds.map((stockId) => qtyByStockId.get(stockId) ?? 0);
      await ContainerPlanningRepository.bulkIncrementAllocations(containerId, stockIds, allocationQtys, client);

      const itemSkus = [...itemQtyBySku.keys()];
      const itemQtys = itemSkus.map((sku) => itemQtyBySku.get(sku)?.qty ?? 0);
      const itemCbms = itemSkus.map((sku) => itemQtyBySku.get(sku)?.cbm ?? 0);
      await ContainerPlanningRepository.bulkIncrementItems(containerId, itemSkus, itemQtys, itemCbms, client);
      await ContainerPlanningRepository.saveProductTypes(containerId, null, client);
    });

    await invalidatePlanningDashboardCache();
  },

  async deallocateStock(allocationIds: string[]): Promise<{ containerId: string; deletedCount: number }> {
    // The container is read first, to save through it; the transaction reads it again under lock.
    const allocated = await ContainerPlanningRepository.lockAllocationsForDeallocate(allocationIds, getPrimaryPool());
    if (allocated.length === 0) throw new NotFoundError("Allocation not found");
    const { saved: containerId } = await saveContainer({ id: allocated[0].containerId }, async (client) => {
      const rows = await ContainerPlanningRepository.lockAllocationsForDeallocate(allocationIds, client);
      if (rows.length !== allocationIds.length) throw new NotFoundError("Allocation not found");

      const containerIds = new Set(rows.map((row) => row.containerId));
      if (containerIds.size !== 1) throw new ValidationError("Selected allocations must belong to the same container.");

      const containerId = rows[0].containerId;
      if (rows.some((row) => row.status !== "draft")) {
        throw new ConflictError("Allocated stock can be removed only while the container is Draft.");
      }

      const removeQtyBySku = new Map<string, number>();
      for (const row of rows) {
        removeQtyBySku.set(row.masterSku, (removeQtyBySku.get(row.masterSku) ?? 0) + row.qty);
      }

      const skus = [...removeQtyBySku.keys()];
      const removeQtys = skus.map((sku) => removeQtyBySku.get(sku) ?? 0);
      const itemQtyBySku = await ContainerPlanningRepository.getItemQtysBySku(containerId, skus, client);
      const inconsistentSku = skus.find((sku) => (itemQtyBySku.get(sku) ?? 0) < (removeQtyBySku.get(sku) ?? 0));
      if (inconsistentSku) {
        throw new ConflictError("Container item quantity is inconsistent with allocated stock.");
      }

      await ContainerPlanningRepository.deleteAllocationsByIds(allocationIds, client);
      await ContainerPlanningRepository.decrementOrDeleteItemsBySku(containerId, skus, removeQtys, client);

      return containerId;
    });

    await invalidatePlanningDashboardCache();

    return { containerId, deletedCount: allocationIds.length };
  },
};
