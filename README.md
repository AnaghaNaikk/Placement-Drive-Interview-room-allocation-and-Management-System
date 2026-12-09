# Smart Placement Scheduler

Placement-drive interview room booking with automatic conflict detection and approval-based cascade resolution.

**Stack:** React + Vite · Node.js + Express · **TiDB** (MySQL-compatible) · REST + JWT
**Dataset:** the nine supplied CSVs (52,250 rows) in the existing nine-table ER structure — no tables or columns were added.

## 1. Who can do what

| | Admin | Placement Officer | Recruiter | Student |
|---|:-:|:-:|:-:|:-:|
| User accounts, roles, recruiter creation | ✅ | | | |
| System totals (users by role, record counts) | ✅ | | | |
| Placement drives (create / edit) | | ✅ | view own company's | eligible ones only |
| Rooms (add / edit / maintenance) | | ✅ | view availability | |
| Companies | | ✅ | own company | |
| Students directory | | ✅ | | own profile |
| Create room booking | | ✅ (instantly confirmed) | request (pending until confirmed) | |
| Confirm / decline requests, assign students | | ✅ | | |
| Conflicts, cascade proposals, **approve / reject** | | ✅ **only role** | | |
| Reports & CSV export | | ✅ | | |
| Own bookings / interview schedule | | all | own company's | own interviews |
| Notifications | | | conflicts & room moves on own bookings | schedule changes |

These rules are enforced **on the server** (`engines/e4Web.js`); the UI only mirrors them. Every request re-reads the account from the database, so a role change applies immediately.

**Recruiter ↔ company link (no schema change):** a recruiter belongs to every company whose contact e-mail has the same domain as the recruiter's e-mail (e.g. `rae@acme.com` ↔ `hr@acme.com`). The Admin picks the company when creating the account and the API refuses a mismatching e-mail domain. The dataset's company e-mails are not unique, which is why this is a *set* of companies.

## 2. Workflow

1. Recruiter or Placement Officer submits a request (drive → date is the drive's date, room, times, expected students, panel size).
2. The system checks: room exists & active, capacity, room overlap, the drive's panel (same drive cannot sit in two rooms at once), student overlaps. Overlap rule: `Start1 < End2 AND Start2 < End1`; cancelled/completed bookings are ignored.
3. Hard problems (capacity, maintenance, panel, student) → rejected with reasons and free alternative rooms.
4. A pure **room clash** is explained and, if feasible, the user may *request a change*: the request is saved as **pending** and a BFS plan (max depth 3, visited set, greedy best-fit, never displacing higher-priority bookings) is stored as `proposed` rows in `CascadeActions`. **Nothing moves.** For each displaced booking the planner tries, in order: a free room at the same time (`room_changed`), a later/earlier slot the same day (`time_shifted`), displacing a lower-priority booking, and finally a smaller room that still seats at least 60 % of the expected students (`capacity_adjusted`).
5. **Cascade proposals** lists every open row of `CascadeActions` — engine rows (`proposed`) and imported dataset rows (`pending`) of all four types (`room_changed`/`room_reassigned`, `time_shifted`, `capacity_adjusted`, `booking_cancelled`). The Placement Officer can **Approve**, **Modify & approve** (override the room and/or start time inline; a *Check* button dry-runs it) or **Reject**. Approval re-validates everything inside one transaction (rooms locked in order) and updates `Bookings`, `CascadeActions` and the open `Conflicts` together or not at all. Imported rows that no longer match the current booking are flagged with the reason and can only be approved through *Modify & approve* (or rejected); rejecting an imported row never cancels a booking.
6. Maintenance works the same way: relocation is proposed, approved, then the room can be taken out of service.

### Scheduling guardrails
* Campus hours **08:00–20:00**; a booking may not span midnight (HTTP 400 with a clear message).
* **15-minute turnover buffer** between consecutive bookings in the same room (HTTP 400 naming the earliest start / latest end). Genuine overlaps still follow the clash/cascade flow.
* Configurable: `BUSINESS_HOURS_START`, `BUSINESS_HOURS_END`, `ROOM_TURNOVER_MINUTES`.

### TiDB safety
* Every multi-statement transaction is retried up to 3 times (fresh connection each time, exponential backoff) on TiDB/MySQL transient errors 8002, 8005, 9007, 1213, 1205; if still failing the API answers 503 and nothing was changed.
* `app.set('trust proxy', 1)` so rate limiting sees the real client IP behind a proxy (`TRUST_PROXY=0` disables, or set the hop count).

Recruiter requests without a clash simply wait as `pending` until an officer confirms them.

## 3. Four engines (code layout)

| Engine | File | Responsibility |
|---|---|---|
| E1 DBMS | `backend/src/engines/e1Dbms.js` | transactions, `SELECT … FOR UPDATE`, booking/cascade/conflict records |
| E2 DSA | `backend/src/engines/e2Dsa.js` | interval overlap, BFS cascade planner, visited set, best-fit, depth ≤ 3, eligibility |
| E3 OS | `backend/src/engines/e3Os.js` | per-room mutex, ordered locking (deadlock-free) |
| E4 Web | `backend/src/engines/e4Web.js` | REST routes, JWT, role-based access |

The UI deliberately shows none of this to end users.

## 4. Setup (Windows / macOS / Linux)

Requirements: Node.js 20+, a TiDB database (TiDB Cloud free tier works), Python 3 (optional, for the CSV validator).

1. **Create the database objects:** run `backend/sql/schema.sql` in TiDB (SQL editor / any MySQL client). It creates `placement_scheduler_final` and the nine tables (foreign keys and CHECK constraints included — TiDB 7.2+/8.x enforce both).
2. **Configure:** copy `backend/.env.example` → `backend/.env` and fill in your TiDB host/user/password and a random `JWT_SECRET`. Never commit `.env`.
3. **Install:** `npm install && npm run install:all`
4. **Import data:** `cd backend && npm run import-data` (batched; safe to re-run, never overwrites).
5. **Demo logins:** `npm run setup-demo` sets the password `password` for the first Admin, Placement Officer and Student and prints their User IDs. Sign in with the **User ID** (e-mails are not unique in the dataset). Create a Recruiter from *Admin → User accounts*.
6. **Run:** `npm run dev` from the project root (API on :5000, UI on :5173).

Change demo passwords after the demonstration (key icon in the sidebar).

## 5. Tests

```bash
npm test                      # 36 unit tests — no database needed (planner, BFS depth, best-fit, mutex, eligibility…)
npm run test:integration      # 74 API/database tests — needs RUN_DB_TESTS=1 and a database whose name ends in _test
npm run build                 # frontend production build
```

Integration tests refuse to run against any database not ending in `_test`; they create and wipe their own fixtures:

```bash
# macOS/Linux                                   # Windows PowerShell
RUN_DB_TESTS=1 DB_NAME=placement_scheduler_test npm run test:integration
# $env:RUN_DB_TESTS=1; $env:DB_NAME='placement_scheduler_test'; npm run test:integration
```
(use your TiDB credentials in `.env`; the test database is created from `schema.sql` automatically).

## 6. Security notes

* `JWT_SECRET` ≥ 32 chars is mandatory (server refuses to start otherwise). Login is rate-limited; failures give one generic message.
* All SQL is parameterised; CSV exports neutralise spreadsheet formulas; `/api/health` reveals nothing.
* If a `.env` containing real database credentials was ever shared or committed, **rotate that password**.
