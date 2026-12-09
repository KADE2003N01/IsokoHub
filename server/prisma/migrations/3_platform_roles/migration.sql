-- Admin Portal, part 1 of 2: the two platform roles.
-- Additive only. Kept in its own migration because PostgreSQL does not allow a new
-- enum value to be used in the same transaction that adds it (part 2 uses it).
-- No existing user gets these roles here: only `npm run owner:bootstrap` / `npm run admin:add` assign them.

ALTER TYPE "Role" ADD VALUE 'PLATFORM_OWNER';
ALTER TYPE "Role" ADD VALUE 'PLATFORM_ADMIN';
