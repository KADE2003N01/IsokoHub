# Task 1 — Environment-Aware Backend Host and Port Binding

**Status:** Closed. Backend binding implemented; PostgreSQL network isolation verified
2026-12-14 (see "Outstanding Security Task — Resolution").  
**Record date:** 2026-12-14

> **Refinement (Stage 0 recovery, 2026-12-14):**
> - The original header said "Status: Closed" while the last section said the task "must not be
>   closed until the PostgreSQL binding is addressed". The closure condition is now met by the
>   verified evidence recorded below.
> - The original "Completed: 2025" did not match the project record. It is replaced by the date
>   on which this record was reconciled.
> - The original text is unchanged apart from this header and the added resolution section.
> - A pre-refinement copy is kept in `ISOKOHUB/_backups/stage0-docs-20261214-192729/`.

---

## Objective

Implement safe, environment-aware backend network binding so that IsokoHub supports
Render-hosted Production, local online development, local connected workspace, and
local truly offline workspace — without exposing local modes to the LAN and without
breaking Render's expected binding behaviour.

---

## Verified Binding Behaviour

| Runtime | Bind host | Port source |
|---|---|---|
| Render Production | `0.0.0.0` | `process.env.PORT` (Render-assigned) |
| Local online development | `127.0.0.1` | fallback `3001` |
| Local connected workspace | `127.0.0.1` | fallback `3001` |
| Local truly offline workspace | `127.0.0.1` | fallback `3001` |
| Local testing (`dev:localtest`) | `127.0.0.1` | `PORT=3101` from `.env.local-test` |

The binding host is derived from a single expression in `server/src/index.js`:

```js
const bindHost = config.isProduction ? "0.0.0.0" : "127.0.0.1";
```

`config.isProduction` is `true` only when `NODE_ENV === "production"`.

---

## Files Changed

### `server/src/index.js`
- Replaced the hardcoded `"0.0.0.0"` string literal in `app.listen()` with `bindHost`
  derived from `config.isProduction`.
- Passes `server.address().address` (the OS-confirmed bound address) into
  `registerRuntime()` as the fourth argument.
- Exposes `backendHost` in both success and error branches of
  `/api/v1/health/runtime`.
- Fixed the startup log to print the actual bound address instead of the literal
  `"0.0.0.0"`.

### `server/src/config/env.js`
- Added a startup guard that rejects `NODE_ENV=production` when `DATABASE_URL`
  targets a local host (`localhost`, `127.0.0.1`, `::1`, `[::1]`).
- Added a second guard that rejects `NODE_ENV=production` when
  `config.databaseTarget.environment === "OFFLINE"`.
- Both guards call `process.exit(1)` with a named-variable error message (no
  values printed) before the server starts.
- The local-host set includes `"[::1]"` (with brackets) because the WHATWG URL
  parser returns the bracketed form for IPv6 literals.

### `server/src/utils/runtimeStatus.js`
- Added `bindHost` as an optional fourth parameter to `registerRuntime()`.
- Stores it as `backendHost` in the identity record (`null` when omitted).

### `server/tests/platform/binding.unit.test.js`
- Added section 10: production + local database guard (6 tests).
- Added section 11: backend host runtime registration (5 tests).
- Added `"[::1]"` to the `LOCAL_HOSTS` set in the test helper to match `env.js`.

### `server/tests/platform/email-delivery.unit.test.js`
- Updated the `configEnv` fixture to use a non-local Neon-style `DATABASE_URL`.
- The previous fixture used `localhost:5432` as a convenience placeholder for a
  production config test. The new production + local database guard correctly
  rejects that combination, so the fixture was updated to represent a genuinely
  valid production configuration.

---

## Security Guards Added

### Production + local database rejection (`env.js`)
Prevents a developer from accidentally starting the server in production mode
(which binds to `0.0.0.0`) while pointing at a local database. Catches:
- `NODE_ENV=production` + `DATABASE_URL` hostname in
  `{localhost, 127.0.0.1, ::1, [::1]}`.
- `NODE_ENV=production` + `databaseTarget.environment === "OFFLINE"`.

### IPv6 loopback coverage
The WHATWG URL parser returns `"[::1]"` (with brackets) for IPv6 literals, not
`"::1"`. Both `env.js` and the test helper include the bracketed form. This was
discovered as a real gap during the first test run (test `"production + ::1
DATABASE_URL is rejected"` failed on the first execution).

---

## Runtime Visibility

`/api/v1/health/runtime` now includes `backendHost` alongside the existing
`backendPort`. The value is taken from `server.address().address` — the address
the OS confirmed at bind time — not from the intended configuration string.

Example response fields (no credentials or connection strings are included):

