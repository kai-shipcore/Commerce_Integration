-- The product types a container applies to. Until now a container appeared on
-- a product type's page by what it held, so a container holding nothing
-- appeared on every page (planning team, 2026-12-01: the same 12 empty Seat
-- Cover and Car Cover containers on the Floor Mat, Car Cover and Accessories
-- pages). The pages now read this column instead.
--
-- The values are fc_products.category_code values. An empty array means "not
-- set yet": such a container keeps appearing on every page, so nothing
-- disappears before the planning team has set the empty containers by hand.
ALTER TABLE shipcore.fc_containers
  ADD COLUMN IF NOT EXISTS product_types TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE shipcore.fc_containers
  DROP CONSTRAINT IF EXISTS fc_containers_product_types_check;
ALTER TABLE shipcore.fc_containers
  ADD CONSTRAINT fc_containers_product_types_check
    CHECK (product_types <@ ARRAY['CC', 'SC', 'SWC', 'FM', 'AC']::text[]);

-- Containers that already hold SKUs get the types of those SKUs, which is
-- where they appear today. Containers holding nothing stay unset.
--
-- The types are added to whatever is there, not written over it, and every
-- statement here can run twice. That is on purpose: the column was added to
-- the database by hand ahead of the release, to check the screens, and the
-- release runs this file again. A SKU put into a container in between, by code
-- that did not know the column yet, gets its type added then.
UPDATE shipcore.fc_containers c
SET product_types = ARRAY(
  SELECT DISTINCT t FROM unnest(c.product_types || held.codes) AS t ORDER BY t
)
FROM (
  SELECT
    ci.container_id,
    array_agg(DISTINCT UPPER(p.category_code) ORDER BY UPPER(p.category_code)) AS codes
  FROM shipcore.fc_container_items ci
  JOIN shipcore.fc_products p ON p.master_sku = ci.master_sku
  WHERE UPPER(p.category_code) IN ('CC', 'SC', 'SWC', 'FM', 'AC')
  GROUP BY ci.container_id
) held
WHERE held.container_id = c.id
  AND NOT (held.codes <@ c.product_types);
