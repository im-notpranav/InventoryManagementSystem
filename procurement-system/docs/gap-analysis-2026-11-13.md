# Gap analysis (v6), 2026-11-13

Scope: the whole procurement-system after the v5 build. It covers the backend routes, the
Prisma schema, the frontend navigation and the frontend build. Earlier agreed specs:
the v3 workflow redesign, the warranty and subscription tracker, the v4 order cycle and the v5 gap features.

## Status

Fixed on 2026-11-13: A1, A2, A3, A4, B1, B2 and B3. Each fix was tested live against a throwaway copy of
the real database: 26 API checks plus a browser check of the file links. Uploaded files are now served by
`GET /api/files/:name` after an access check; `/uploads` is no longer public.

Also fixed (A8, found while testing): the stock, warranty, subscription, product and category lists had no
role check, so vendors and the watchman could read every department's stock and subscription costs. These
9 read routes now allow only Admin, Department User and Accountant (tested: 45 checks).

Everything else below is still open.

## 1. How the system works today

Order cycle (statuses in brackets):

1. Faculty (role `Department User`) raises a purchase request. It holds items, quantities, a required-by
   date and the principal's letter [pending]. The faculty member can edit it, withdraw it, or fix and resubmit it after a rejection.
2. The HOD (role `Admin` with a department) approves or rejects it [approved / rejected]. An `Admin`
   with no department is the super admin and sees every department.
3. The HOD sends an RFQ to registered vendors or to any email address. Unknown emails get a vendor
   record and an invite link. The RFQ has a closing date [rfq_sent]. An hourly job reminds vendors before closing
   and tells the HOD at closing.
4. Vendors quote a price per item, a delivery date and a PDF. They can revise the quote until it closes.
5. The HOD selects one quote. The other quotes are rejected and those vendors get an email. A work order is created [wo_issued].
6. The vendor uploads an invoice for each shipment, then adds the dispatch details. Dispatch creates a gate pass
   with a QR code and a 6-digit code [in_delivery].
7. The watchman scans the code and taps Match or Mismatch. A mismatch blocks the shipment until the HOD
   allows a retry.
8. The faculty member or the HOD reviews the goods: accepted or rejected quantity, plus an optional warranty. Accepted quantity
   goes into the department's stock. Rejected quantity stays open on the work order.
9. The accountant views the full trail, then approves the bill or sends it back. The accountant records
   payments, which can be partial [paid]. When every quantity is accepted the work order and request close [completed].
10. Side paths: the HOD can extend the deadline, cancel the remaining quantity or cancel the work order. The vendor can
    decline the work order. Both can re-open the losing quotes or close the request.

Around the cycle: dashboard, monthly reports (PDF and Excel, auto email on day 1, Send now, send
history), daily email reminders, late-order emails, warranty and subscription tracker, chatbot,
in-app notifications, and the phone-first gate view.

Health check: `vite build` passes. The working tree is committed, except the `everything-claude-code` submodule.

## 2. Gaps found

Severity: High = data leak or wrong money or stock. Medium = a workflow dead end or wrong data
over time. Low = polish, or something worth knowing.

### A. Access and security

| # | Sev | Gap | Where |
|---|-----|-----|-------|
| A1 | High | Any logged-in user, a vendor included, can call `GET /api/vendors/:id` for another vendor. The response holds that vendor's quote submissions with prices and its work orders. One vendor can read a competitor's sealed quote before selection. | `vendors.routes.js:22` |
| A2 | High | `GET /api/vendors` has no role check. Every vendor can see the full supplier list with emails. | `vendors.routes.js:11` |
| A3 | Medium | `GET /api/purchase-requests` (the list) has no role check. `requestScope` returns `{}` for Vendor and Watchman, so they get every request in every department: requester names and emails, items and approval comments. Prices are not included. | `purchase-requests.routes.js:72`, `orderCycle.js requestScope` |
| A4 | Medium | Uploaded files are public. `/uploads` is served by `express.static` with no login. Anyone with a link can open principal letters, invoices, quotation PDFs and gate photos. This includes faculty, who must not see prices. File names are hard to guess, but they appear in emails. | `server.js:51` |
| A5 | Low | The watchman's work-order scope is `{}`, so the watchman can read every work order with prices. The watchman does not need prices. | `work-orders.routes.js:38` |
| A6 | Low | The role of super admin is implied, not stored. Any `Admin` saved without a department silently becomes a super admin. | `orderCycle.js isHod/requestScope` |
| A7 | Low | There is no startup check for `JWT_SECRET`. If it is missing, every login fails with a 500 error instead of a clear message at boot. | `config/env.js` |

### B. Data integrity (double clicks and two tabs)

Several write routes check the status first and then write in a separate step. Two quick requests can
both pass the check.

