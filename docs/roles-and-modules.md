# MMGC-360 — Roles and Modules

Resolves two loose ends in the proposal: the "14 roles" were never listed, and the
architecture section says "8 modules" while the platform section says "16 modules".

## 1. The 14 roles

One role for each of MMGC's 11 departments, plus the two leadership roles, plus the
field runner (who works outside the office and uses the Field app).

| #  | Role                 | Department     | App home     | Main work in the system                                               |
|----|----------------------|----------------|--------------|-----------------------------------------------------------------------|
| 1  | Managing Director    | Leadership     | Management   | Final approvals, gold rate approval, policies, dashboard              |
| 2  | Operational Head     | Leadership     | Management   | Approvals, escalations, stuck cases, signs daily close                |
| 3  | Operations / Counter | Operations     | Desk         | Registers customers, raises requests, takes counter payments          |
| 4  | Appraiser            | Appraisal      | Desk         | Tests and weighs gold, adds jewels with photos                        |
| 5  | Locker Custodian     | Locker         | Desk         | Seals packets, receives/hands over gold, locker counts                |
| 6  | Banker / Pledge      | Banker         | Desk         | Pledges and releases gold with banks/NBFCs via IPM members            |
| 7  | Accounts             | Accounts       | Desk         | Prepares and checks payments, reconciliation, daily close             |
| 8  | Compliance           | Compliance     | Desk         | Verifies KYC documents, reviews mismatches, sees unmasked Aadhaar     |
| 9  | Collection           | Collection     | Desk / Field | Works the collection list, calls, promises, margin calls              |
| 10 | Investment           | Investment     | Desk         | Investor records, payout schedules, statements                        |
| 11 | Marketing            | Marketing      | Desk         | Referral partners, repeat-business and win-back campaigns             |
| 12 | HR & Admin           | HR and Admin   | Desk         | Employees, attendance, leave, payroll, expenses                       |
| 13 | IT Admin             | IT             | Desk         | Users, role assignment, system settings (no business approvals)       |
| 14 | Field Runner         | Operations     | Field        | Collects/delivers gold for takeovers and pledges, records hand-overs  |

### Department head is a flag, not a separate role

Any user can be marked **head** of their department. This gives:
- Accounts Head = Accounts role + head flag (co-signs the daily close).
- The escalation chain: **person → department head → OH → MD**.
- Department-level approvals where MMGC's chain needs them.

A user can hold more than one role (small team), but the two-person rules below are
checked per *person*, not per role.

### Two-person rules (enforced by the system)

| Action                        | Person A           | Person B (must be different) |
|-------------------------------|--------------------|------------------------------|
| Release money                 | Accounts (prepare) | Accounts (check)             |
| Raise a request vs approve it | Requester          | Approver                     |
| Gold hand-over                | Giver              | Receiver                     |
| Record investor money         | Investment         | Accounts                     |
| Daily close sign-off          | Accounts Head      | Operational Head             |

## 2. Modules: 16 modules in 8 business areas

The "16 modules" and the "8 modules" describe the same system at two zoom levels.
The 8 are business **areas**; the 16 are the **modules** inside them.

| Area            | Modules                                                                 | Count |
|-----------------|-------------------------------------------------------------------------|-------|
| 1. Customers    | Customers & KYC                                                         | 1     |
| 2. Lending      | Appraisal, Gold Loans, Takeover + Funding, Loan Servicing, Gold Purchase, Non-gold Loans | 6 |
| 3. Gold         | Gold Custody                                                            | 1     |
| 4. Funding      | Bank Pledges & IPM, Treasury, Investors                                 | 3     |
| 5. Collection   | Collection Engine                                                       | 1     |
| 6. Accounts     | Accounts & Ledger, Daily Close                                          | 2     |
| 7. Compliance   | Compliance                                                              | 1     |
| 8. People       | HRMS & Payroll                                                          | 1     |
|                 | **Total**                                                               | **16**|

Shared across all of them (not counted as modules): the workflow & policy engine,
the AI layer, dashboards & reports, and security & audit.
