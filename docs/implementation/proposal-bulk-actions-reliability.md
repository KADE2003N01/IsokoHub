# Bulk actions: current limitation and future improvement

Status: **current behaviour kept, as decided by the Platform Owner.** This document records the limitation and proposes an improvement for later approval.

## 1. How bulk actions work today

Ticked rows on the following pages can be changed together:

- Admin Portal: Customers, Vendors, Candidates, Administrators, Businesses, Marketplace listings, a business's listings.
- Vendor area: Items, Promos.

How it runs (`client/src/lib/bulkActions.js` `runBulk`; the vendor pages use their own simple loops):

1. One confirmation window. In the Admin Portal it also takes one reason and, when needed, one two-factor code.
2. **The browser** then sends one request per record, one after another, to the same route the single-row button uses. The server checks permission for each record, applies each record's rules, and writes one audit entry per record with the reason.
3. When a two-factor confirmation expires (after 120 seconds), the next request asks for a new code and continues. If the code is cancelled, the rest is left unchanged and reported.
4. The person sees a summary: how many were done, and which failed, with the server's reason for each.

There are no bulk server routes. Sync has no bulk actions, by decision.

## 2. Limitation

Because the loop runs **in the browser**:

- **Closing the tab, losing the connection, or the computer sleeping stops the batch part-way.** Records already sent are done and audited; the rest are untouched. Nothing is half-applied to a single record, because each request is all-or-nothing.
- **There is no record of the batch as a whole.** The audit log has an entry per record, but nothing ties them together as one operation, so it's harder to answer "what did this bulk action do?" later.
- **Large batches are slow on a slow link.** Each record is a separate round trip; with about 0.3–3 seconds per request, 100 records take about 0.5–5 minutes.
- **The result appears only in the page that ran it.** If the page is closed, the summary is lost, though the audit log still has every change.

Things that are **not** limitations:

- No permission or security check is skipped.
- No record is changed without its own audit entry.
- Retrying is safe:
  - Suspend, Reinstate, Remove and Restore refuse or ignore records already in the target state.
  - Delete refuses records already deleted.
  - The vendor availability and promo switches are only sent for records in the opposite state.

## 3. Proposed improvement (for later approval)

**Server-side batch jobs with a batch ID.**

1. **New table `BulkOperation`:** `id`, `kind`, `actor_id`, `reason`, `requested_ids` (JSON), `status` (QUEUED / RUNNING / DONE / PARTIAL / CANCELLED), counts, `created_at`, `finished_at`. Each per-record audit entry gets `bulk_operation_id`.
2. **New route per kind**, e.g. `POST /platform/bulk/customers/suspend` with `{ ids, reason }`:
   - It checks the same permission and the same fresh two-factor as the single-record route, **once at the start**.
   - It then records the batch and returns its ID straight away.
3. **A worker on the server** runs the records one by one by calling **the same service functions** the single-record routes use. Rules and audit entries stay identical; each entry adds the batch ID.
4. **The page shows progress** (`GET /platform/bulk/:id`) and can be closed: the batch finishes on the server, and the result stays available afterwards (a "Recent bulk actions" list).
5. **Limits:** at most N records per batch (e.g. 200), one running batch per administrator, and a Cancel button that stops before the next record.

**Cost and risks:**
- one migration (new table, plus a nullable column on the audit table);
- one worker loop;
- one route per bulk kind (about 10).

The two-factor check moves from "per request" to "once per batch". That's a security decision for the Platform Owner: the current 120-second window would no longer apply to records processed later in the batch. An alternative that keeps today's guarantee is to cap a batch to what can finish within the window.

On Render's free or small instances a worker stops when the instance sleeps. Batches would resume on restart (status RUNNING with remaining IDs).

**Recommendation:** keep the browser loop for now; most batches are small. Reconsider when batches regularly exceed about 50 records, or when an auditor needs batch-level records.
