import { apiPath } from "@/lib/api-path";
import { MAX_COMPRESSED_FORMULA_INPUT_BYTES, type FormulaConfig } from "@/lib/planning/custom-formulas";

export async function saveLiveFormulas(config: FormulaConfig, pick: (ko: string, en: string) => string): Promise<void> {
  const json = new Blob([JSON.stringify({ formulas: config })], { type: "application/json" });
  const headers: Record<string, string> = { "Content-Type": "application/json", Prefer: "return=minimal" };
  let body = json;
  // Fill Down repeats the same expression with a different SKU on every row.
  if (json.size >= 32 * 1024 && json.size <= MAX_COMPRESSED_FORMULA_INPUT_BYTES && typeof CompressionStream !== "undefined") {
    body = await new Response(json.stream().pipeThrough(new CompressionStream("gzip"))).blob();
    headers["Content-Encoding"] = "gzip";
  }

  let response: Response;
  try {
    response = await fetch(apiPath("/api/planning/custom-formulas"), { method: "PUT", headers, body });
  } catch {
    throw new Error(pick("서버에 연결할 수 없습니다. 네트워크 연결을 확인하세요.", "Could not reach the server. Check your connection."));
  }
  if (response.status === 401 || (response.redirected && new URL(response.url).pathname.endsWith("/auth/signin"))) {
    throw new Error(pick("로그인이 만료되었습니다. 새 탭에서 다시 로그인하세요.", "Your session expired. Sign in again in another tab."));
  }
  if (response.status === 204) return;
  const result = await response.json().catch(() => null);
  if (response.ok && result?.success === true && Array.isArray(result.data)) return;

  let reason: string;
  if (response.status === 403) {
    reason = pick("수요 계획 수정 권한이 필요합니다.", "Demand Planning edit permission is required.");
  } else if (response.status === 413) {
    reason = pick("수식 데이터가 서버의 요청 크기 제한을 초과했습니다.", "The formula data exceeds the server’s request size limit.");
  } else if (response.status === 503) {
    reason = pick("저장 서비스가 일시적으로 중단되었습니다.", "The save service is temporarily unavailable.");
  } else if (response.status === 504) {
    reason = pick("서버가 응답 시간 안에 저장을 확인하지 못했습니다.", "The server timed out before confirming the save.");
  } else if (response.status < 500 && typeof result?.error === "string") {
    reason = result.error;
  } else if (response.ok) {
    reason = pick("서버가 저장 완료를 확인하지 않았습니다.", "The server did not confirm the save.");
  } else {
    reason = pick("서버가 수식 저장 요청을 처리하지 못했습니다.", "The server could not process the formula save.");
  }
  const requestId = response.headers.get("x-request-id") ?? result?.requestId;
  throw new Error([reason, `(HTTP ${response.status})`, requestId && `ID ${requestId}`].filter(Boolean).join(" "));
}
