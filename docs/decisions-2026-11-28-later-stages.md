# Decisions for Stages 4–9 (28 Nov 2026, DigitalVetri)

| Stage | Topic | Decision |
|---|---|---|
| 4 Custody | No packets | **MMGC cannot pack gold into sealed packets or put QR labels on them** (confirmed with the client). Gold is tracked as a **gold lot** per loan: at every hand-over it is **weighed and photographed** and compared with the reference weight/photos. No seals, no QR labels, no label printer. |
| 4 Custody | Hand-over confirmation | Each person on their **own phone**: giver starts; receiver picks the loan/lot on their phone (search by loan no. or customer), re-weighs, takes photos, confirms. Any weight difference beyond tolerance freezes the gold lot. |
| 4 Custody | Weight tolerance | **Admin-set tolerance in mg, starting at 0** (any difference freezes until MDs set one). A person can also freeze on a visible photo mismatch; AI photo match comes in Stage 10. |
| 5 Takeovers | KYC before paying the other lender | **Hard block**: no payout to the existing lender until KYC is verified and the takeover approved. |
| 7 Funding | Staff-time cost in profit per loan | **Admin/MD option**: per-hour cost (× real workflow step times) **or** flat staff cost per loan type. |
| 7 Funding | Expected loss | **MD-set loss table** by risk band × repayment record. |
| 8 Accounts | Accounting export format | **Open — ask MMGC's CA** (remind). Build Tally Prime XML + generic Excel export. |
| 9 HRMS | Attendance proof | **Location (geofence / field task) + selfie.** |

## Decisions 30 Nov 2026 (product owner)
- Document verification by the uploader: an MD admin setting (whether the uploader may verify their own document); every self-verify is audited. No silent default — until the MD sets it, the two-person rule applies (uploader cannot verify own upload).
- Gold-loan resubmit after "sent back": staff may keep the same appraisal or choose another completed appraisal of the same customer; submit-time checks re-run on the chosen one.
- Scheme choice reason: required only when a best-fit recommendation exists and staff choose a different scheme.
- Stage 2 may be merged to main once its final review fixes are re-checked and CI is fully green.
