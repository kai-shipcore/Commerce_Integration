-- A 0 typed into a Con. Qty cell on Demand Planning stays in the cell
-- (planning team, 2026-12-17). It says "a quantity was here and we took it
-- out", and nothing else: the cell holds no item, and the 0 is in no quantity,
-- CBM, chain figure or Workbench send.
--
-- It is kept apart from fc_container_items on purpose. An item row with qty 0
-- would be read by everything that reads a container: the Workbench send, the
-- Container Planning list, the product types a container cannot untick.
--
-- Every statement can run twice.
CREATE TABLE IF NOT EXISTS shipcore.fc_container_zero_marks (
  container_id BIGINT      NOT NULL
               REFERENCES shipcore.fc_containers(id) ON DELETE CASCADE,
  master_sku   TEXT        NOT NULL,
  created_by   TEXT        NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (container_id, master_sku)
);

-- The same mark on a Demand Planning tab. A tab's quantities are its own rows,
-- and a row with qty 0 already means "this tab ships none of this SKU here";
-- zero_mark says the 0 was typed and is to be shown.
ALTER TABLE shipcore.fc_planning_scenario_items
  ADD COLUMN IF NOT EXISTS zero_mark BOOLEAN NOT NULL DEFAULT false;
