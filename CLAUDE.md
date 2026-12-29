# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev        # Start dev server (Next.js)
npm run build      # Production build
npx eslint .       # Lint

npx prisma migrate dev          # Run pending migrations
npx prisma migrate dev --name <name>  # Create + run a new migration
npm run db:seed                 # Seed local database (tsx prisma/seed.ts)
npx prisma studio               # Open Prisma Studio
```

On Windows, use `start-dev.cmd` instead of `npm run dev` if PowerShell execution policy blocks the script.

## Architecture Overview

**Demand Pilot** is a Next.js 16 (App Router) internal operations workspace for managing SKU master data, sales records, inventory snapshots, collections, and marketplace integrations.

### Two-Database Pattern

The app writes to a **primary PostgreSQL database** (via Prisma) and reads from a **separate external lookup database** (Supabase) for master SKU resolution, inventory snapshots, and order feeds.

- `DATABASE_URL` — Prisma (primary, all writes)
- `SUPABASE_LOOKUP_DATABASE_URL` — external read-only lookup DB (`src/lib/db/supabase-lookup.ts`)

Pages that depend on the lookup DB (Inventory, Orders) will fail gracefully if that connection is missing.

### Sync Pipelines

Several pages pull from the Supabase lookup DB (or reconcile purely within the primary DB) into `shipcore.*`. Not exhaustive — these are the ones documented so far:

| Page(s) | Reads from | Writes to |
|---|---|---|
| Velocity (`/velocity`) | Supabase `ecommerce_data.vw_sales_order_items_link_new`, `sales_orders` | `shipcore.fc_velocity_link_snapshot`, `fc_velocity_custom_snapshot` |
| Demand Planning dashboard, SKU Forecasts, OOS Impact | Workbench's stock through Supabase (`workbench_public.inventory_view`, `workbench_platform_mirror.shiphero_warehouse_product_view`; see "Stock is Workbench's"), Supabase `ecommerce_data.vw_coverland_inventory_history`, and (via the Velocity sync it runs first) `vw_sales_order_items_link_new` / `_custom_new` | `shipcore.fc_velocity_link_snapshot`, `fc_velocity_custom_snapshot`, `fc_stats`, `fc_stats_custom`, `fc_inventory_history_snapshot`, `fc_products` (backfill only) |
| SKU Master admin (`/planning/sku-master`) | Supabase `ecommerce_data.coverland_inventory_by_warehouse` | `shipcore.fc_products` |
| Transit Stock (`/planning/transit-stock`) | primary `fc_transit_records` only | `fc_stats.transit_stock`, `fc_stats_custom.transit_stock` |
| Every container save (not the Sync: Container Planning, Container Timeline, the Demand Planning grid, Apply to Live) | what the save changes in the container | **Workbench** container API, `POST/PATCH /api/v1/inbound-containers` (external, via `WORKBENCH_API_*`), then primary `fc_containers`, `fc_container_items` |
| Opening Container Planning, Container Timeline or Demand Planning (at most once a minute) | **Workbench** `GET /api/v1/inbound-containers`, `/inbound-container-items` | primary `fc_containers`, `fc_container_items` (DP's copy) |
| Demand Planning Sync (same job, outbound, after the refresh) | the dashboard's T.Avg current for every active SKU | **Workbench** `POST /api/v1/master-product-sales-rates/import` (external, via `WORKBENCH_API_*`) |

- The Demand Planning row is **one shared pipeline** (`DemandPlanningService.refreshStats()`, queued via `PlanningStatsRefreshService`) triggered from three different pages' "Sync" buttons — clicking any of them runs the identical job, not three separate ones.
- That pipeline's **Step 0 runs the Velocity snapshot sync** (`VelocityService.runSync(false)`, the same incremental pull as the Velocity page's Sync button) before aggregating sales into `fc_stats`. It did not always: the sales columns used to be computed from whatever snapshot the Velocity page had last pulled, so a user who synced Velocity and then compared it with Demand Planning saw different numbers for the same SKU and windows (`CC-CC-15-DGCH05-BKRD-STR`, 11/02: West 7D 4 vs Velocity 8 — the planning stats had been built on a 10/28 snapshot). If the Velocity lock is held by a concurrent sync, Step 0 retries for up to 3 minutes, then proceeds on the existing snapshot and sets `velocitySnapshotStale` in the job result; the dashboard toolbar shows a separate `Sales <time>` next to `Synced <time>` whenever the two differ.
- Comparing the two pages by hand: Velocity's "Total Sales" includes Amazon FBA; Demand Planning splits it out, so compare against **West + FBA**. Both count `order_type IN ('sales', 'preorder')` and use the same windows (ending at today − 2, inclusive).
- **Pre-orders count as sales** on both pages (since 2026-11-03). A pre-order is a unit sold while the SKU was out of stock, so Velocity Sales = `sales + preorder`, Velocity TTM = `ttm + ttm_preorder`, and the Demand Planning West/FBA/East 90/60/30/15/7 columns follow the same split. The `W Pre 30D` / `E Pre 30D` / `FBA Pre 30D` columns stay as a *breakdown* of the 30D column, not an extra bucket: the 30D-average and daily-average formulas no longer add them on top. The Velocity Pre-Order mode and OOS Impact still read `preorder` / `ttm_preorder` on their own.
- **Reference sales: a SKU can be planned on a percent of another SKU's sales** (planning team, 2026-11-18; `src/lib/planning/reference-sales.ts`). This is how a new colour with no history is planned: Car Cover Fabric 03 `-BK` on 30% of `-GR`, Seat Cover `-IB` on 30% of `-BE`.
  - **The calculation:** on the Demand Planning dashboard each sales figure is the higher of the SKU's own and the percent of the same figure on the reference SKU, rounded to a whole unit per window and per bucket (West, East, FBA separately); the three stored `*_prev` averages take the same max unrounded. The reference SKU is not reduced. Once the SKU outsells the share on its own, its own figure shows, so a rule never has to be removed.
  - **Where rules live:** both on the Min Sales page (`/planning/min-sales`). A *colour rule* (`fc_sales_reference_color_rules`: category, optional fabric / material, colour → reference colour, percent) covers every SKU of that colour, including ones added later; the pair is the same SKU with the colour segment (second to last) swapped. A *per-SKU reference* (`fc_sku_min_sales.reference_sku` / `reference_pct`) wins over a colour rule. Colour rules exist for CC and SC only — Floor Mat SKUs have no colour segment.
  - **Fabric 03 BK → GR used to be hardcoded** (`car-cover-reference-sales.ts`). It is now the first colour rule, seeded by the migration, so deleting that row on the page turns it off.
  - **It is applied on read**, so `fc_stats` and the Velocity page keep the SKU's own sales — a SKU showing 0 on Velocity and 15 on Demand Planning is this rule, not a sync gap. The row carries `sales_reference_sku` / `sales_reference_pct` and a blue percent mark next to the Master SKU when it applies.
  - **The reference row has to be on the grid:** one that is inactive or filtered off gives nothing. A reference is read at its own sales, never at what it references in turn (no chains).
  - `fc_sku_min_sales.min_total_avg_curr` is nullable since this change: a registration is a fixed T.Avg floor, a reference, or both.
- That pipeline's `fc_products` backfill (`SkuMasterRepository.insertMissingProducts`) is **insert-only**: it fills in a `fc_products` row for any master SKU seen in inventory/velocity data that doesn't have one yet, but never touches a row that already exists — so it can't undo a manual deactivation. The SKU Master admin page's own sync (`upsertProductsFromSync`) is a true upsert that fills in blank `product_name` / `category` on existing rows, but it **no longer touches `status`** on conflict either. It used to force `status = 'active'`, so every manual Inactive was silently reverted by the next "Sync Inventory" click (reported 2026-11 for `CC-03-CLSS-J-GR-1TO`). Consequence: a SKU that was deactivated and later reappears in inventory stays inactive until someone sets it back to Active via Edit.
- **Every Active SKU is on the grid, with or without stock and sales** (planning team, 2026-12-03). The grid lists `fc_stats` / `fc_stats_custom` rows, and the refresh only wrote one for a SKU found in the inventory feed or the sales snapshot. A product registered ahead of its first container had neither, so it was missing, and its container quantity with it (11 floor mats on `10-CA-FLOOR`; 23 Active SKUs in all). Step 1a (`insertMissingStatsRows`) now inserts a zero row for every Active `fc_products` SKU that has none, before the transit reconciliation. Insert-only, and it runs in the Sync: a SKU set to Active shows after the next Sync, not at once. The job result counts them as `statsRowsAdded`.
- **A container is written in Workbench first, then in DP** (Taeho; save-time since 2026-12-16, through Workbench's container API since 2026-12-18; `saveContainer` in `src/lib/container-planning/service.ts`, `WorkbenchContainerWriter` in `src/lib/workbench-container-push/writer.ts`). Workbench is where a container is written. DP's container tables are a copy that every DP screen still reads, plus the fields Workbench has no place for (factory, loading and confirmed dates, SKU memo, product types, packing list, remaining-stock allocations, zero marks).
  - **Workbench's changes are read back when a screen opens** (planning team, 2026-12-18; `WorkbenchContainerPullService` in `src/lib/workbench-container-pull/`). Container Planning, the Timeline and Demand Planning call `pullIfDue()` before they read: at most once a minute, waited for at most 8 seconds (a slower pull goes on and the screen reads DP as it is; a failed one is logged). It lists every Workbench container, archived ones included, and reads the items of each one whose `updatedAt` differs from `workbench_updated_at`. `POST /api/admin/workbench-containers/pull` runs it at once and lists what it did.
    - **What it sets:** number, Workbench's status (`workbench_status`) and DP's step (`status`), destination (Workbench's warehouse matched back to a DP code by name; DP's code stays when it already is that warehouse), the warehouse and LA / Long Beach arrival days, CBM capacity (DP's stays when Workbench has none), note, calendar colour and the item list. A SKU whose quantity changed keeps its line, so its memo and allocations stay (trimmed to the new quantity); product types are filled from the items.
    - **Containers made in Workbench are added once they are past Draft**, with the DP-only fields empty. DP containers Workbench never had (the 36 completed ones) are left alone. A number another DP container holds is skipped and reported.
    - **One at a time with the saves** (`oneAtATime`, `src/lib/container-planning/one-at-a-time.ts`), and only when Workbench's `updatedAt` is still newer than DP's when the container's turn comes.
    - **A DP save does not catch DP up on what staff changed in Workbench.** When Workbench's `updatedAt` read before the save differs from the one DP recorded, the save leaves `workbench_updated_at` empty, so the next pull reads the container.
  - **The screens show Workbench's status as it is** (`workbench_status`, `src/lib/planning/workbench-container-status.ts`, in Workbench's words). The calculations count each in one of DP's steps (`DP_STATUS_FOR_WORKBENCH`): Draft as `draft`; Purchase Order Sent, Container List Sent, Packing List Confirmed and Loaded as `packing_received` (Final); Shipped as `shipped`; Arrived, Receiving and Received as `complete`. A container no screen has read since has no `workbench_status` and shows DP's step.
  - **Final is from the purchase order on** (Taeho, 2026-12-28; `workbenchStatusForFinal`). A container counts as coming once its purchase order is sent, as Workbench counts it.
    - **Setting a container Final in DP moves it to Purchase Order Sent** in Workbench. It was Loaded until then, which said the cargo was on the ship the day the order went out.
    - **A Final status Workbench already holds is kept.** DP's Final is four statuses there, and a save that sets Final sends no status when Workbench is on any of them. Back from Shipped or later, Final is Loaded.
    - **Purchase Order Sent and Container List Sent used to count as `draft`**, so a container staff moved to either dropped out of Inbound Qty, the Containers List and Next ETA here.
    - **The sheet import cannot send these.** The whole-container import takes no status before Loaded and replaces the one it finds, so a Final container Workbench holds before Loaded is left out of it (`EARLIER_THAN_IMPORT_TAKES`) and goes back to Workbench's values on the next pull. A Final container the import creates in Workbench is still created as Loaded.
    - **Containers saved as Loaded before this were not changed.** They are Final here either way.
  - **A container cancelled in Workbench stays here as `cancelled`** (a value of `fc_container_status` since 2026-12-18), out of every calculation: the grid's columns and chain, Copy Live, the home page, Inbound. It is listed with the completed ones on Container Planning and locked like them, and is not on the Timeline. Any save to it is refused. A query that reads inbound containers with `status <> 'complete'` has to leave `cancelled` out too.
  - **Workbench first, then DP.** The write is run once in a transaction that is rolled back, to read the container as the change leaves it. Workbench is given the change; only when it accepts is the write run for real, with Workbench's id for the container (`fc_containers.workbench_container_id`) and the `updatedAt` it answered (`workbench_updated_at`).
  - **What is sent is what the save changed**, not the whole container. A field goes out when it differs between the container before and after the save and Workbench holds something else; the item list goes out as Workbench holds it with this save's SKUs changed in it; the route goes out with Workbench's stops kept by location and only the LA / Long Beach arrival and the warehouse arrival set. So a stop, a time or another SKU's quantity changed in Workbench is not overwritten. A container's first save (no Workbench id, or one Workbench no longer knows) finds it by number and sends every field DP keeps, once.
  - **A draft is DP's alone until it leaves Draft** (Taeho, 2026-12-18; `staysInDp` in the service). A draft with no Workbench id is saved and deleted here without a word to Workbench: it is a plan still being worked out, and Workbench staff should not see it. Its first save past Draft makes it in Workbench with everything DP keeps (`packing_received` → `PURCHASE_ORDER_SENT`, `shipped` → `IN_TRANSIT`, `complete` → `ARRIVED`; Workbench creates every container as `DRAFT`, so it is created and then moved). The pull adds no Workbench container that is in `DRAFT`, reads no linked one still in `DRAFT`, and matches no draft by number.
    - **For one day drafts were written too** (2026-12-18, #60): the link put DP's 55 drafts into Workbench. `POST /api/admin/workbench-containers/release-drafts` archives each one still in `DRAFT` there and unlinks it here; a DP container whose Workbench one is archived is unlinked by the pull. An archived number stays taken in Workbench, and the draft's first save past Draft brings that container back.
  - **Workbench's rules now apply to DP saves.** Each is refused with Workbench's reason (400) and nothing is saved here: setting a container back to Draft; adding a SKU Workbench has no master product for, or a draft product, to any container; changing items from `IN_TRANSIT` on (set it back to Final first); removing the last item of a container past Draft; any change to a cancelled container. A draft Workbench has already moved forward is left there by DP. A container Workbench is receiving stays as it is when DP sets it complete.
  - **Every write carries `expectedUpdatedAt`**, the `updatedAt` read just before it. A change made in Workbench between the read and the write answers 409, and the save is tried once more on a fresh read; a second 409 is a 409 to the screen.
  - **Deleting:** a container Workbench keeps cannot be deleted here (400): one past Draft there, or cancelled. Deleting DP's copy would only have the next pull add it back, so it is cancelled in Workbench instead and then shows here as cancelled. Container Planning shows that in place of the Delete button, and the status dialog offers no step back that Workbench refuses (`workbenchRevertBlock`: back to Draft for a container Workbench has, any step back once it is receiving). A linked container still in `DRAFT` in Workbench is archived there first (`WorkbenchContainerWriter.remove`); it keeps its number there, and a container of that number saved past Draft brings the archived one back. A draft that is DP's alone, and a container Workbench never had, are deleted here as before.
  - **A renamed container stays the same container** in Workbench (`PATCH containerNumber`), once it is linked.
  - **Linking the existing containers:** `GET /api/admin/workbench-containers/link` counts containers with no Workbench id; `POST` with `{ afterId, limit }` links the next batch (answering `nextAfterId` until done), as their first save would. It leaves drafts alone, and never creates a Stock-in completed container Workbench does not have (the 25 with no destination and the 11 with dead SKUs, left out on 2026-12-17).
  - **Saves of one container run one at a time** (`oneAtATime`). That holds inside one server process, which is how the app runs (`pm2`, `next start`). No database connection is held while Workbench answers: the pool has five.
  - **A container that cannot be saved to Workbench as it is, is still saved here.** No destination, a warehouse Workbench lacks or has no time zone for, more than 500 SKUs: the save answers with `data.workbench` (`{ status: "not_sent", reason }`) and the screen shows a warning (`warnIfNotInWorkbench`). Item and auto-fill saves do not return it.
  - **Several SKUs are deleted in one save** (`deleteItems`, `DELETE /api/planning/containers/items?ids=`; Container Planning's selected delete). The single-SKU delete and the grid still send one request per SKU.
  - **Not written to Workbench:** received quantities (Workbench's own), a line's CBM (DP keeps its copy of the SKU's CBM, which the Sync sets from Workbench's without going through `saveContainer`), and the DP-only fields above. Calendar colour, note and CBM capacity are written.
  - **The admin sheet import still uses the old whole-container import.** It writes the tables from its own script, then `ContainerImportService` sends every sendable container through `POST /api/v1/inbound-containers/import` (`WorkbenchContainerPushService.push`), which replaces status, destination, ETAs and items whole and does not send drafts. Any other new write path has to go through `saveContainer`.
    - **A container Workbench did not take goes back to Workbench's values.** The script writes DP before Workbench is asked, so a refused container (a SKU Workbench has no product for, an archived number) held the sheet's values in DP alone, and the pull never looked at it: Workbench's `updatedAt` had not moved. After the send, `workbench_updated_at` is emptied on every linked container (`readAllAgain`), so the next pull reads them all.
    - **Rollback is refused while Workbench is configured** (400). The backup is DP's three tables: restoring it leaves Workbench on what the import sent, and the next pull puts that back.
  - **Destination:** `dest_warehouse` is a DP warehouse *code*. It is matched to a Workbench warehouse by name, against either that code or its `fc_warehouses.warehouse_name`, ignoring case, spaces and punctuation. Workbench's warehouse list is kept for five minutes and read again before a warehouse is reported missing.
  - **Timezones:** dates are sent as the day alone. Workbench reads the warehouse stop in its own warehouse's time zone and the port stop in the route location's (LA / Long Beach, registered by the first send that needs it). A Workbench stop that already holds that day, at any time of day, is left alone.
  - **With `WORKBENCH_API_URL` or `WORKBENCH_API_KEY` unset** nothing is sent and every save goes straight to DP.
  - **Sync History:** jobs from before 2026-12-16 carry the old push's outcome as `result.workbench`, which the detail pane (`sync-result-details.tsx`) and `workbenchPushNotice` still read. New jobs have none.
  - **Auth:** `X-Api-Key`, never `Authorization: Bearer`. Workbench's CloudFront strips `Authorization` from GETs.
- After a successful refresh the Sync job also **pushes each active SKU's daily sales rate to Workbench** (`WorkbenchSalesRatePushService`, `src/lib/workbench-sales-rate-push/`), for the pre-order team, which reads `master_product_sales_rate` in Workbench's database.
  - **What it sends:** the dashboard's **T.Avg current** per master SKU: the figure the order calculation reads, with a manual override, the Min Sales floor and reference sales applied. It is read through `DemandPlanningService.getDashboardData` (link mode, no category filter, the Sync's own sales-window weights), so it cannot drift from the dashboard. Only active SKUs are sent (planning team, 2026-11-23).
  - **When it runs:** after `refreshStats()` succeeds, because the rates come from the stats that refresh writes. A failed refresh sends nothing and Workbench keeps the last good rates. Its outcome lands in the job's `result.workbenchSalesRates`, shown as a toast when the Sync finishes (`workbenchSalesRateNotice`) and in the Sync History detail pane; it never fails the job, and it is skipped when `WORKBENCH_API_URL` or `WORKBENCH_API_KEY` is unset.
  - **Each SKU sent replaces its rate; SKUs not sent keep theirs.** A SKU deactivated in DP keeps its last rate in Workbench.
  - **SKUs Workbench cannot take:** one request (at most 1,000 SKUs) saves entirely or not at all, and a SKU with no Workbench master product, or one that is still a draft there, rejects it. Those SKUs are taken out (`parseSalesRateRejection`) and the rest is sent again; they are counted in `unknownSkuCount` / `draftSkuCount` and listed in `notSentSkus` (first 500). Workbench lists at most 50 problems per rejection, so when one is cut short the push reads `GET /api/v1/master-products` once and leaves out every SKU Workbench lacks.
  - **Errors:** a 409 is sent again once. A 401, 404 or outage stops the push.
- Transit Stock has **no dedicated Sync button**: `syncAllStats()` (full reconciliation) only runs as a step inside the Demand Planning pipeline above; `syncStats()` (targeted, per-SKU) runs silently as a side effect of every Transit Stock create/import/update/delete, with no visible sync control of its own.

### Stock is Workbench's

The Demand Planning Sync writes Workbench's stock to `fc_stats`, not the ShipHero feed's
(Taeho, 2026-12-23; `WorkbenchStockService.readForSync`, `src/lib/workbench-stock/`).
Where the two differ, Workbench's number is the one to trust.

- **Stock is on hand less unsellable.** Workbench's on hand is every unit at the
  warehouse: ShipHero's own on-hand figure plus the units in non-sellable bins and the ones
  picked into a tote. On hand as it is read 1,508 units higher than the feed on 60 seat
  cover SKUs. Units in a tote stay in (Workbench does not state them apart), so against
  the feed a few SKUs differ by a unit or two. Available is Workbench's as it is.
- **Read through the Supabase lookup DB, not Workbench's API.** Workbench publishes its
  tables there as foreign views (`workbench_public.*_view`,
  `workbench_platform_mirror.*_view`): the whole stock is one read-only query of about ten
  seconds, with a 60 second statement timeout. The API lists the same rows 100 at a time.
- **Backorder** is not in Workbench's inventory. It is read from its mirror of ShipHero,
  through a MAPPED item at a MAPPED warehouse.
- **Warehouses are matched by Workbench's name** (`warehouses.ts`), which is not ShipHero's:
  Fullerton is "Fullerton Primary", TTM Group is "TTM Group (East)", Linkone is "Link One".
  A warehouse with stock that matches no column is listed as `warehousesNotCounted` in the
  comparison below, so a rename there does not zero a column in silence.
- **Hand-entered warehouses are left out** (`is_manually_managed`; today Tianhong, the
  remaining stock in China).
- **A SKU with no Workbench master product has no stock.** The Sync sets to 0 the stock
  of every `fc_stats` row the read did not return (`clearStockNotIn`, counted as
  `stockCleared`). On 2026-12-23 that was 17 SKUs holding 2,061 units in the feed (two
  glove boxes, `cablelock`, `CA-NP-01-BK`, old steering wheel codes) and stale rows the
  feed's Sync had never cleared. To count one, register it in Workbench and map its
  ShipHero item.
- **A Workbench that cannot be read leaves the stock as the last Sync left it**
  (`stockSource: "kept"`, with `stockKeptReason`); sales are still refreshed. It does not
  fall back to the feed: a Sync that swapped sources on a bad read would move the SKUs
  above in and out of stock.
- **The way back is `STOCK_SOURCE=feed`** in the server's env, a restart, and one Sync.
  Unset, or any other value, reads Workbench. Under the feed nothing is cleared.
- **Every Sync still compares the two** (`compareWithFeed`): the job's
  `result.stockComparison` and the "Stock compared" section of the Sync History detail
  pane hold the counts, the 50 largest differences and the stock only the feed has. It
  never fails the job. The pane's `Stock source` row says which one the Sync wrote.
- **The Inventory Management page and the Inventory page show the last Sync's stock**
  (Taeho, 2026-12-23; `src/lib/planning/synced-stock.ts`): `fc_stats`, one row per
  warehouse column. Not Workbench read live, which takes about ten seconds a page. They
  show what Demand Planning shows and are as old as the last Sync; both say when it ran.
  - **Allocated is on hand less available.** It is not stored, and the two were equal on
    every one of Workbench's 61,122 inventory rows.
  - **Back order is kept per SKU** (`fc_stats.back`, negative), so the Inventory page
    shows it grouped by product and not on a warehouse row.
  - **Only the six warehouses the Sync keeps a column for.** A warehouse Workbench adds
    is in neither page until it has a column (`warehousesNotCounted` in the comparison).
- **Still on the feed** (`ecommerce_data.coverland_inventory_by_warehouse`): SKU Master's
  Sync Inventory, for names and categories. The OOS episodes stay on
  `vw_coverland_inventory_history`. The As of view reads Workbench's daily snapshots from
  2026-12-02 and that view before (see "The As-of date replays…").
- **CBM, MOQ and order multiple are Workbench's too**: see the next section.

### CBM, MOQ and order multiple are Workbench's

The Sync writes Workbench's CBM, MOQ and order multiple to `fc_products` (Taeho,
2026-12-24; `WorkbenchProductService.applyProcurement`, inside `apply`).

- **Read through the lookup DB**: `workbench_public.master_product_procurement_view`,
  outer-joined to `master_product_view` by master product id. A product with no figures
  has no row there.
- **Written where a figure differs.** A figure Workbench has not entered (null) leaves
  the one here. The job result counts the SKUs changed as
  `workbenchProducts.procurementChanged`, shown in the Sync History detail pane.
- **A changed CBM goes on to the SKU's container lines** (`fc_container_items.cbm_unit`),
  as an edit on SKU Master does, completed containers included.
- **Figures that cannot be read leave the SKUs as they are** and the statuses applied:
  `procurementError` in the job result, never a failed Sync.
- **Workbench's values were right where the two differed** (Taeho, 2026-12-24): 80 of
  11,717 SKUs, 15 lines on open containers. Workbench's had been loaded from DP on
  2026-12-21. The first Sync wrote Workbench's over them.
- **A SKU with no Workbench master product keeps DP's figures.** All of those are
  Inactive.
- **Demand Pilot shows the three and does not change them** (Taeho, 2026-12-24). They
  are edited in Workbench and show here after the next Sync.
  - **SKU Master:** the CBM, MOQ and Order Mult cells are text. `updateProduct` does not
    write the three, whatever the request names, so a page left open saves its other
    fields.
  - **SKU Master Excel import:** the three columns are off the template and are not read.
    A row that carries nothing else is not a row. A new SKU takes the category defaults
    (`inferProduct`) until the Sync brings Workbench's.
  - **The Demand Planning grid's CBM cell is read-only.** `PATCH /api/planning/products/[sku]`
    with `cbm_per_unit` answers 400; the T.Avg overrides on that route are unchanged.
  - A new write path for any of the three would be undone by the next Sync.
- **Case qty and weight are still DP's**, and still edited on SKU Master. Workbench has
  no case qty.

### The SKU list and SKU status are Workbench's master products

Which SKUs exist and whether one is Active is read from Workbench (Taeho, 2026-12-23;
`src/lib/workbench-products/`, `src/lib/planning/workbench-product-status.ts`).

- **The mapping** (Workbench keeps two statuses, production and sales): Active with no
  mark is In Production + Sellable; Hold is On Hold + Sellable; Discontinued and TBD are
  both Discontinued + Sellable; Inactive is Discontinued + Blocked. DP's statuses were
  written to Workbench this way on 2026-12-21.
- **The screens say it in Workbench's words** (Taeho, 2026-12-24;
  `src/lib/planning/sku-status-terms.ts`): **Sales Status** is Sellable / Blocked and
  **Production Status** is In Production / On Hold / Discontinued, on SKU Master,
  Inventory Management and the SKU Master CSV.
  - **Only the words changed.** The columns still hold `status` (active / inactive) and
    the lifecycle mark in `sales_status` (Hold / Discontinued); the file above is the one
    place that turns them into Workbench's words. Do not spell a status on a screen.
  - **"Sales Status" used to name the lifecycle mark** (Hold / Discontinued / TBD), on
    screens and in Excel files made before 2026-12-24.
  - **A Blocked SKU shows Discontinued**, whatever mark it keeps: Inactive is
    Discontinued + Blocked. Workbench can also hold a Blocked product that is still In
    Production or On Hold; DP keeps that one Sellable with its production status (none on
    2026-12-24). Showing it needs Workbench's two statuses stored as they are.
  - **The Demand Planning grid's status cell keeps the value `Hold`** and shows "On Hold":
    saved filters and formulas hold the value. That column still mixes the class
    (Original / Custom / Part / SWC) with the production status, under its old header.
- **TBD is gone** (Taeho, 2026-12-24). Workbench never had it: a TBD SKU was Discontinued
  there. No screen offers it, a stored TBD reads Discontinued, and the Sync writes
  Discontinued over it.
- **Read in the Sync** (`WorkbenchProductService.apply`, in `refreshStats` before Step 1a
  and once more after the SWC step, and after SKU Master's Sync Inventory): a master
  product missing here is added, every SKU takes Workbench's status, and **a SKU with no
  Workbench master product is set Inactive**. Nothing is deleted: the row keeps its
  settings, sales and container lines. A change made in Workbench shows after the next
  Sync. Workbench drafts do not count as products.
- **A SKU Workbench lacks is Inactive after every Sync.**
  To plan a SKU, register it in Workbench. On 2026-12-23 that was 138 Active SKUs (floor
  mats `CA-FM-TX-80-…`, seat cover parts, codes the Custom sales view makes up,
  accessories).
- **No SKU is set Inactive when more than a tenth of the Active ones are missing from
  Workbench's list** (`MAX_DEACTIVATED_SHARE`): that is a list cut short. The job result
  says so (`notDeactivated`).
- **The sales backfill adds only SKUs Workbench has** (`registered`). A code found in sales
  that is not registered there is not added: its sales stay in the snapshot and show once
  it is registered. With Workbench unreadable the backfill adds what it found, as before.
- **Demand Pilot shows the two statuses and does not change them** (Taeho, 2026-12-24:
  data is changed in Workbench alone). A status is changed in Workbench and shows here
  after the next Sync.
  - **SKU Master:** the Sales Status and Production Status cells are text. `updateProduct`
    writes neither, whatever the request names, so a page left open saves its other fields.
  - **SKU Master Excel import:** the two columns are off the template and are not read,
    under any header or wording. A row that carries nothing else is not a row. A new SKU
    is Sellable / In Production until the Sync brings Workbench's.
  - **`DELETE /api/planning/sku-master` answers 400.** It set a SKU Inactive; no screen
    called it.
  - **From 2026-12-23 until then a status changed on SKU Master was sent to Workbench
    first** (`WorkbenchProductService.send`, `change-status`). That is removed. Nothing in
    DP calls Workbench's status API.
  - A new write path for either status would be undone by the next Sync.
  - `scripts/move-renamed-skus.ts` still sets the old SKU Inactive. The Sync does the same
    once Workbench has no product under the old code.
- **Read through the lookup DB** (`workbench_public.master_product_view`), like the stock.
  An empty or failed read changes nothing: it is reported in the job result
  (`workbenchProducts`) and the SKUs stay as they were.
- **Names and categories still come from the ShipHero feed** (SKU Master's Sync Inventory,
  `upsertProductsFromSync`): Workbench's master product has no name. The insert-only rule
  above still holds for the backfill itself; it is `apply` that sets status, on every
  Sync.

### Dates: order date is UTC, the planning business day is LA

Two different things, deliberately on two different clocks:

- **Order dates are aggregated on UTC only.** `fc_velocity_*_snapshot.order_date` is
  `(order_date AT TIME ZONE 'UTC')::date`, and every reader — Velocity and Demand Planning
  alike — groups on it. There is no timezone option anywhere in the UI.
- **The planning "today" is the Los Angeles calendar date** (`planningLocalDateString()` in
  `src/lib/planning/date-utils.ts`). It sets the ends of the sales windows, the S.O.D.
  arithmetic, the container baseline ETA, and the grid's today marker. That is the
  warehouse's working day, not a display preference, so it stays on LA.

Velocity used to carry a UTC/LA toggle (and the snapshots an `order_date_la` column) while
Demand Planning was UTC-only. Same SKU, same period, different numbers — the resulting
support question (`CA-SC-10-F-10-BK-1TO`, 8/24–8/30: Velocity 138 vs Demand Planning 121)
was five units of pure timezone plus twelve units of Link-vs-Custom snapshot. The toggle and
the column were removed in `20260901180000_drop_velocity_order_date_la` rather than
documented, because the option itself was the bug. Roughly 44% of snapshot rows fall on a
different day under the two clocks, so do not reintroduce a second date column: standardise
on `order_date` and convert at the edges if a report ever needs LA.

Also note the snapshot sync's `GROUP BY 1, 2, 3, 4, 5, 7` is positional against
`LINK_SELECT` / `CUSTOM_SELECT`. Changing the select list shifts those numbers, and a
wrong-but-valid number groups the wrong column without raising an error.

### Master SKUs come in two formats, and both stay

The SKU format is being unified (planning team sheet, 2026-11-18) to
`CA-<product>-<material>-<identifier 1>-<identifier 2>-<colour>-<style>`:
`CC-CN-15-B-BKLG-STR` becomes `CA-CC-15-CN-B-BKLG-STR`, `CA-SWC-05-38-BKBK` becomes
`CA-SW-13-AG-38-BK-1TO`, `CA-FM-80-FM13726` becomes `CA-FM-80-FS-13726-BK-1TO`. Seat covers
already have this shape. `src/lib/planning/sku-format.ts` lists every product and is the one
place that reads a SKU's shape.

- **Both formats are read for good.** Discontinued SKUs keep their old code
  (`CA-SWC-03-38-BKDI`, `CA-TW-01-MIX`) and sales history sits under the old codes, so this
  is not a changeover window to clean up after.
- **Do not read a car cover by segment index.** The fabric moved in front of the line, so
  the index that holds the line in one format holds the fabric in the other. Use
  `carCoverSegments`. `toFinalMasterSku`, the colour rules and the grid's SKU part filters
  all go through it.
- **Do not count segments either.** Identifier 2 can hold a hyphen
  (`CA-FM-80-S3-BM-X705-BK-1TO` is eight), so `parseUnifiedSku` reads product / material /
  identifier 1 from the front, colour / style from the back, and takes the rest as
  identifier 2.
- **Do not write `startsWith("CC-")` or `includes("SWC")`.** Use `isCarCoverSku` /
  `isSteeringWheelSku` (and `carCoverSkuSql` / `steeringWheelSkuSql` in SQL). A steering
  wheel cover is `SWC` in the old code and the `SW` product in the new one; its
  `category_code` stays `SWC`. Its `sales_status` is `SWC` only until someone sets another:
  the Sync (`upsertSwcProducts`) fills a blank and no longer overwrites a Hold /
  Discontinued / TBD, which it did on every run until 2026-11-23.
- **`fc_products.category_code` is still the first thing to read.** The helpers are for
  code that only has the SKU text: a SKU not in `fc_products` yet, and SQL classifying a raw
  SKU column.

Two things were deliberately left alone:

- **Velocity's `item_category`** (`ITEM_CATEGORY_CASE` in `src/lib/velocity/repository.ts`)
  still reads `LIKE 'CC%'` and `'%SWC%'`, so `CA-CC-…` and `CA-SW-…` land in
  "Miscellaneous" on the Velocity page. `item_category` is part of the snapshot's conflict
  key: changing the rule alone would insert the same sales again under the new category
  next to the rows already stored under the old one. It needs a migration that re-keys the
  stored rows in the same release.
- **Everything keyed by master SKU other than sales.** A renamed SKU gets a new
  `fc_products` row and the old row stays, with its Min Sales registration, container
  items, transit records and available stock still on the old code. The As-of stock
  history is under the old code too. `scripts/move-renamed-skus.ts` moves them, except the
  Min Sales registration, transit records and the As-of history.

### A master SKU is not always upper case

Nearly every master SKU is an upper-case code, and the Container Planning SKU fields
upper-case what is typed. A product the inventory feed brings in under a name is stored as
written: `Seat Cover Repackage Box - Black (69*12*59 cm)` (Accessories). Looked up by exact
match in upper case it was "not found", and tagged SC, the fallback for a SKU read from
its text (planning team, 2026-12-22).

- **A SKU is looked up whatever its letter case and written in SKU Master's spelling.**
  `SkuMasterRepository.findBySku` ignores case. Every write reads the spelling through
  `src/lib/planning/stored-sku.ts` (`readStoredSkuSpellings`, `spellAsStored`): container
  items (`storedSkus` in `src/lib/container-planning/service.ts`), the Workbench pull,
  Remaining / Mistake stock (`AvailableStockService`) and the SKU Master Excel import
  (`readExcelRows`). A SKU that SKU Master does not have is still upper-cased.
- **Do not upper-case a SKU on its way into a table**, or it joins nothing in
  `fc_products`: no product type, no CBM on the grid. The Excel import upper-casing one
  would add an upper-case twin of the row next to it.
- A new write path that takes a typed SKU has to go through `spellAsStored` too.

### A renamed SKU keeps its sales, through Workbench's SKU history

The planning team renames a master SKU in ShipHero. Workbench records every code a product
has had in `workbench_public.master_product_sku_history_view` (a foreign table in the Supabase
lookup DB: `master_product_id`, `sku`, `valid_from`, `valid_to`), and the Velocity sync
writes sales under the current code (`src/lib/planning/sku-history.ts`, applied in
`VelocityService.runSync`).

- **It is applied on write, not on read.** Old-code rows are rewritten and added to the
  current code's rows before the upsert; the sync's stale-row delete then drops what was
  stored under the old code. Every reader of `fc_velocity_*_snapshot` follows without a
  change, and the two codes are never both counted.
- **Only inside the sync window.** An incremental sync rebuilds the last 120 days, which
  covers the dashboard's 96-day read-back. Rows older than that keep the old code until a
  full sync (`POST /api/velocity/sync?full=true`), so the long-history readers
  (SKU Forecasts, OOS Impact) see a renamed SKU's older sales under the old code until then.
- **The current code** is `master_product.sku` when that row is readable, else the history
  row with no `valid_to`, else the latest one. A code that is now another product's code,
  or that two products have both had, is not folded.
- **A history that cannot be read does not stop the sync.** It logs a warning and syncs on
  the codes as ordered; `skuRenames` in the sync result is the number of old codes folded.
  That is also how it fails unseen: the two foreign tables were given a `_view` suffix, the
  read failed on every sync, and the floor mats renamed on 2026-12-23 stayed on their old
  codes. `skuRenames: 0` after a rename means the history was not read.
- **First real rename: 5,421 floor mat SKUs, 2026-12-23.** The old code's row is closed with
  `valid_to`, the new one's is open, and `master_product_view.sku` is the new code, as read above.
- **Everything else kept by SKU is moved by hand** with `scripts/move-renamed-skus.ts`
  (preview by default; `--apply --backup <file>` writes), then a Demand Planning Sync: SKU
  Master settings and status, container lines, tabs, Remaining / Mistake stock, notes, floor
  mat set links, saved colours and formulas. It sets the old SKU Inactive and clears its
  stock, which the Sync leaves at the last value once a SKU is gone from the feed.
- `item_category` still comes from the code the order carried, so a folded SKU can hold
  rows in two categories (see Velocity's `item_category` above). Sums per SKU are right.

### Sales ordered without the `CA-` prefix are counted under the `CA-` SKU

A Shopify order line for an accessory carries `CL-NP-15-F-01-BK-1TO-AC001`. The lookup
view sends Shopify lines through `fn_extract_master_sku_from_web_sku_v2`, which takes off
the `CL-` and the `-AC001` and answers `NP-15-F-01-BK-1TO`. The product is
`CA-NP-15-F-01-BK-1TO` in ShipHero and SKU Master, so Demand Planning had two rows: the
`CA-` one with the stock and a 0.03 average, the bare one with the sales and no stock
(planning team, 2026-12-23; four Accessories SKUs).

- **Folded in the Velocity sync, after the renames** (`src/lib/planning/missing-ca-prefix.ts`,
  `loadMissingCaPrefixAliases` in `VelocityService.runSync`). On write, like a rename, and
  with the same reach: the 120-day window, older rows on a full sync.
- **Only when SKU Master has the `CA-` code** (`findStoredMasterSkus`, any letter case). A
  SKU that has no prefix of its own (`CC-…`, `C-SJ-GR-7`) is left alone. `caPrefixFolds` in
  the sync result is the number of bare codes folded.
- **The bare SKU's `fc_products` row stays**, Active with no sales, until it is set
  Inactive by hand. The backfill made it, and nothing removes a row.
- The view's function is the DB team's. Once it answers the `CA-` code, this folds nothing.

### Copy Live freezes quantities and ETAs, drafts included

A Demand Planning tab made with Copy Live (`snapshotLiveIntoScenario` in
`src/lib/planning-scenarios/repository.ts`) stores the quantity of every cell and the ETA
of every container the grid shows as a column: `status <> 'complete'`, so draft containers
too. From then on the tab follows Live for neither; both stay editable in the tab
(planning team, 2026-11-20).

- **Status is not copied.** It stays Live's, so a draft promoted to shipped shows its new
  status on the tab, with the quantities and ETA it had when the tab was made.
- **The tab's columns are ordered by the tab's ETAs** (`containersWithEtaOverrides` in
  `demand-planning-dashboard.tsx`), not Live's. A container added to Live after the copy
  has no row in the tab and reads Live's ETA.
- **It used to copy shipped and packing-received only, and no ETAs.** Draft columns
  opened empty on the copy, and its column order and S.O.D. moved with Live.
- **Tabs made before this are not backfilled.** They keep empty draft columns and follow
  Live's ETAs.
- **Apply to Live lists every change and writes the ticked ones** (planning team,
  2026-11-23; `apply-to-live-dialog.tsx`, `selection` on `POST .../apply`).
  - Quantities are ticked by default, **ETAs are not**: a date Live changed after the copy
    differs from the tab's frozen one, so it is listed too, and applying it sets Live back.
  - **Draft containers are written** (`APPLY_INCLUDES_DRAFTS`). `INCLUDE_DRAFT_CONTAINERS`
    is a different flag, for the row-level figures, and is still off.
  - A cell the tab has no row for is not an opinion and is never written, so a tab made
    before the copy change still leaves Live's draft quantities alone.
  - **It re-reads the dashboard, it does not Sync** (`refetch` in
    `demand-planning-data.ts`). It used to call `reload()`, which is the full Sync: five
    minutes after every apply for a change already in `fc_container_items`.
  - **Each applied cell and ETA is its own container save**, so Workbench has them when
    the apply returns. One that Workbench refuses stops the apply there, with the earlier
    ones saved.

### A container shows on the product types set on it, not on what it holds

`fc_containers.product_types` (category codes: CC, SC, SWC, FM, AC) says which product
types a container applies to (planning team, 2026-12-01;
`src/lib/planning/container-product-types.ts`). The Demand Planning columns
(`getContainerHeaders`), the Container Planning chips and the Timeline filter read it.

- **It used to be "holds a SKU of this category, or holds nothing".** So every empty
  container was a column on every category: the same 12 empty Seat Cover and Car Cover
  containers on the Floor Mat, Car Cover and Accessories pages.
- **Required on a new container** (`createContainer`), optional on an edit.
- **Not set (`'{}'`) means shown everywhere.** That is only the empty containers from
  before the setting: the migration filled in every container that held SKUs, and the
  planning team sets the rest by hand. They are marked `No product type` in the
  Container Planning list.
- **Adding a SKU adds its product type** (`saveProductTypes`, called after every write to
  `fc_container_items` in `ContainerPlanningService`). A new write path has to call it too.
- **The type of a held SKU cannot be unticked.** The server keeps it whatever is sent, and
  the form shows it locked. This is what keeps "a container's quantities always count":
  the grid's chain (`computeContainerChain`) runs over the container columns, so a
  quantity in a container that is not a column would drop out of S.O.D. and inventory
  life. To hide such a container, take the SKU out first.
- A type stays after its last SKU is removed. It is a setting from then on, and can be
  unticked.

### A container's CBM total is the whole container, whatever the view shows

The CBM total above each container column on Demand Planning is the container's load
(planning team, 2026-12-04; `container-cbm-totals.ts`). It does not move with search, sales
status, urgency, SKU part or column filters, and it is the same on every category view.

- **It used to be summed over the filtered rows**, with the other totals in that header row.
  Those (Con. Qty, Rem. Qty, Open Orders, Avail, Carry) still follow the visible rows.
- **Two parts:** the grid sums every row it loaded, with unsaved edits, and adds
  `ContainerMeta.other_category_cbm`: what the container holds in Active SKUs of categories
  the view is not scoped to (`getOtherCategoryCbm`, the exact complement of `getStatsRows`'
  category scope, so nothing is counted twice).
- **Inactive SKUs are not counted**, as they are not on the grid. Container Planning shows a
  warning when one is added (`warnIfInactive`): by Add SKU, by changing a line's SKU, or by
  import. It is a warning, not a block.
- On a Copy Live tab the other-category part is Live's quantities: the tab's frozen ones
  are only loaded for the rows on screen.

### CSP and CS are separate products

`CC-CSP-03-M-GR-1TO` used to be folded onto `CC-CS-03-M-GR-1TO` by `MASTER_SKU_REMAP`
(`src/lib/planning/master-sku.ts`), sales and stock both. The fold put CSP's 42 units at
TTM Group on the CS row. Removed 2026-11-20 at the planning team's request; do not add a
CSP to CS entry back. Two fixed merges remain: `CC-CP-07-N-GR` to `CC-CP-03-M-GR-1TO` and
`C-SJ-GR-7` to `CC-CS-03-J-GR-1TO`.

Stock separates on the next Demand Planning Sync. Sales separate inside the Velocity sync
window (120 days); older CSP sales stay under CS until a full sync
(`POST /api/velocity/sync?full=true`).

### Original/Custom set on SKU Master shows on Demand Planning

`fc_products.sales_type_override` (the Original/Custom column on SKU Master) ranks above
the value the Sync derives from orders (`fc_stats.sales_status`, from the snapshot's
`is_custom`), on both pages. Demand Planning's `getStatsRows` did not read it until
2026-12-16, so 889 floor mats set to Original stayed Custom on the grid whatever was
synced. Order on the grid: lifecycle status (Hold / Discontinued / TBD / SWC), Part, the
override, the order-derived value. It is applied on read: the Sync still writes the
order-derived value to `fc_stats`, and no Sync is needed for a change to show.

### A floor mat's T.Avg is its West average alone

Floor mats have no FBA or East FBM sales (planning team, 2026-12-02), so for `FM` the three
Total Avg Daily figures are the West ones, in `getDashboardData` and in the `total_avg_*`
that `refreshStats` stores. Every other category still adds East and FBA.

- **It used to add 0.02 to every floor mat.** East and FBA averages each have a 0.01 floor,
  so `CA-FM-80-FM15165` read West 0.45, T.Avg 0.47.
- **The East FBM Sales, FBA Sales, East Avg Daily and FBA Avg columns are off a Floor Mat
  only view** (`NON_FLOOR_MAT_COLUMN_IDS` in `columns.ts`). With another category selected
  next to Floor Mat they show, for that category's rows.
- `E FBM 30D`, `FBA 30D` and `total_30d` are unchanged: they have no floor, so they are 0.

### Est. Sales: Fabric 03 is capped at stock, Fabric 15 sells with or without it

A container's Est. Sales (`sheetContainerEstimatedSales` in
`src/lib/planning/forecast-calculations.ts`) is days since the previous container × T.Avg
current × seasonal factor, the planning team's sheet formula (2026-12-03):

- **Car Cover Fabric 03** keeps its cap: the lower of that projection and the stock before
  this container's own quantity. Its Back Order is always 0.
- **Car Cover Fabric 15 and everything else** (SWC, SC, FM) is the projection, in stock or not.
- **Fabric 15 used to read 0 with nothing available.** A sold-out SKU then built no Back
  Order, and the next container's automatic order had nothing to add for it. The rule
  still stands for a car cover of any other fabric, as in the sheet; there are none today.
- **Automatic orders add the previous container's Back Order** (`calcOrderQty`,
  `targetOrderQty`), so a sold-out Fabric 15 SKU now gets a larger quantity. Intended.
- The chain is computed in three places (`computeContainerChain`, the grid's own copy in
  `ag-demand-planning-grid.tsx`, and `getDashboardData`); all three call this one function.

### Automatic orders: what the target-days calculation orders

The grid's two target-days buttons (fixed target, and target by sales range) plan through
`calculateTargetOrders` in `ag-demand-planning-grid.tsx` and
`src/lib/planning/target-order-plan.ts` (planning team, 2026-12-04).

- **The order covers the sales expected before the container lands.** Need = target days
  x daily rate, less what the grid's chain holds before the container's own quantity, plus
  the Est. Sales the chain then takes out of it (`sheetContainerEstimatedSales`, the same
  function the chain calls). It used to stop at 0 stock (`max(0, carryover - gap sales)`),
  so a SKU that sells out before arrival was ordered its target days alone and the grid
  took the gap sales out of that: a 90-day floor mat target read 40 to 76 days. Fabric 03
  is unchanged, because its Est. Sales stop at the stock.
- **Short on CBM, a need is rounded to the nearest MOQ.** Every SKU's target days are
  lowered by the same share; a lowered need of at least half the MOQ orders the MOQ, less
  orders nothing, and capacity left goes to the highest sellers first. It used to skip
  every need below the MOQ, so an out-of-stock SKU needing 6 of an MOQ of 9 got nothing
  while faster SKUs were filled past theirs. Do not go back to rounding every need up: a
  Seat Cover container has about 1,100 SKUs selling 0.03 a day.
- **A target of 0 days orders the back orders only**, estimated ones included. The lowest
  sales range can be set to genuine back orders only: the Back column's quantity that
  earlier containers do not cover, nothing from estimated sales, MOQ still applied.
- **A floor mat is decided by its Floor Mat Type alone** (`isAutoOrderSalesStatus`): 1+2
  Set and 3rd Row are ordered, 1+2+3 Set and 1st / 2nd Row are not. Floor mats also carry
  Sales Status Custom / Original, which used to let the others in.
- **The sales ranges are saved per user** (`fc_user_preferences`, key
  `planning-auto-order-targets`, with named plans; `use-auto-order-targets.ts`). They are
  the user's, not the tab's, so every tab reads the same ones.
- The dialog lists the SKUs left below target with the reason (`shortfalls`).
- **A fixed target is a floor** (planning team, 2026-12-29). The fixed-target dialog opens
  on the full quantity, so every SKU ordered reaches the target days; Fit to capacity is
  the option to pick. It used to open on Fit, which lowered a 90-day target to 8.5 days on
  a Seat Cover container. The sales-range dialog still opens on Fit.
  - **Order multiple and MOQ are the dialog's to set** (`OrderRounding`, `orderUnitsFor`):
    each SKU's own multiple or 1 / 3 / 5 / 10 for all, and MOQ on or off. With MOQ off the
    order is the smallest multiple that reaches the target. They are not saved.
  - **Selected SKUs only** (`onlySkus`): the SKUs of the cells selected when the dialog
    opened. Every other SKU's quantity in the container stays and counts toward capacity.
  - **Result by SKU** (`results`, both dialogs): Inv. Life at the container before and
    after the order, the figure the grid shows once applied.
- The first button (the optimizer, `calcOrderQty`) is a different calculation and was not
  changed.

### A sold-out Fixed Size SKU keeps the sales it had before

`fc_products.fixed_size` (the `Fixed Size` column on SKU Master, O or blank; planning team,
2026-12-02) marks a product whose size does not change, so it never sells as a Custom SKU.
When one sells out, Demand Planning holds its T.Avg current at the value it had the day
before and carries that forward until its own sales are back
(`src/lib/planning/sales-hold.ts`, `src/lib/sales-hold/`). The team used to do this by hand
with a floor on the Min Sales page.

- **Judged once per planning day (LA), by that day's first Sync** (`SalesHoldService.evaluate`,
  after `refreshStats()` and before the sales rate push, so Workbench gets the held values).
  A second Sync the same day changes nothing: against a value from minutes ago nothing
  ever falls. The state is one row per Fixed Size SKU in `fc_sales_hold`; a row with no
  `stage` is yesterday's value kept for the next comparison, not a hold.
- **The rules:** not held, stock 0 and the calculated value below yesterday's → held at
  yesterday's value. Held and the calculated value at or above the held one → released.
  Held, not recovered, stock 0 → red. Held, not recovered, in stock → one colour per week
  since the restock: orange, yellow, green, blue, indigo, then violet for as long as it lasts.
- **"Calculated" is T.Avg current before the hold, the Min Sales floor and a manual
  override**, with roll-ups and reference sales in it, read through `getDashboardData` on
  Custom sales like the rate push. **"Stock 0" is `total_stock - transit_stock <= 0`**:
  transit cannot be sold.
- **It ranks with the Min Sales floor**: the higher of the two shows, and a manual override
  wins over both. `total_avg_curr_auto` carries the hold; `total_avg_curr_calculated` is the
  value before it; `sales_hold` is on the row while the held value is the higher one.
- **The colour is on the T.Avg current cell**, and only while the held value is what the
  cell shows (`shownSalesHold`): not under a manual override or a higher Min Sales floor.
- **A SKU back above its held value reads as calculated at once**; the stored hold is
  cleared by the next day's judgement.
- **Not applied to an As of view.** The hold is today's state and nothing records its past.
- Unticking Fixed Size ends the hold at once and the next Sync deletes its row.

### Column filters are judged on Apply, not as values change

On the Demand Planning grid a column filter decides which rows show when Apply is pressed,
and the list then stays as it is while it is worked on (planning team, 2026-12-17;
`filterDecisions` in `ag-demand-planning-grid.tsx`, `src/lib/planning/filter-decisions.ts`).

- **Each row's pass / fail is kept from the moment it is first judged.** A row that passed
  stays when an edit moves it past the filter, and a hidden row stays hidden.
- **Judged again on:** Apply (an unchanged filter included), a filter added, changed,
  cleared or undone, another tab, and a reload of the data (Sync, As of, Apply to Live).
- **It used to keep only the row whose own filtered column was edited.** Deleting a
  quantity under an Inv. Life filter dropped the row at once, because Inv. Life is computed
  from the quantity. And pressing Apply on an unchanged filter did nothing, so a row whose
  Con. Qty had been deleted under "everything but 0" could not be filtered out.
- **Nothing is judged while the chain is being computed after a load** (`chainSettled`):
  Inv. Life and the other chain figures are still the previous load's.
- The toolbar filters (search, sales status, urgency, SKU part) have no Apply and still
  follow the values.

### A typed 0 in Con. Qty stays on show, and counts for nothing

Typing 0 in a Con. Qty cell on Demand Planning leaves a 0 in the cell (planning team,
2026-12-17): a mark that a quantity was there and was taken out. Delete, or emptying the
cell, leaves it blank as before.

- **It is a mark, not a quantity.** The item is deleted exactly as when the cell is
  emptied, so nothing reads it: container CBM, the header totals, the chain (Est. Sales,
  Inv. Life, S.O.D.), Workbench, product types, Container Planning.
- **A column filter on Con. Qty lists the two apart**: `(Blank)` for an empty cell, `0`
  for a typed 0 (`columnFilterValue`, `conQtyFilterValue`). Until 2026-12-17 the filter
  read every empty cell as the number 0, so the list had one `0` entry for both. A filter
  saved before then that hides `0` no longer hides the empty cells, and a condition such
  as `= 0` or `< 5` no longer matches them. Sorting and formulas still read both as 0.
- **Stored apart from the items**, in `fc_container_zero_marks` (container, master SKU),
  for everyone (`src/lib/container-zero-marks/`, `PUT /api/planning/containers/zero-marks`).
  The grid sets or clears it with each Con. Qty edit (`saveQty`, `typedZero`): typing 0
  sets it, a quantity or an emptied cell clears it. Only this grid writes it.
- **Shown only where the cell would be blank** (`inb_qty` in `CON_SUBCOLS`,
  `conQtyCellText`). A quantity written to the cell from somewhere else (Container
  Planning, an import, an automatic order) shows as the quantity, and the mark under it is
  still stored: take that quantity out there and the 0 is back.
- **"" and "0" are different entries** in edit, paste, copy and undo. Do not turn either
  into a number on the way: `conQtyCellText` is the one place that writes them.
- **On a tab** the mark is on the tab's own row (`fc_planning_scenario_items.zero_mark`,
  only with `qty` 0). Copy Live copies Live's marks. Apply to Live sets the mark on Live
  for a removal that is applied and was a typed 0; a mark on a cell Live already had empty
  is not a change and is not listed.
- **The dashboard loads without the table** (`zeroMarksOrNone`, Postgres `42P01`), so the
  code can be live before the migration. Saving a 0 then fails with a toast and the
  quantity is still removed.

### Selecting a cell must not re-render the grid

Fast Con. Qty entry on Demand Planning stalled and dropped digits (planning team,
2026-12-29). It was not the load: Seat Cover's 4,164 rows answer in half a second. Each
cell selected blocked the page for over a second in a dev build, and one value entered for
about six.

- **`AgDemandPlanningGrid` is memoized**, and every prop the dashboard hands it keeps its
  identity across a selection (`handleAgCellSelected`, `handleCellSelectionChange`,
  `gridScenario`). They used to be inline closures and a fresh object, so each selection
  rebuilt the grid's column definitions. A new prop has to be stable too: an inline
  function or object literal on that element brings the stall back.
- **A cell editor opens synchronously** (`flushSync` in the `open` of the Con. Qty, T. Avg
  and note renderers). Opened by a typed character it runs in a window key listener; the
  input used to appear a render later, and the keys in between went nowhere.
- **A T. Avg editor opened by typing keeps the typed character** (`openedByTypingRef`): the
  caret goes to the end. It used to select it, so the next key replaced it and "12" was
  entered as 2. F2 and a double-click still select the current value.
- **The full recompute waits for a pause in typing** (`scheduleQtyRenderSync`): 0.9 seconds
  after the last edit and not while a Con. Qty editor is open. The row figures a finished
  save changes (Inbound Qty, Containers List, Remaining) go through the same render
  (`pendingRowOverrideUpdatesRef`) and no longer rebuild the rows once per save. Until
  then they, the header totals and the sort are up to a pause behind the cells.

### Inventory Management page (`/planning/inventory-management`)

Every SKU in SKU Master, active and inactive, with stock by warehouse
(`src/lib/inventory-management/`). Built for reviewing TBD and Discontinued SKUs, which
Demand Planning hides. Read-only, under the `demand-planning` read permission.

- **Stock is the last Demand Planning Sync's** (`fc_stats`; see "Stock is Workbench's"),
  the same numbers as Demand Planning, with the Sync's time in the header. Until
  2026-12-23 it read the ShipHero feed live and marked in red the stock ShipHero had
  stopped updating (the `ShipHero` column). Workbench's stock has no such rows: a product
  it has no master product for holds nothing, so that column and its filter are gone.
- **Fixed merges are in the row's numbers.** The Sync stores a source SKU's stock under
  its target, so the row no longer lists where it came from (`mergedFrom` is empty).
- **The TN to TNS / BKGR to BKLG roll-up is not in the numbers.** The old SKU keeps its own
  row, so adding it would list the same units twice. `demandPlanningAddsFrom` says what
  Demand Planning adds, and only when both SKUs are Active, as there.
- The whole list is one response (about 6.5 MB for 12k SKUs), filtered on the client.

### The As-of date replays what there is history for, and nothing else

The Demand Planning toolbar's As of control (`?asOf=`) recomputes the view for a past
date. Two sources can actually answer for a past date, and only two:

- **Sales** — `fc_velocity_*_snapshot`, re-aggregated by `getVelocitySnapshot`.
- **Stock, from 2026-12-02** — Workbench's daily snapshot
  (`workbench_public.inventory_daily_snapshot_view`, `WorkbenchStockService.readAsOf`;
  Taeho, 2026-12-24): every inventory row as it stood at the end of that day in LA (taken
  at 07:00 UTC the next day). The same figures the Sync writes for today (on hand less
  unsellable, Workbench's available), **by warehouse**, so the warehouse columns are that
  day's and not blanked. About five seconds a day.
  - **Read under the product's current SKU** (joined by master product id): the snapshot's
    own `master_product_sku` is the code of that day, which a rename has since changed.
  - **A SKU the snapshot does not hold had no stock that day**, not today's.
  - **Back order still comes from the inventory history below**: Workbench keeps today's
    only.
  - A day with no snapshot, a read that fails, or `STOCK_SOURCE=feed` reads the history
    below, as before. `inventory_by_warehouse` in the response says which one answered.
- **Stock, before 2026-12-02** — Supabase `ecommerce_data.vw_coverland_inventory_history`, via
  `getInventorySnapshotAsOf`. That view is a **change log**, not a daily snapshot: a SKU
  gets a row only on a day it moved (~500 rows/day against ~11.3k SKUs). The state as of a
  date is each SKU's most recent row at or before it, carried forward. `snapshot_date = D`
  would return a few hundred SKUs and read as though the rest held nothing.

Everything else is current and stays current, because nothing records its past:
`transit_stock` (`fc_transit_records` logs no status change and hard-deletes), remaining /
mistake (`fc_available_stock.total_qty` is mutated in place), and container quantities
(`fc_container_audit_log` stores `items_update` as `{skuCount, totalQty}` only). Before
2026-12-02 per-warehouse stock is blanked to `null` on a historical view rather than shown — the history keeps SKU
totals, and the two columns it does carry (`fullerton_qty`, `ttmgroup_qty`) do not map onto
the five buckets the grid shows. A historical view is therefore *that day's sales and stock
against today's transit and container plan*, and the toolbar says so.

Do not widen the As-of date range without checking both floors. The picker's lower bound is
`as_of_min_date` = the later of:

- the first day the inventory history holds quantities (**2026-03-28**; every earlier row is
  a zero written when the view was consumed for out-of-stock detection alone), and
- the oldest velocity `order_date` **plus 96 days** — `getVelocitySnapshot` reads back to
  `asOf - 96` to fill the "previous period" windows, so a nearer date silently returns a
  truncated 90-day window: sales come out low and inventory life correspondingly long, with
  nothing in the response saying so.

On the client, the grid's "today" is `getPlanningAnchor()` in
`src/components/planning/dashboard/columns.ts`, set from the As of date during the
dashboard's render. It used to be `export const TODAY`, frozen at module import, which meant
a historical view redrew its container chain from the real today the moment any cell was
edited. Keep it a getter — `REAL_TODAY` is there for the callers that genuinely mean today.

### Key Layers

| Layer | Location | Notes |
|-------|----------|-------|
| Pages & API routes | `src/app/` | App Router; API under `src/app/api/` |
| Feature components | `src/components/<area>/` | Organized by feature (sku, sales, orders, etc.) |
| UI primitives | `src/components/ui/` | Radix UI wrappers |
| Business logic & DB | `src/lib/` | Database clients, auth, integrations, cache |
| Data model | `prisma/schema.prisma` | All tables in `shipcore` schema |

### Layered Architecture (Controller/Service/Repository)

The codebase is being migrated domain-by-domain from logic embedded directly in `route.ts` files to a layered structure. When adding to or touching an existing domain, or refactoring one, follow this pattern:

- **Controller** (`src/app/api/**/route.ts`) — thin. Parses/validates the request (Zod), calls one Service method, maps the result/error to a response. No SQL, no business logic.
- **Service** (`src/lib/<domain>/service.ts`) — business logic, validation rules, cache read/write, orchestration across repository calls. Throws typed errors from `src/lib/errors.ts` (`ValidationError`, `NotFoundError`, `ConflictError`, `ForbiddenError`, `ServiceUnavailableError`) instead of building responses itself.
- **Repository** (`src/lib/<domain>/repository.ts`) — raw SQL (`getPrimaryPool()`/`getLookupPool()`) or Prisma calls only. No business logic.
- Controllers use `apiSuccess` / `apiError` / `handleApiError` from `src/lib/api-response.ts`; `handleApiError` maps the typed errors above to their status codes (400/404/409/403/503) plus a 500 fallback.
- One `src/lib/<domain>/` folder per route group, named after the route path (e.g. `src/app/api/analytics/dashboard` → `src/lib/analytics/`). Don't merge unrelated route groups into one domain folder just because they share a table.
- Tests live under `tests/lib/<domain>/` (Vitest), mocking the layer below (Service tests mock the Repository; Repository tests mock the DB pool).
- **When migrating an existing route: preserve its exact behavior** — response shape, status codes, error message text, and even known bugs/quirks — unless the user explicitly approves a change. Flag anything surprising (broken contracts, dead code, missing auth checks) instead of silently fixing it.
- Workflow for a new domain: scope it (read the route(s) in full), ask the user about any real design decisions (e.g. how to split shared/entangled routes, whether to add previously-missing permission checks), implement repository → service → controller, write tests, verify with `tsc --noEmit` + `eslint` + `vitest run`, then a GET-only live smoke test against the dev server (never live-test mutating methods). Commit/push only when explicitly asked.

### Integrations (Adapter Pattern)

Marketplace integrations live in `src/lib/integrations/`. Each platform has an adapter implementing the interface in `integrations/core/adapter.ts`. **Shopify is the only platform with a full sync** (orders → `SalesRecord`). Amazon, eBay, and Walmart only store credentials in `PlatformIntegration.config`.

### Caching

Optional Upstash Redis via `src/lib/redis.ts` (`CacheManager`). If Redis env vars are absent, all cache operations silently no-op. Cache keys are prefixed by data type; TTL is auto-assigned by prefix (e.g., `stats:` = 24h, `sku:` = 1h). API routes call `CacheManager.invalidate*()` after writes.

### Authentication

NextAuth v5 (JWT strategy) with Credentials + optional Google OAuth. Middleware (`middleware.ts`) guards all non-auth routes and redirects to `/auth/signin`. Users have a `role` (admin/user/dev) and a `menuVisibility` JSON field for per-user menu preferences. Navigation config and role defaults are in `src/components/layout/navigation-config.ts`.

### API Route Conventions

- Each route handler has a "Code Guide" comment describing its purpose.
- Validation uses Zod before any DB access.
- Response shape: `{ success: boolean, data: T, pagination?, summary? }`.
- Pagination, sorting, and filtering are query-param driven.
- Cache invalidation happens at the API layer after mutations.

### Background Jobs

Inngest (`src/lib/inngest/`) handles event-driven background workflows. The client is initialized in `src/lib/inngest/client.ts`.

## Environment Variables

**Required**:
- `DATABASE_URL` — Prisma PostgreSQL connection
- `NEXTAUTH_SECRET` — JWT signing secret
- `NEXTAUTH_URL` — App origin (e.g., `http://localhost:3000`)