```json
{
  "instanceId": "...",
  "environment": "OFFLINE",
  "processId": 12345,
  "backendPort": 3001,
  "backendHost": "127.0.0.1",
  "startupTime": "...",
  "database": { "name": "isokohub_local", "type": "Local PostgreSQL" },
  "connectionVerified": true,
  "migrations": { "status": "UP_TO_DATE", "applied": 26, "expected": 26, "pending": 0 }
}
```

---

## Test Results

| Suite | Tests | Pass | Fail |
|---|---|---|---|
| `binding.unit.test.js` | 26 | 26 | 0 |
| Full unit suite (13 files) | 94 | 94 | 0 |

All 26 binding tests and all 94 unit tests across 13 files pass with zero failures.

### Binding test coverage (26 tests)

1. Production binds to `0.0.0.0` and uses `process.env.PORT`
2. Production does not fall back to `3001` when `PORT` is set
3. Local online dev binds to `127.0.0.1` on port `3001`
4. Local connected workspace binds to `127.0.0.1` on port `3001`
5. Offline mode binds to `127.0.0.1` on port `3001`
6. Offline mode cannot accidentally become production
7. Invalid `PORT` value is rejected
8. Offline config rejects non-loopback `DATABASE_URL`
9. Vite proxy default target resolves to loopback in all local modes
10. Vite proxy `/api` and `/uploads` paths are covered
11. Health-check paths are at expected locations
12. Offline startup guard rejects missing `.env.offline`
13. Offline startup guard rejects placeholder secrets
14. Non-offline non-production mode binds to `127.0.0.1`, not `0.0.0.0`
15. `databaseTarget` classification is unaffected by binding change
16. Production + `127.0.0.1` `DATABASE_URL` is rejected
17. Production + `localhost` `DATABASE_URL` is rejected
18. Production + `::1` `DATABASE_URL` is rejected
19. Production + Neon remote `DATABASE_URL` is accepted
20. Non-production + local `DATABASE_URL` is accepted (`dev:localtest` scenario)
21. Non-production + remote `DATABASE_URL` is accepted
22. `registerRuntime` stores `backendHost` when supplied
23. `registerRuntime` stores `0.0.0.0` as `backendHost` for production
24. `registerRuntime` stores `null` `backendHost` when argument is omitted
25. `registerRuntime` preserves `backendPort` alongside `backendHost`
26. `registerRuntime` preserves all existing identity fields

---

## Restrictions Observed

- No database migrations run.
- No database records modified.
- No deployment to Render.
- No new dependencies installed.
- No commits or pushes made.
- No secrets printed or exposed.

---

## Outstanding Security Task

**PostgreSQL network isolation — not resolved by this task.**

The active `postgresql.conf` at `C:/Program Files/PostgreSQL/18/data/postgresql.conf`
has `listen_addresses = '*'`, meaning PostgreSQL accepts TCP connections on all
network interfaces including the LAN.

`pg_hba.conf` mitigates this: every `host` rule is scoped to `127.0.0.1/32` or
`::1/128` with `scram-sha-256`. Remote TCP connections are accepted at the socket
level but rejected at authentication before any credential exchange completes.

**Current state:** defence-in-depth gap. The PostgreSQL port is reachable from the
LAN but no authentication path exists for remote clients.

**Required action (owner approval needed):** Change `listen_addresses = 'localhost'`
in `postgresql.conf` and restart PostgreSQL. This closes the port at the network
layer rather than relying solely on `pg_hba.conf`. This change must not be made
during active development sessions and requires verifying that no other local
services depend on remote PostgreSQL access on this machine.

**This task must not be closed until the PostgreSQL binding is addressed or the
owner explicitly accepts the current `pg_hba.conf`-only mitigation as sufficient.**

### Outstanding Security Task — Resolution (verified 2026-12-14)

The PostgreSQL binding was addressed. Independent verification, reported by the project owner on
2026-12-14, established:

| Check | Verified result |
|---|---|
| PostgreSQL `listen_addresses` | `localhost` |
| Active listeners | Confirmed on `127.0.0.1` and `::1` |
| `DATABASE_URL` connection | Connected to `isokohub_local` |
| `DIRECT_URL` connection | Connected to `isokohub_local` |
| Table count reported through each connection | 43 |

With `listen_addresses = localhost`, PostgreSQL binds to loopback addresses only. This is the
network-layer closure the required action above asked for, so the closure condition of this task
is met.

**Not covered by this verification** (stated so that nothing beyond it is claimed):
- `pg_hba.conf` was not re-inspected as part of this verification.
- The binding and unit test results recorded under "Test Results" come from the original task run.
  They were not re-run during the 2026-12-14 reconciliation.
- No configuration file, database record or source file was changed by the reconciliation of this
  document.
