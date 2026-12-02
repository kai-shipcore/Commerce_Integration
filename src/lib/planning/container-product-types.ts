/**
 * The product types a container applies to (`fc_containers.product_types`).
 *
 * A container used to appear on a product type's page only by what it held:
 * a SKU of that type put it there, and a container holding nothing appeared
 * on every page, because there was nothing to go by (planning team,
 * 2026-12-01: the same 12 empty Seat Cover and Car Cover containers on the
 * Floor Mat, Car Cover and Accessories pages). The setting is now stored on
 * the container and the pages read it.
 *
 * The values are `fc_products.category_code` values, so a SKU's type and a
 * container's types compare directly.
 */
export const CONTAINER_PRODUCT_TYPES = ["CC", "SC", "SWC", "FM", "AC"] as const;

export type ContainerProductType = (typeof CONTAINER_PRODUCT_TYPES)[number];

export const CONTAINER_PRODUCT_TYPE_LABELS: Record<ContainerProductType, string> = {
  CC: "Car Cover",
  SC: "Seat Cover",
  SWC: "Steering Wheel",
  FM: "Floor Mat",
  AC: "Accessories",
};

const VALID = new Set<string>(CONTAINER_PRODUCT_TYPES);

export function isContainerProductType(value: unknown): value is ContainerProductType {
  return typeof value === "string" && VALID.has(value);
}

/** Upper-cases, drops anything that is not a product type, removes
 *  duplicates, and returns the rest in the fixed order above, so the same
 *  selection always reads and compares the same. */
export function normalizeContainerProductTypes(values: readonly unknown[] | null | undefined): ContainerProductType[] {
  const selected = new Set(
    (values ?? []).map((value) => (typeof value === "string" ? value.trim().toUpperCase() : "")),
  );
  return CONTAINER_PRODUCT_TYPES.filter((type) => selected.has(type));
}
