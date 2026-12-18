// Code Guide: POST /api/admin/workbench-containers/pull — read containers changed in Workbench into DP now
//
// The screens that read containers (Container Planning, Container Timeline,
// Demand Planning) run the same pull when they open, at most once a minute.
// This runs it at once and answers what it did with each container: added,
// updated, deleted (a draft archived in Workbench), skipped or failed.

import { apiSuccess, handleApiError } from "@/lib/api-response";
import { guardPermission } from "@/lib/permissions";
import { WorkbenchContainerPullService } from "@/lib/workbench-container-pull/service";

export async function POST() {
  const denied = await guardPermission("container-import", "create");
  if (denied) return denied;
  try {
    return apiSuccess({ data: await WorkbenchContainerPullService.pull() });
  } catch (error) {
    return handleApiError(error);
  }
}
