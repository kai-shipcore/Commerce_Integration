// Code Guide: POST /api/admin/workbench-containers/release-drafts — body { afterId?: string, limit?: number }
//
// One-off (Taeho, 2026-12-18): a draft is DP's alone. The link of 2026-12-18
// put DP's drafts into Workbench; this takes them back out. Each linked DP
// draft whose Workbench container is still DRAFT is archived there and
// unlinked here. A batch answers `nextAfterId` until there are no more; send
// it back to go on.

import { NextRequest } from "next/server";
import { z } from "zod";
import { apiError, apiSuccess, handleApiError } from "@/lib/api-response";
import { guardPermission } from "@/lib/permissions";
import { ContainerPlanningService } from "@/lib/container-planning/service";

const BodySchema = z.object({
  afterId: z.string().regex(/^\d+$/).default("0"),
  limit: z.number().int().min(1).max(50).default(20),
}).strict();

export async function POST(request: NextRequest) {
  const denied = await guardPermission("container-import", "create");
  if (denied) return denied;
  try {
    const parsed = BodySchema.safeParse(await request.json().catch(() => ({})));
    if (!parsed.success) return apiError("Invalid request body", 400);
    return apiSuccess(await ContainerPlanningService.releaseDraftsFromWorkbench(parsed.data.afterId, parsed.data.limit));
  } catch (error) {
    return handleApiError(error);
  }
}
