// Throwaway databases on the TEST BRANCH's server (never the shared database: harness.js has
// already refused to load if PLATFORM_TEST_DATABASE_URL points at the shared host).
// Each one gets a random name, every statement on it first checks current_database(), and it
// is dropped at the end of the test file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { prisma, TEST_URL, SERVER_DIR } from "./harness.js";

const { PrismaClient } = await import("@prisma/client");
const PRISMA_CLI = path.join(SERVER_DIR, "node_modules/prisma/build/index.js");
export const MIGRATIONS_DIR = path.join(SERVER_DIR, "prisma/migrations");
export const allMigrations = () => fs.readdirSync(MIGRATIONS_DIR).filter((f) => fs.statSync(path.join(MIGRATIONS_DIR, f)).isDirectory()).sort();

export function sideDatabase(prefix) {
  const name = `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(2).toString("hex")}`;
  const url = (() => {
    const u = new URL(TEST_URL);
    u.pathname = `/${name}`;
    return u.toString();
  })();
  let client = null;
  let created = false;

  async function assertSide() {
    const [{ db }] = await client.$queryRawUnsafe("select current_database() as db");
    if (db !== name) throw new Error(`refusing: connected to ${db}, not ${name}`);
  }

  const side = {
    name,
    url,
    get client() {
      return client;
    },
    async create() {
      if (created) throw new Error(`refusing to recreate test database ${name}`);
      await client?.$disconnect();
      await prisma.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
      created = true;
      client = new PrismaClient({ datasourceUrl: url, log: [] });
      await assertSide();
    },
    /** `prisma migrate deploy` on this database, optionally with only the first N migrations. */
    deploy(upTo = null) {
      let schemaArg = [];
      if (upTo) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "isoko-mig-"));
        fs.mkdirSync(path.join(dir, "migrations"));
        fs.copyFileSync(path.join(SERVER_DIR, "prisma/schema.prisma"), path.join(dir, "schema.prisma"));
        fs.copyFileSync(path.join(MIGRATIONS_DIR, "migration_lock.toml"), path.join(dir, "migrations/migration_lock.toml"));
        for (const m of allMigrations()) {
          if (m > upTo) continue;
          fs.cpSync(path.join(MIGRATIONS_DIR, m), path.join(dir, "migrations", m), { recursive: true });
        }
        schemaArg = ["--schema", path.join(dir, "schema.prisma")];
      }
      return spawnSync(process.execPath, [PRISMA_CLI, "migrate", "deploy", ...schemaArg], {
        cwd: SERVER_DIR,
        env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
        encoding: "utf8",
        timeout: 300000,
      });
    },
    /** SQL difference between this database and prisma/schema.prisma ("" = identical). */
    drift() {
      const r = spawnSync(process.execPath, [PRISMA_CLI, "migrate", "diff", "--from-url", url, "--to-schema-datamodel", path.join(SERVER_DIR, "prisma/schema.prisma"), "--script"], {
        cwd: SERVER_DIR,
        env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
        encoding: "utf8",
        timeout: 300000,
      });
      return { status: r.status, sql: r.stdout.replace(/^-- This is an empty migration\.\s*$/m, "").trim(), stderr: r.stderr };
    },
    async exec(sql) {
      await assertSide();
      return client.$executeRawUnsafe(sql);
    },
    async query(sql) {
      await assertSide();
      return client.$queryRawUnsafe(sql);
    },
    async drop() {
      if (!created) return;
      await client?.$disconnect();
      await prisma.$executeRawUnsafe(`DROP DATABASE "${name}" WITH (FORCE)`);
      created = false;
    },
  };
  return side;
}