| # | Sev | Gap | Where |
|---|-----|-----|-------|
| B1 | High | Goods review: a double submit adds the accepted quantity to stock twice and creates duplicate warranties. | `shipments.routes.js:355` then the transaction at :378 |
| B2 | High | Record payment: two submits can both pass the balance check, so the bill is overpaid. | `billing.routes.js:269-296` |
| B3 | Medium | Quote select: two clicks on different quotes can create two work orders for one request. | `quotations.routes.js` select |
| B4 | Low | Gate check: a double tap stores two gate-check rows. A Match and a Mismatch sent together leave a mixed state. | `gate-entry.routes.js:82-101` |

Fix pattern: do the status change as a guarded update, for example
`updateMany({ where: { shipment_id, status: 'received' } })`, inside the transaction. Stop if the count is 0.

### C. Order-cycle gaps

| # | Sev | Gap |
|---|-----|-----|
| C1 | Medium | Re-sending an RFQ (or a new RFQ to the same invited email) makes a new invite token. The link in every earlier email stops working. A vendor invited to two requests loses the first link. (`purchase-requests.routes.js` RFQ loop) |
| C2 | Medium | The HOD cannot close or cancel a request that is approved or `rfq_sent`. Only the faculty member can withdraw it. If the faculty member is away or has left, the request stays open forever. |
| C3 | Medium | Department scoping uses the requester's current department (`user.department`), not the `PurchaseRequest.department` snapshot added in v5. If a faculty member moves department, their old requests, work orders, bills and stock move to the new HOD. New stock from those orders also goes to the new department. |
| C4 | Low | On-screen dates ("today", past-date checks) use the server's local time. Reports use IST. This is fine while the server runs in India; it is wrong on a cloud host set to UTC. |

### D. Inventory and master data

| # | Sev | Gap |
|---|-----|-----|
| D1 | Medium | Stock never goes down. There is no issue, consume or transfer action. The only way to lower stock is to overwrite the quantity by hand. |
| D2 | Medium | A manual stock edit (`PUT /inventory/:id`) needs no reason and leaves no history. Invalid input becomes `NaN` and a 500 error. |
| D3 | Low | `reorder_point`, `min_stock` and `max_stock` are stored, but no low-stock alert or "raise request" shortcut uses them. There is only a `/low-stock` list. |
| D4 | Low | Products and categories can only be created. They cannot be edited, merged or deactivated (`is_active` is never used). Product names typed into requests create duplicates in "General". |
| D5 | Low | `Vendor.rating` and `performance_score` are never written. Vendor performance exists only inside the monthly report. |

### E. Accounts

| # | Sev | Gap |
|---|-----|-----|
| E1 | Low | There is no self-service "forgot password". Only an admin can reset a password. |
| E2 | Low | The accountant has no dashboard (nav shows only Bills and Reports), although `/reports/dashboard` allows the role. |

### F. Engineering and operations

| # | Sev | Gap |
|---|-----|-----|
| F1 | High | There are no automated tests of any kind, and no CI. Each change to the order cycle is checked by hand. |
| F2 | High | There is no backup routine for the real database. Migrations v4 and v5 were applied without a backup. There is one old dump in the repo root (`inventbot-backup.dump`). |
| F3 | Medium | `AuditLog` is written only at login. `audit.middleware.js` exists but no route uses it. `CONTEXT.md` says every write is logged. Approval logs, gate checks and payments keep their own trail, but user, vendor, product and stock edits leave none. |
| F4 | Low | `CONTEXT.md` is out of date. It lists Zustand, Warehouses, POs, GRs and Invoices, and every box is unchecked. |
| F5 | Low | Test data labelled `GAP-V5-TEST` (PR-2026-CSM-0003/0004, WO-2026-CSM-0003/0004) is still in the real DB and appears in reports. |
| F6 | Low | `Budget` table is unused (budget vs actual was not picked in v5, so this is intentional). `utils/sms.js` is never imported. |
| F7 | Low | Uploads are stored on the local disk inside OneDrive (63 files). There is no size or retention plan, and they are not in any backup. |

## 3. Working as designed (do not treat as gaps)

- Faculty never see prices. This is done by `hidePrices.middleware.js` and `canSeePrices` in the frontend.
- The HOD can select a quote before closing (with a warning). Selecting closes the RFQ.
- There is no extra approval for high-value work orders, and late delivery is not part of the vendor score.
- There is no budget vs actual and no "savings from quotes" in reports.
- There is no PIN login or long session for the watchman.

## 4. Suggested order

1. Close the leaks A1–A4 and the double-submit bugs B1–B3. These are small, contained changes.
2. Set up a DB backup (F2) before the next migration.
3. Add stock issue with a reason and history (D1, D2). Then fix the department snapshot scoping (C3).
4. Fix the invite token reuse (C1) and add an HOD close-request action (C2).
5. Add a smoke-test suite for the order cycle (F1). Then turn on the audit log for writes (F3).
6. Do the polish items as time allows.
