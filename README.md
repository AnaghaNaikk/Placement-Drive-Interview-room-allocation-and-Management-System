# Smart Placement Scheduler

*Placement drive interview room allocation and management system* — campus placement-drive interview room booking with automatic conflict detection, priority protection, and approval-based cascade resolution.

**Stack:** React 18 + Vite · Node.js + Express · TiDB Cloud Serverless (MySQL-compatible, TLS 1.2+) · REST + JWT

**Dataset:** Nine supplied CSV files (**52,250 rows**) loaded into the existing nine-table 3NF schema (`Users`: 5,050 · `Rooms`: 100 · `Companies`: 200 · `PlacementDrives`: 500 · `Students`: 5,000 · `Bookings`: 10,000 · `StudentBookings`: 30,000 · `Conflicts`: 1,000 · `CascadeActions`: 400). No tables or columns were added.

---

## 1. Roles & Permissions

| Feature | Admin | Placement Officer | Recruiter | Student |
| :--- | :---: | :---: | :---: | :---: |
| User accounts, roles, recruiter creation | ✅ | — | — | — |
| System totals (users by role, record counts) | ✅ | — | — | — |
| Placement drives | — | ✅ (create / edit) | View own company's | View eligible ones only |
| Rooms | — | ✅ (add / edit / maintenance) | View availability | — |
| Companies | — | ✅ | Own company | — |
| Students directory | — | ✅ | — | Own profile |
| Create room booking | — | ✅ (instantly confirmed) | Request (pending until confirmed) | — |
| Confirm / decline requests, assign students | — | ✅ | — | — |
| Conflicts, cascade proposals, approve / reject | — | ✅ (only role) | — | — |
| Reports & CSV export | — | ✅ | — | — |
| Own bookings / interview schedule | — | All | Own company's | Own interviews |
| Notifications | — | — | Conflicts & room moves on own bookings | Schedule changes |

* **Server-side enforcement:** All permission rules are enforced in `backend/src/engines/e4Web.js`; the UI only mirrors them. Every request re-reads the account from the database so role changes take effect immediately.
* **No public self-signup:** Accounts are provisioned from the dataset/Admin portal rather than open registration.
* **Recruiter ↔ company link (no schema change):** A recruiter belongs to every company whose contact email shares the recruiter's email domain (e.g., `rae@acme.com` ↔ `hr@acme.com`). The Admin selects the company during account creation, and the API rejects any mismatching email domain. Because company emails are not unique in the dataset, this maps to a set of companies.
* **Eligible drives (Students):** Students can only *view* placement drives matching their profile eligibility rules (read-only).

---

## 2. Booking & Cascade Workflow

