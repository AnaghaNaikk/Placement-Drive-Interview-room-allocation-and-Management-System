# Verification report

Run on the final code against a **real SQL database** loaded with the full 52,250-row dataset (MariaDB 10.11 as a MySQL-compatible stand-in — see limits).

| Check | Result |
|---|---|
| Schema executes; 9 tables; foreign keys + CHECKs | PASS |
| Import 52,250 rows (batched); re-run inserts 0 | PASS |
| Unit tests (planner/BFS/best-fit/depth/priority/maintenance, mutex, intervals, eligibility, time) | 47 / 47 PASS (adds multi-action planner, guardrails, retry helper) |
| Integration tests (auth, 29-endpoint × 4-role permission matrix, data isolation, booking rules, cascade propose/approve/reject/stale/atomicity, concurrency) | 86 / 86 PASS (adds guardrail 400s, buffer, all four action types approve/modify/reject, imported rows, all-or-nothing group, student schedule) |
| 12 simultaneous requests for one room+time | exactly 1 wins, rest 409 |
| 4 simultaneous approvals of one proposal | applied exactly once |
| Real-data cascade: 40 of the 130 legacy room clashes analysed | 40 / 40 feasible, 0.8 s |
| Frontend production build | PASS |
| Dataset DB (52,250 rows): Cascade proposals list | 169 open groups = all 41 `proposed` + 131 `pending` rows, across all 4 action types; 116 groups flagged with a specific reason (stale imported data), 53 clean |
| Browser run on dataset DB: Cascade proposals (incl. Modify & approve), Conflicts, Rooms, Reports, student schedule | PASS, no console errors |
| Browser run of all four roles (screenshots reviewed) + booking→clash→cascade request→proposal flow | PASS |

## Not verified here
* **TiDB itself.** The sandbox cannot reach your TiDB Cloud cluster, so everything was run on MariaDB. The SQL used is plain MySQL-compatible (no vendor features). Run `npm run test:integration` against a `_test` database on your TiDB once; it exercises every locking and transaction path.
* Email notifications (deliberately not part of the project).

## Bugs found and fixed in the supplied project
See the change list in the hand-over message; the permission matrix above is the regression guard.
