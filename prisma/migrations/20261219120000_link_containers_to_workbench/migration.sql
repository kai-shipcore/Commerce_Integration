-- Which Workbench container a DP container is saved as (planning team,
-- 2026-12-18: Workbench is the only place a container is written; DP keeps its
-- tables as a copy to read).
--
-- workbench_container_id is Workbench's id for it, set by the first save that
-- reaches Workbench. With it a renamed container stays the same container
-- there; the old import matched by number, so a rename made a second one.
-- workbench_updated_at is the updatedAt Workbench gave that save, for telling
-- later whether Workbench has changed it since.
--
-- Both are empty until a container is saved, or linked by the backfill.
-- Every statement can run twice.
ALTER TABLE shipcore.fc_containers
  ADD COLUMN IF NOT EXISTS workbench_container_id UUID NULL,
  ADD COLUMN IF NOT EXISTS workbench_updated_at TIMESTAMPTZ NULL;

CREATE UNIQUE INDEX IF NOT EXISTS fc_containers_workbench_container_id_uk
  ON shipcore.fc_containers (workbench_container_id)
  WHERE workbench_container_id IS NOT NULL;
