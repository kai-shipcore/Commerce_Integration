-- A container cancelled in Workbench stays in DP as cancelled, out of every
-- calculation (planning team, 2026-12-18). Until now DP had no such status:
-- a cancelled container kept counting as inbound stock.
--
-- Alone in its migration: a new enum value cannot be used in the transaction
-- that adds it.
ALTER TYPE shipcore.fc_container_status ADD VALUE IF NOT EXISTS 'cancelled';
