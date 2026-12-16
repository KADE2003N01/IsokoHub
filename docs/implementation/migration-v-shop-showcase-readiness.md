# Migration `v_shop_showcase`: readiness check

Status: **NOT applied anywhere.** This is an inspection only; applying it needs the Platform Owner's separate authorization.

## 1. Current status (read-only check, 2026-12-15)

`prisma migrate status` was run against both databases. It only reads `_prisma_migrations`; no host or credentials were printed.

| Database | Result |
|---|---|
| Production | 34 migrations in the repository; **only `v_shop_showcase` is not applied** |
| Testing | same: **only `v_shop_showcase` is not applied** |
| Offline workspace (local) | not checked; it uses its own database (`npm run db:offline:status`) |

## 2. What it changes

File: `server/prisma/migrations/v_shop_showcase/migration.sql`

```sql
ALTER TABLE "MenuItem" ADD COLUMN "showcase_position" INTEGER;
ALTER TABLE "MenuItem" ADD CONSTRAINT "MenuItem_showcase_position_check"
  CHECK ("showcase_position" IS NULL OR "showcase_position" BETWEEN 1 AND 8);
```

- **One nullable column, no default.** In PostgreSQL this only changes table metadata: no rewrite, no data changed, and every existing row reads NULL ("not in the slideshow").
- **One CHECK constraint.** Adding it scans `MenuItem` once while holding a lock that blocks reads and writes on that table. Every row is NULL, so it passes. On a table of a few thousand rows this takes milliseconds.
- **Not touched:**
  - no other table, data, index or trigger;
  - no change to offline capture, tombstone or mirror-guard triggers;
  - the column isn't synchronized (it's absent from `sync/entities.js` on purpose).
- **Rollback:**
  `ALTER TABLE "MenuItem" DROP CONSTRAINT "MenuItem_showcase_position_check"; ALTER TABLE "MenuItem" DROP COLUMN "showcase_position";`
  Then remove its row from `_prisma_migrations`, and revert the code.

## 3. Compatibility (most important)

| Combination | Result |
|---|---|
| Current Production code + migrated database | **Works.** Old code never reads or writes the column. |
| **New code (this working tree) + database NOT migrated** | **Breaks shop and product pages.** Prisma reads `showcase_position` on every `MenuItem` query without an explicit `select`, so shop pages, vendor item lists, search and checkout fail with "column does not exist". |
| New code + migrated database | Works; the slideshow feature is active. |

So the order is fixed:
1. Back up.
2. Migrate.
3. Deploy the code.

The same applies to a **local server** using this working tree: `server/.env`'s `DATABASE_URL` currently points at **Production**. Restarting the local API server with the regenerated Prisma client, before the migration, breaks product queries against Production for that local server only. The live Render site keeps running its deployed code.

## 4. Backup requirements

- The migration is additive, but take a backup immediately before applying it to Production (`npm run db:backup`). The script reads `DIRECT_URL`, uses `pg_dump` and writes outside the repository.
- Check that the dump file exists and is not empty (`pg_restore --list <file>` shows the `MenuItem` table).
- A Neon branch made just before the migration is an alternative or extra safety net: an instant copy and quick rollback.

## 5. Proposed procedure (each step needs authorization)

1. **Testing:**
   - `npm run db:use:testing`, then `npm run db:deploy:testing`;
   - check that the shop page, vendor items and Shop settings slideshow work against Testing;
   - add, reorder and remove items, and try more than 8 (it must be refused).
2. **Offline workspace:** `npm run db:offline:deploy`, so the Offline runtime keeps working with the new Prisma client.
3. **Production:**
   - `npm run db:backup` and verify the dump;
   - then `npm run db:use:production` and `npm run db:deploy:production` (shows the pending migration and asks you to type `PRODUCTION`);
   - then `npm run db:status` must say "up to date".
4. **Deploy the code to Render** only after step 3, and check a shop page and a vendor's Items page.
5. **Recommended:** afterwards, point the local `server/.env` back at Testing for day-to-day development.