**Optional / Feature-gated**:
- `SUPABASE_LOOKUP_DATABASE_URL` — External inventory/order read DB
- `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` — Caching
- `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET` — Google OAuth
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` — Password reset email
- `NEXT_PUBLIC_APP_URL` — Public-facing URL

**Coverland Workbench** (container saves, and the sales rate push in the planning Sync job):
- `WORKBENCH_API_URL` — Workbench origin, no path: `https://staging.cowork.coverland.com` or `https://cowork.coverland.com`.
- `WORKBENCH_API_KEY` — The Demand Pilot service account's key for that same environment. Each environment has its own key, so a staging key against production answers 401. It is a password: keep it in server env only. Hand it over through a password manager, never chat or git. With either variable unset, nothing is sent. A wrong key does more than skip: every save of a non-draft container fails with a 503 until it is fixed.

**Forecasting service** (the Planning pages: Demand Forecast, Action List, Forecast Validation):
- `AI_SERVICE_URL` — Where the FastAPI forecast service lives. Defaults to `http://localhost:8000`.
- `FORECAST_API_TOKEN` — Sent as `x-forecast-token`. Must match the same variable on the Python side, or every request except `/health` returns 401.
- `FORECAST_SERVER_DIR` — **Machine-specific absolute path** to your own `Time_Series_Forecasting` checkout. When `AI_SERVICE_URL` is localhost and the service is not answering, the app starts it from here on demand. Do not copy this value from someone else's `.env`: pointing at a directory that does not exist on your machine is the usual reason the Planning pages report that they cannot reach the forecast server.
- `FORECAST_SERVER_APP` — Optional uvicorn app path. Inferred as `api.main:app` when `api/main.py` is present.

