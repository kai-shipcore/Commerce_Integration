// Code Guide: GET  /api/admin/workbench-containers/link — containers with no Workbench id yet, by DP status
//             POST /api/admin/workbench-containers/link — link the next batch: body { afterId?: string, limit?: number }
//
// One-off, for the move of container saves onto Workbench's container API
// (2026-12-18). Every save links its container as it goes; this links the
// ones nobody has saved since, and puts DP's drafts into Workbench. A batch
// answers `nextAfterId` until there are no more containers to look at; send
// it back to go on. Containers that fail are listed and skipped, so a run
// ends whatever they hold.

import { NextRequest } from "next/server";
import { z } from "zod";
import { apiError, apiSuccess, handleApiError } from "@/lib/api-response";
import { guardPermission } from "@/lib/permissions";
import { ContainerPlanningService } from "@/lib/container-planning/service";

const BodySchema = z.object({
  afterId: z.string().regex(/^\d+$/).default("0"),
  limit: z.number().int().min(1).max(50).default(20),
}).strict();

export async function GET() {
  const denied = await guardPermission("container-import", "create");
  if (denied) return denied;
  try {
    return apiSuccess({ unlinked: await ContainerPlanningService.countUnlinkedContainers() });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  const denied = await guardPermission("container-import", "create");
  if (denied) return denied;

  const parsed = BodySchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return apiError(parsed.error.issues.map((issue) => issue.message).join("; "), 400);

  try {
    return apiSuccess(await ContainerPlanningService.linkContainersToWorkbench(parsed.data.afterId, parsed.data.limit));
  } catch (error) {
    return handleApiError(error);
  }
}
