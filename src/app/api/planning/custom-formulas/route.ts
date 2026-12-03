// Code Guide: shared Custom/Calc columns for the Demand Planning Live tab.
// Everyone with read access receives the same values; only users with the
// demand-planning edit permission may replace them.

import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { apiError, apiSuccess, handleApiError, withErrorHandler } from "@/lib/api-response";
import { MAX_COMPRESSED_FORMULA_INPUT_BYTES } from "@/lib/planning/custom-formulas";
import { guardPermission } from "@/lib/permissions";
import { PlanningCustomFormulasService } from "@/lib/planning-custom-formulas/service";

export async function GET() {
  try {
    const denied = await guardPermission("demand-planning", "read");
    if (denied) return denied;
    return apiSuccess({ data: await PlanningCustomFormulasService.get() });
  } catch (error) {
    return handleApiError(error);
  }
}

const unzip = promisify(gunzip);

export const PUT = withErrorHandler(async (request: Request) => {
  const denied = await guardPermission("demand-planning", "edit");
  if (denied) return denied;
  const encoding = request.headers.get("content-encoding")?.toLowerCase();
  if (encoding && encoding !== "identity" && encoding !== "gzip") {
    return apiError("Unsupported formula request encoding.", 415);
  }
  let body;
  try {
    body = encoding === "gzip"
      ? JSON.parse((await unzip(Buffer.from(await request.arrayBuffer()), { maxOutputLength: MAX_COMPRESSED_FORMULA_INPUT_BYTES })).toString("utf8"))
      : await request.json();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ERR_BUFFER_TOO_LARGE") {
      return apiError("The expanded formula request is too large.", 413);
    }
    return apiError("The formula request could not be read. Please retry the save.", 400);
  }
  const data = await PlanningCustomFormulasService.save(body?.formulas);
  if (request.headers.get("prefer") === "return=minimal") {
    return new Response(null, { status: 204, headers: { "Preference-Applied": "return=minimal" } });
  }
  return apiSuccess({ data });
});
