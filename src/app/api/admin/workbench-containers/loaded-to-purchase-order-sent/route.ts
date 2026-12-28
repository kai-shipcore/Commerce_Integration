// Code Guide: POST /api/admin/workbench-containers/loaded-to-purchase-order-sent
// body { afterId?: string, limit?: number, dryRun?: boolean }
//
// One-off (Taeho, 2026-12-28): Final is Purchase Order Sent in Workbench.
// Final containers saved before that were set to Loaded there. Each linked
// Final container Workbench still holds as Loaded is set to Purchase Order
// Sent. `dryRun` (the default) lists what would move and changes nothing. A
// batch answers `nextAfterId` until there are no more; send it back to go on.

import { NextRequest } from "next/server";
import { z } from "zod";
import { apiError, apiSuccess, handleApiError } from "@/lib/api-response";
import { guardPermission } from "@/lib/permissions";
import { ContainerPlanningService } from "@/lib/container-planning/service";

const BodySchema = z.object({
  afterId: z.string().regex(/^\d+$/).default("0"),
  limit: z.number().int().min(1).max(50).default(20),
  dryRun: z.boolean().default(true),
}).strict();

export async function POST(request: NextRequest) {
  const denied = await guardPermission("container-import", "create");
  if (denied) return denied;
  try {
    const parsed = BodySchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) return apiError("Invalid request body", 400);
    const { afterId, limit, dryRun } = parsed.data;
    return apiSuccess(await ContainerPlanningService.moveLoadedToPurchaseOrderSent(afterId, limit, dryRun));
  } catch (error) {
    return handleApiError(error);
  }
}