Auto-start only applies to a local service. If `AI_SERVICE_URL` points at another host, that server is not this app's to manage and an outage is reported rather than worked around.

**Both `.env` and `.env.local` exist here, and `.env.local` wins.** That is Next.js
precedence, not a project convention, and this file previously claimed the opposite
("uses a `.env` file, not `.env.local`"), which cost a full afternoon: two people edited
`AI_SERVICE_URL` in `.env` on separate machines and neither edit had any effect, because
`.env.local` was setting it to something else on one machine and not existing on the other.

Both are gitignored (`.env*`), so neither travels between machines and the two can disagree
indefinitely without anything saying so.

Before changing any variable, check which file is actually supplying it:

```bash
grep -n AI_SERVICE_URL .env .env.local     # macOS / Linux
findstr /C:"AI_SERVICE_URL" .env .env.local  # Windows
```

Edit whichever one is winning, and restart `npm run dev` afterwards: env is read at
startup, so a change to a running dev server does nothing and looks like the change
failed.

## Dependency notes

### `xlsx` is installed from a URL, deliberately

```json
"xlsx": "https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz"
```

SheetJS stopped publishing to npm. The `xlsx` package on the public registry is
frozen at `0.18.5` from 2022 and carries two unpatched advisories, prototype
pollution and a ReDoS, both in the parsing path. `npm audit` reports them as
"no fix available", which is true of npm and not of the library: maintained
releases live on the vendor's own CDN and are installed by URL.

