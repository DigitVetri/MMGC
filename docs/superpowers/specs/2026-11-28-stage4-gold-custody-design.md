# Stage 4 — Gold custody — Design

- **Date:** 28 Nov 2026 · **Status:** draft for DigitalVetri review
- **Parent spec:** `docs/superpowers/specs/2026-11-27-mmgc-360-design.md` (stage 4)
- **Primary source:** proposal PDF §9.2 (every jewel recorded), §9.3 (chain of custody), §9.4 (controls that prevent loss), §9.5 (gold position), §7.2 step 4 (runner collects gold with weight, photo, location).
- **Decisions:** `docs/decisions-2026-11-28-later-stages.md`.
- **Depends on:** Stage 3a (jewels, gold lots, loans), Stage 2 (customers, documents/S3).

## 1. Decisions (28 Nov 2026)

| Topic | Decision |
|---|---|
| Packets | **No sealed packets, seals or QR labels** — MMGC confirmed they can't pack and label. The unit of custody is the **gold lot** (all jewels of one loan, or a stock / pledge lot), found by loan number, lot number or customer. The PDF's "seal number" and "QR label" are replaced by **weight + photos** at every hand-over. |
| Hand-over | **Each person on their own phone**: the giver starts the hand-over; the receiver opens it on their phone (picks the lot by loan no./customer from their pending hand-overs), **re-weighs**, takes photos, confirms. Two sign-ins, two devices. |
| Mismatch | Weight difference > **admin tolerance (mg, starts at 0)** → lot **frozen** instantly, OH + MDs alerted (PDF §9.4). Receiver can also flag a visible mismatch from the photos → freeze. AI photo match is Stage 10. |

## 2. Scope

### 2.1 Gold lots and jewels (PDF §9.2)
Each jewel keeps its id, photos, gross / stone / net mg, purity, test method, HUID (from 3a appraisal). Each lot has a **reference total net weight** and **reference photos** (set at booking; updated only by an approved event such as part release). Lot statuses: UNDER_LOAN, IN_TRANSIT, PLEDGED_OUT (Stage 7), FOR_SALE (3b purchase stock), RELEASED, FROZEN.

### 2.2 Chain of custody (PDF §9.3)
Locations: counter, each locker, each runner (person), each bank/NBFC/pawn broker (Stage 7 institutions), customer. **Custody event (append-only, DB-guarded):** lot, from party → to party, weighed net mg (and gross), difference vs reference, photos (S3), time, GPS location (when permitted; required for runner legs), giver + receiver staff, device info, status PENDING_RECEIPT → RECEIVED / FROZEN. Two-person rule: giver ≠ receiver (DB CHECK). Pending hand-overs show in the receiver's My actions with age.

### 2.3 Field app (runner) — offline (parent spec §6 Phones)
PWA flow for runners: start/receive hand-over, weigh (manual entry from the scale), photos, location; works **offline** and queues events with device timestamps; syncs with conflict detection (a lot already moved elsewhere → conflict to OH, never overwritten).

### 2.4 Controls (PDF §9.4)
- **Instant freeze** on weight mismatch beyond tolerance or a flagged photo mismatch → OH + MD alert; a frozen lot cannot be released, pledged, moved (except to an OH-designated verification) — **hard block, no override**; unfreeze only by OH + MD (two people) with a recorded investigation note.
- **Transit alerts**: lot IN_TRANSIT longer than `sla.hours.goldInTransit` → OH alert, escalating.
- **Surprise locker audits**: weekly random sample (sample size/percentage MD-set) → audit task for a Locker staff + a second person: re-weigh + photos per lot; mismatch → freeze; audit report.
- **Duplicate jewel**: photo hash / jewel description+weight similarity across customers → flag to Compliance (AI image match in Stage 10).
- **Insurance check**: MD enters insurance policies (insurer, cover amount, location scope: locker / in transit, validity); daily compare of insured value vs gold held (value at approved rate) per scope → alert if holdings exceed cover or a policy is expiring.

### 2.5 Gold position (PDF §9.5)
Live totals (net mg, value at today's approved rate, count) by location (each locker, each institution, in transit), by concern, by purity, by status (under loan, pledged out, for sale); drill-down to lots; Excel export; dashboard tile.

### 2.6 Permissions
`custody.handover.give`, `custody.handover.receive`, `custody.view`, `custody.freeze.flag`, `custody.unfreeze` (OH + MD two-person), `custody.audit.run`, `custody.audit.schedule` (MD), `insurance.manage` (MD), `goldPosition.view`.

## 3. Build tracks (after a contracts task)
**A** Lots + custody events + hand-over service (two devices, freeze) · **B** Field PWA offline queue + sync/conflicts · **C** Controls: transit alerts, surprise audits, duplicate flag, insurance check · **D** Gold position + exports + dashboard tile · **E** Integration (E2E incl. a two-browser hand-over, offline simulation, 6 viewports + axe; whole-stage review).

## 4. Gate
Every gram traceable: property test that the sum of lot weights by location equals the total held after any sequence of custody events; any mismatch always freezes (property test over tolerance boundaries); frozen lots can't be moved/released (service + DB); offline sync conflict tests; all green in CI.
