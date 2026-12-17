// Code Guide: POST /api/planning/containers/items
// Creates or replaces one fc_container_items row for a SKU in a container.
// If remaining available stock exists for that SKU, the matching allocation
// rows are synchronized in the same transaction.
//
// DELETE /api/planning/containers/items?ids=1,2,3
// Deletes several items of one container as one save, so SKUs Workbench
// refuses can be taken out together (one at a time, each delete is refused
// for the ones still in the container).

import { NextRequest } from "next/server";
import { z } from "zod";
import { apiSuccess, apiError, handleApiError } from "@/lib/api-response";
import { guardPlanningMutation } from "@/lib/planning/mutation-permission";
import { ContainerPlanningService } from "@/lib/container-planning/service";

const BodySchema = z.object({
  container_id: z.number().int().positive(),
  master_sku: z.string().min(1),
  qty: z.number().int().min(0),
  cbm_unit: z.number().min(0).default(0),
  sku_memo: z.string().optional(),
});

export async function POST(req: NextRequest) {
  const denied = await guardPlanningMutation(req, "container-planning", "edit");
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return apiError(parsed.error.issues[0]?.message ?? "Invalid body", 400);
  }

  const { container_id, master_sku, qty, cbm_unit, sku_memo } = parsed.data;

  try {
    const result = await ContainerPlanningService.upsertItem(container_id, master_sku, qty, cbm_unit, sku_memo ?? null);
    return apiSuccess(result);
  } catch (error) {
    return handleApiError(error);
  }
}

const MAX_ITEMS_PER_DELETE = 500;

export async function DELETE(req: NextRequest) {
  const denied = await guardPlanningMutation(req, "container-planning", "delete");
  if (denied) return denied;

  const raw = new URL(req.url).searchParams.get("ids") ?? "";
  const parts = raw.split(",").map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return apiError("ids is required", 400);
  if (parts.length > MAX_ITEMS_PER_DELETE) return apiError(`At most ${MAX_ITEMS_PER_DELETE} items can be deleted at once`, 400);
  if (!parts.every((part) => /^\d+$/.test(part))) return apiError("Invalid id", 400);

  try {
    const result = await ContainerPlanningService.deleteItems(parts.map(Number));
    return apiSuccess(result);
  } catch (error) {
    return handleApiError(error);
  }
}
