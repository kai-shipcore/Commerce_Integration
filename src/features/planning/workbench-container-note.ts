// A container save answers with `data.workbench` when the container is saved
// in Demand Pilot but is not in Workbench as saved: it has no destination
// warehouse, Workbench lacks that warehouse, or Workbench cannot take the
// change (set back to Draft, deleted). A save Workbench refuses is not this:
// that one fails, and its reason is the error the save shows.

import { toast } from "sonner";

type Pick = (ko: string, en: string) => string;

/** The reason as Workbench or the server words it; null when Workbench has the container as saved. */
export function workbenchContainerNote(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const note = (data as { workbench?: unknown }).workbench;
  if (!note || typeof note !== "object") return null;
  const { status, reason } = note as { status?: unknown; reason?: unknown };
  if (status !== "not_sent") return null;
  return typeof reason === "string" && reason ? reason : "";
}

/** Shows the note as a warning. `data` is the save response's `data`. */
export function warnIfNotInWorkbench(data: unknown, pick: Pick): void {
  const reason = workbenchContainerNote(data);
  if (reason === null) return;
  toast.warning(pick("저장했지만 Workbench에는 반영되지 않았습니다", "Saved, but not in Workbench"), {
    description: reason || undefined,
    duration: 10_000,
  });
}
