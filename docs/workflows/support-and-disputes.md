# Support cases and disputes

| | |
|---|---|
| **Status** | Target workflows (Proposed unless marked), 2026-12-09 |
| **Template** | As in [customer-workflows.md](customer-workflows.md) |
| **Rules** | [business-rules.md §11](../requirements/business-rules.md#11-customer-reports-and-disputes-br-sup) |

CampusBite has no reporting or support; the only channels are the vendor's phone number and review replies. Everything here is new.

## 1. Case model

```
 SupportCase  (reference code, customer, subject, category, related order/listing/business,
   │           overall status, original report – immutable, evidence)
   ├── CaseRecipient: BUSINESS (businessId)  ── status, assignee (member), thread
   ├── CaseRecipient: PLATFORM               ── status, assignee (staff), thread
   ├── CaseMessage   (author, thread, visibility: PARTIES | PLATFORM_BUSINESS | INTERNAL_*, attachments)
   ├── CaseEvent     (created, assigned, status changed, escalated, action linked, reopened …)
   └── CaseAction    (links to refund, suspension, moderation, intervention – all audited)
```

**Confirmed:**
- A report to **both** recipients is one case with two recipient assignments.
- The original report and its evidence are preserved and immutable.

**Visibility [Proposed]:**

| Party | Original report | Customer↔business thread | Customer↔platform thread | Business internal notes | Platform internal notes |
|---|---|---|---|---|---|
| Customer | ✔ | ✔ | ✔ | ✘ | ✘ |
| Business members (`cases.view`) | ✔ (only if a business recipient exists) | ✔ | ✘ | ✔ | ✘ |
| Platform staff (`platform.cases.view`) | ✔ | ✔ (audited access) | ✔ | ✘ | ✔ |

Business internal notes stay inside the business (BR-SUP-06). If an investigation needs them, the platform asks the business to share them in the platform↔business thread. Whether the platform should have direct access is left for owner review rather than assumed.

**Overall case status** is derived from the assignments: `OPEN` while any assignment is open; `RESOLVED` when all are resolved; `CLOSED` after the reopen window (BR-SUP-09, BR-SUP-11).

---

## WF-SUP-01 Customer opens a report

- **Actors:** customer.
- **Preconditions:** verified account. For order-related reports, the customer is the order's customer (BR-SUP-03).
- **Main steps:**
  1. Start from an order, listing, business, or the help page.
  2. Choose a category (OD-23: for example item not as described, not received, payment problem, refund, safety, account, other).
  3. Choose recipients: **the business**, **IsokoHub**, or **both**. The UI explains the difference.
  4. Write the description and attach evidence (images or documents, to private storage).
  5. Submit. The system creates **one** `SupportCase` plus one `CaseRecipient` per chosen recipient.
- **Alternatives:**
  - Categories such as safety, fraud or account problems may require IsokoHub as a recipient [Proposed].
  - Reports about a suspended or closed business automatically go to IsokoHub (BR-SUP-12).
- **Failures:** order not owned → 404; attachment rejected; rate limit (abuse protection).
- **Data:** `SupportCase`, `CaseRecipient`, `CaseMessage` (original, immutable), `MediaAsset` (private), `CaseEvent`.
- **Notifications:** customer acknowledgement with the reference code; each recipient's queue and notification.
- **Final state:** case `OPEN`; assignments `OPEN`.
- **AC:**
  - Choosing "both" never creates two cases.
  - The original text and evidence can't be edited afterwards.

## WF-SUP-02 Business handles its assignment

- **Actors:** members with `cases.view` and `cases.respond`.
- **Main steps:**
  1. The member sees the business case queue (filters: status, age, category) and assigns a member.
  2. They reply in the customer thread and add internal notes.
  3. They take actions within their permissions: cancel the order, initiate a refund (WF-ORD-07), replace an item.
  4. They set the assignment to `AWAITING_CUSTOMER` or `RESOLVED`, with a resolution summary.
- **Failures:** member without permission → 403; the customer has escalated meanwhile (the business stays a participant).
- **Notifications:** the customer on each reply and resolution.
- **AC:** the business never sees the platform thread or platform notes (BR-SUP-04).

## WF-SUP-03 Escalate to IsokoHub

- **Actors:** customer, business (`cases.escalate`) or platform staff.
- **Preconditions:** the case has no active platform recipient. A customer can escalate after a business response, or after the response target passes (OD-23).
- **Main steps:** choose escalate and give a reason. The system **adds** a `PLATFORM` recipient to the same case, with a `CaseEvent` of type escalated.
- **AC:**
  - No duplicate case is created (BR-SUP-07).
  - The platform sees the full history.

## WF-SUP-04 Platform handles its assignment

- **Actors:** platform staff with `platform.cases.view`, `.handle`, `.assign`.
- **Main steps:**
  1. Triage the platform queue: priority, category, SLA timers (OD-23); assign to staff.
  2. Investigate: case threads (audited), the related order, payments, listing, business history.
  3. Communicate with the customer in the platform thread. The platform can also write to the business through a platform↔business thread [Proposed].
  4. Take actions through their own workflows, each linked as a `CaseAction`:
     - refund approval (WF-ORD-07)
     - order intervention (WF-ADM-08)
     - listing or review moderation (WF-ADM-07)
     - business or user suspension (WF-ADM-05)
  5. Resolve with a summary.
- **Failures:** conflict of interest → refused (BR-ADM-05).
- **AC:**
  - Every action is in both the case timeline and the audit log (BR-SUP-10).
  - Internal notes aren't visible to the customer or the business.

## WF-SUP-05 Exceptional escalation to the owner

- **Actors:** staff with `platform.cases.escalate_owner`; the owner.
- **Main steps:** the staff member escalates with a reason (for example legal exposure, staff misconduct, high-value dispute); the owner is added as a participant and notified; the owner decides or directs, and the decision is recorded.
- **AC:**
  - The owner isn't in any routine queue (BR-SUP-08).
  - Every escalation to the owner is audited.

## WF-SUP-06 Resolve, reopen, close

- **Main steps:**
  1. An assignment is resolved with a summary; the customer is notified.
  2. When all assignments are resolved, the case is `RESOLVED`.
  3. The customer may reopen within the window (proposed: 14 days); the reopened assignment returns to `OPEN`.
  4. After the window, the case becomes `CLOSED`; a new report links to the old one.
- **AC:** history is never deleted, and retention follows OD-09.

## WF-SUP-07 Business-initiated report to IsokoHub

- **Actors:** business member with `cases.escalate`.
- **Examples:** abusive customer, fraudulent order, platform problem.
- **Main steps:** like WF-SUP-01, with the business as reporter and IsokoHub as the only recipient.
- **AC:** the reported customer doesn't see the case unless the platform involves them.

## Disputes

A **dispute** is a case where the customer and the business disagree about an outcome, usually a refund.

- **Resolution:** IsokoHub resolves disputes through WF-SUP-04.
- **Payment-provider chargebacks:** if the chosen provider supports them (OD-03), they arrive as provider events. They open or attach to a case automatically (Proposed) and are handled by `platform.refunds.approve` holders.
- **Who bears the cost** of dispute outcomes: OD-04 / OD-07.
