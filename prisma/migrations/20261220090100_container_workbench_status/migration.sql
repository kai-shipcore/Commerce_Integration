-- Workbench's own status of a container, as read from it (DRAFT,
-- PURCHASE_ORDER_SENT, CONTAINER_LIST_SENT, PACKING_LIST_CONFIRMED,
-- CARGO_LOADED, IN_TRANSIT, ARRIVED, RECEIVING, RECEIVED, CANCELLED).
--
-- DP's `status` has four steps and Workbench's has ten. The screens show
-- Workbench's; `status` stays as the step the calculations count the
-- container in. Null until the container is first read from Workbench.
ALTER TABLE shipcore.fc_containers
  ADD COLUMN IF NOT EXISTS workbench_status TEXT NULL;