1. **Submit request:** A Recruiter or Placement Officer submits a booking request (drive → date matches the drive's date, room, start/end times, expected students, panel size).
2. **Validate constraints:** We check that the room exists and is active, meets capacity, has no room overlap, has no panel clash (the same drive cannot occupy two rooms at once), and causes no student overlaps. Overlap rule: `Start1 < End2 AND Start2 < End1` (`cancelled` and `completed` bookings are ignored).
3. **Hard rejections:** Capacity, maintenance, panel, and student conflicts are rejected immediately with clear reasons and free alternative rooms.
4. **Clash-free requests:** A Placement Officer booking is confirmed immediately. A Recruiter request without a clash waits as `pending` until an officer confirms it.
5. **Pure room clash & BFS cascade plan:** The clash is explained and, if feasible, the user may request a change. The request is saved as `pending` and our BFS planner (**max depth 3**, visited set, greedy best-fit, never displacing higher-priority bookings) stores `proposed` rows in `CascadeActions` without moving anything. For each displaced booking, the planner tries in order:
   1. A free room at the same time (`room_changed`)
   2. A later or earlier slot the same day (`time_shifted`)
   3. Displacing a lower-priority booking
   4. A smaller room seating at least **60%** of expected students (`capacity_adjusted`)
6. **Human-in-the-loop approval:** **Cascade Proposals** lists every open `CascadeActions` row — engine rows (`proposed`) and imported dataset rows (`pending`) across `room_changed` / `room_reassigned`, `time_shifted`, `capacity_adjusted`, and `booking_cancelled`. The Placement Officer can **Approve**, **Modify & approve** (override the room and/or start time inline with a **Check** dry-run button), or **Reject**. Approval re-validates everything inside a single transaction (rooms locked in deterministic order) and updates `Bookings`, `CascadeActions`, and open `Conflicts` atomically. Imported rows that no longer match the current booking are flagged with the reason and can only be approved via **Modify & approve** (or rejected); rejecting an imported row never cancels a booking.
7. **Room maintenance:** Works through the same flow — relocation proposals are generated and approved before taking a room out of service.

### Scheduling Guardrails
* **Campus hours:** `08:00–20:00`; bookings cannot span midnight (returns HTTP `400` with a clear message).
* **Turnover buffer:** **15-minute** buffer between consecutive bookings in the same room (returns HTTP `400` naming the earliest valid start / latest valid end). Genuine overlaps still enter the clash/cascade flow.
* **Configurable environment variables:** `BUSINESS_HOURS_START`, `BUSINESS_HOURS_END`, `ROOM_TURNOVER_MINUTES`.

### TiDB Reliability & Proxy Handling
* Every multi-statement transaction retries up to **3 times** (fresh connection per attempt, exponential backoff) on transient TiDB/MySQL errors `8002`, `8005`, `9007`, `1213`, and `1205`. If retries are exhausted, the API returns HTTP `503` with no partial writes.
* `app.set('trust proxy', 1)` ensures rate limiting sees the real client IP behind a proxy (`TRUST_PROXY=0` disables it, or pass a custom hop count).

---

## 3. Four Engines (Code Layout)

| Engine | File | Responsibility |
| :--- | :--- | :--- |
| **E1 DBMS** | `backend/src/engines/e1Dbms.js` | Transactions, retry logic, `SELECT … FOR UPDATE`, booking/cascade/conflict persistence |
| **E2 DSA** | `backend/src/engines/e2Dsa.js` | Interval overlap, BFS cascade planner (depth ≤ 3, visited set), greedy best-fit, priority protection, eligibility |
| **E3 OS** | `backend/src/engines/e3Os.js` | Per-room mutex and ordered locking (deadlock-free concurrency) |
| **E4 Web** | `backend/src/engines/e4Web.js` | REST routes, JWT auth, server-side role-based access control |

The UI intentionally hides engine labels from end users.

---

## 4. Local Setup (Windows / macOS / Linux)

**Requirements:** Node.js 20+, TiDB (TiDB Cloud Serverless free tier supported, port `4000`, TLS 1.2+), Python 3 (optional, for the CSV validator).

1. **Create database objects:** Run `backend/sql/schema.sql` in TiDB (SQL editor or any MySQL client). It creates `placement_scheduler_final` and all nine tables with foreign keys and `CHECK` constraints (enforced by TiDB 7.2+/8.x).
2. **Configure environment:** Copy `backend/.env.example` to `backend/.env`, fill in your TiDB host/port/user/password, and set a random `JWT_SECRET` (minimum 32 characters). Never commit `.env`.
3. **Install dependencies:**
   ```bash
   npm install && npm run install:all
   ```
4. **Import dataset:**
   ```bash
   cd backend && npm run import-data
   ```
   *(Batched and idempotent — safe to re-run; never overwrites existing rows. Optionally run `npm run validate-data` to verify all 52,250 imported rows.)*
5. **Initialize demo logins:**
   ```bash
   npm run setup-demo
   ```
   Sets the password `password` for the first Admin, Placement Officer, and Student accounts and prints their User IDs (e.g., `U05002`, `U05001`, `U00001`). Sign in with the **User ID** (dataset emails are not unique). Create a Recruiter account from **Admin → User accounts**.
6. **Start the app** (from project root):
   ```bash
   npm run dev
   ```
   * **Backend API:** `http://localhost:5000`
   * **Frontend UI:** `http://localhost:5173` (or `5174` if `5173` is busy)

> Change demo passwords after demonstrations using the key icon in the sidebar.

---

## 5. Tests & Verification

```bash
npm test                      # 47 unit tests — no database needed (interval, planner, BFS depth, best-fit, mutex, retry, time, eligibility)
npm run test:integration      # 86 API/database tests — requires RUN_DB_TESTS=1 and a DB name ending in _test
npm run build                 # Frontend production build
```

Integration tests refuse to run against any database whose name does not end in `_test`; they automatically create the test schema from `schema.sql` and clean up their own fixtures.

**macOS / Linux:**
```bash
RUN_DB_TESTS=1 DB_NAME=placement_scheduler_test npm run test:integration
```

**Windows (PowerShell):**
```powershell
$env:RUN_DB_TESTS=1; $env:DB_NAME='placement_scheduler_test'; npm run test:integration
```

### Verified Highlights
* **Dataset integrity:** `TOTAL: 52250 / PASSED` across all nine tables (zero orphan foreign keys or duplicate primary keys).
* **Concurrency:** 12 simultaneous requests for the same room and time slot yielded **1 winner** and **11 HTTP `409` conflicts** (zero double-bookings).
* **Performance benchmark:** 40 legacy clashes analyzed in **0.8 s** (target ≤ 2 s).

---

## 6. Security Notes

* `JWT_SECRET` (≥ 32 characters) is mandatory; the server refuses to start otherwise.
* Passwords are hashed with `bcrypt`, login is rate-limited, and authentication failures return one generic message.
* All SQL queries are parameterized; TiDB Cloud connections enforce TLS 1.2+; CSV exports neutralize spreadsheet formula injection.
* `/api/health` exposes no internal configuration or secrets.
* `.env` and `node_modules` are excluded via `.gitignore`. If a `.env` containing real credentials is ever shared or committed, rotate the database password immediately.

---

## 7. Release, Rollback & Recovery

* **Production build & verification:** Run `npm run build` for the frontend production bundle, keep `.env` excluded from Git (configure via `.env.example`), and confirm both `npm test` and `npm run test:integration` pass before tagging a release commit on `main`.
* **Application rollback:** Inspect recent history with `git log --oneline -n 5`, revert the faulty commit with `git revert`, re-run `npm test` and `npm run build`, and restart the server.
* **Data safety & recovery:** Multi-statement mutations roll back atomically on error (leaving bookings, conflicts, and cascade records unchanged). `npm run import-data` never overwrites existing records; for catastrophic data issues, restore `placement_scheduler_final` from TiDB Cloud backup snapshots.

---

## 8. Known Limitations & Planned Next Steps

* **Manual UI testing:** Frontend workflows across all four role dashboards are validated manually (no automated Playwright/Selenium E2E suite).
* **Scale:** Concurrency testing validates single-college placement cell contention (12 simultaneous requests) rather than large-scale distributed load.
* **Notifications & exports:** Notifications are in-app only (no email/SMS), and PDF exports use the browser's print-to-PDF dialog.
* **Planned upgrade:** Replacing linear interval scanning in `e2Dsa.js` with an **Augmented Interval Tree** for larger datasets, plus final responsive UI polish across desktop, tablet, and mobile viewports.
