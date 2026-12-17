// Code Guide: PUT /api/planning/containers/zero-marks
// Sets or clears the "0" a planner typed into Con. Qty cells of one container
// on Demand Planning. A mark is display only: it is not a container item, so
// no quantity changes and nothing is sent to Workbench.

import { NextRequest } from "next/server";
import { z } from "zod";
import { apiSuccess, apiError, handleApiError } from "@/lib/api-response";
import { auth } from "@/lib/auth";
import { guardPlanningMutation } from "@/lib/planning/mutation-permission";
import { ContainerZeroMarkService } from "@/lib/container-zero-marks/service";

const BodySchema = z.object({
  container_id: z.number().int().positive(),
  marks: z.array(z.object({
    master_sku: z.string().trim().min(1),
    marked: z.boolean(),
  })).min(1).max(5000),
});

export async function PUT(req: NextRequest) {
  const denied = await guardPlanningMutation(req, "container-planning", "edit");
  if (denied) return denied;

  const body = await req.json().catch(() => null);
  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return apiError(parsed.error.issues[0]?.message ?? "Invalid body", 400);
  }

  try {
    const session = await auth();
    const result = await ContainerZeroMarkService.save(
      parsed.data.container_id,
      parsed.data.marks,
      session?.user?.id ?? null,
    );
    return apiSuccess(result);
  } catch (error) {
    return handleApiError(error);
  }
}
