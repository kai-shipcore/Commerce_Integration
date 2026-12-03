-- Fixed Size: a product whose size does not change, so it is never sold as a
-- Custom SKU (planning team, 2026-12-02). The planning team ticks it on the
-- SKU Master page. When such a SKU sells out, its sales fall for lack of
-- stock, not for lack of demand, so Demand Planning keeps planning it on the
-- T.Avg current it had before it sold out. Until now the team did this by
-- hand, registering a floor on the Min Sales page.
ALTER TABLE shipcore.fc_products
  ADD COLUMN IF NOT EXISTS fixed_size BOOLEAN NOT NULL DEFAULT FALSE;

-- One row per Fixed Size SKU, rewritten once per planning day (Los Angeles)
-- by the first Demand Planning Sync of that day.
--
-- reference_value is the T.Avg current carried over from the day before: the
-- calculated value while the SKU is not held, the frozen value while it is.
-- stage is NULL while the SKU is not held. Held: 0 = out of stock (red), then
-- one step per week back in stock without sales recovering: 1 orange,
-- 2 yellow, 3 green, 4 blue, 5 indigo, 6 violet, where it stays.
CREATE TABLE IF NOT EXISTS shipcore.fc_sales_hold (
  master_sku      VARCHAR(128) PRIMARY KEY
    REFERENCES shipcore.fc_products(master_sku) ON UPDATE CASCADE ON DELETE CASCADE,
  reference_value NUMERIC(14,4) NOT NULL,
  stage           SMALLINT,
  held_since      DATE,
  restocked_on    DATE,
  evaluated_on    DATE NOT NULL,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fc_sales_hold_stage_check CHECK (stage IS NULL OR stage BETWEEN 0 AND 6),
  CONSTRAINT fc_sales_hold_held_since_check CHECK ((stage IS NULL) = (held_since IS NULL))
);
