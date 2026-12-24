// Code Guide: PATCH /api/planning/products/[sku] — the planning dashboard's
// T.Avg overrides for a SKU. It used to save the inline CBM edit too: CBM is
// Workbench's now and is edited there, so a request naming cbm_per_unit is a
// 400. Controller layer only: delegates to PlanningDashboardService.

import { getIp } from "@/lib/audit";
import { guardPermission } from "@/lib/permissions";
import { PlanningDashboardService } from "@/lib/planning-dashboard/service";
import { apiSuccess, handleApiError } from "@/lib/api-response";

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ sku: string }> },
) {
  try {
    const { sku } = await params;
    const body = await req.json() as { cbm_per_unit?: unknown; total_avg_prev_override?: unknown; total_avg_real_override?: unknown; total_avg_curr_override?: unknown };
    const isAverageOverride = ["total_avg_prev_override", "total_avg_real_override", "total_avg_curr_override"]
      .some((field) => Object.prototype.hasOwnProperty.call(body, field));
    const denied = await guardPermission("demand-planning", isAverageOverride ? "create" : "edit");
    if (denied) return denied;
    if (Object.prototype.hasOwnProperty.call(body, "total_avg_prev_override")) {
      const result = await PlanningDashboardService.updateTotalAvgPrevOverride(sku, body.total_avg_prev_override, getIp(req.headers));
      return apiSuccess({ total_avg_prev_override: result.totalAvgPrevOverride });
    }
    if (Object.prototype.hasOwnProperty.call(body, "total_avg_real_override")) {
      const result = await PlanningDashboardService.updateTotalAvgRealOverride(sku, body.total_avg_real_override, getIp(req.headers));
      return apiSuccess({ total_avg_real_override: result.totalAvgRealOverride });
    }
    if (Object.prototype.hasOwnProperty.call(body, "total_avg_curr_override")) {
      const result = await PlanningDashboardService.updateTotalAvgCurrentOverride(
        sku,
        body.total_avg_curr_override,
        getIp(req.headers),
      );
      return apiSuccess({ total_avg_curr_override: result.totalAvgCurrentOverride });
    }
    return PlanningDashboardService.updateProductCbm();
  } catch (error) {
    return handleApiError(error);
  }
}