Do not "tidy" this back to a semver range. That silently reinstalls the
abandoned 2022 build. The app parses user-supplied spreadsheets in
`sku-master`, `container-planning`, `transit-stock`, `available-stock` and the
transit-stock import dialog, so the parsing path is reachable.

Consequence for deployment: whatever runs `npm install` needs network access to
`cdn.sheetjs.com`. If a build host is locked down, vendor the tarball rather
than reverting the version.

### `nodemailer` was upgraded 7 to 9, and none of it was reachable

The advisories against nodemailer 7 cover SMTP command injection via
`envelope.size`, CRLF injection in the transport `name` and in `List-*` header
comments, `jsonTransport` and `raw` bypassing `disableFileAccess`, and TLS
validation during OAuth2 token fetch. `src/lib/email.ts` sets none of those
options: it calls `createTransport({host, port, secure, auth})` and `sendMail`
with a fixed subject and body.

The one plausible vector, an attacker-controlled address reaching a header, is
closed twice over in `src/app/api/auth/forgot-password/route.ts`: the address is
validated by Zod `.email()`, then used only to look up a user, and the value
passed to `sendMail` is `user.email` from the database rather than the request.

Recorded so this is not re-litigated at the next audit. The upgrade was still
correct, and it was not urgent.

### Reading `npm audit` in this repo

`npm audit fix --force` proposes `next@9.3.3` over the installed 16.x, and
`exceljs@3.4.0` over 4.4.0. npm treats any version whose tree lacks the advisory
as a fix and does not weigh that it is a downgrade of several years. Run
`npm audit fix` without `--force`, then read `git diff package-lock.json` before
committing. Most remaining findings sit under `eslint` or inside `next`'s own
tree and never execute in production.
