import { ROLES, type Role } from '@mmgc/domain';
import { ForbiddenError, TwoPersonViolation } from './errors';

export { ROLES, type Role };

export const PERMISSIONS = [
  'admin.staff.manage',
  'admin.org.manage',
  'settings.manage',
  'schemes.manage',
  'goldRate.propose',
  'goldRate.approve',
  'audit.view',
  'dashboard.view',
  'search.staff',
  // Stage 2
  'customers.view',
  'customers.create',
  'customers.edit',
  'kyc.reveal',
  'customers.review',
  'documents.upload',
  'documents.verify',
  'documents.auditPack',
  'complaints.manage',
  'referrals.manage',
  'import.run',
  'import.commit',
  'loans.view',
  // Stage 3a
  'appraisal.create',
  'requests.view',
  'requests.raise',
  'requests.check',
  'requests.approve.oh',
  'requests.approve.md',
  'requests.close',
  'payout.prepare',
  'payout.check',
  'loans.book',
  'ledger.view',
  // D-2 (integration): dedicated ledger permissions.
  'ledger.reverse.request',
  'ledger.reverse.approve',
  'ledger.accounts.manage',
  'ledger.openingBalances.post',
  'workflow.manage',
  'templates.manage',
  // Stage 4 (gold custody) — plan §3.5; role lists are the Q16 proposal.
  'custody.view',
  'custody.handover.give',
  'custody.handover.receive',
  'custody.freeze.flag',
  'custody.verify',
  'custody.unfreeze.propose',
  'custody.unfreeze.confirm',
  'custody.locations.manage',
  'custody.audit.run',
  'custody.audit.countersign',
  'custody.audit.schedule',
  'custody.audit.view',
  'custody.conflicts.resolve',
  'custody.opening.register',
  'custody.opening.confirm',
  'insurance.manage',
  'insurance.view',
  'goldPosition.view',
  // Stage 3b (plan §2 "Permissions"; spec §2.9).
  'payments.post',
  'payments.reverse.request',
  'payments.backdate.request',
  'adjustment.request',
  'credit.refund.request',
  'topup.request',
  'partRelease.request',
  'closing.request',
  'renewal.request',
  'purchase.request',
  'purchase.approve',
  'stock.view',
  'emiLoan.request',
  'vehicle.manage',
  'policies.manage',
  'policies.pause',
  'policies.report.view',
  'importedLoans.assignScheme',
  'openingCorrection.request',
  // Stage 5 (spec §6; role lists are proposals the controller confirms)
  'takeover.view',
  'takeover.raise',
  'takeover.receipt.confirm',
  'takeover.cancel',
  'lenders.add',
  'lenders.manage',
  'lenders.approve',
  'lenderAccounts.record',
  'lenderAccounts.verify',
  'bankAccounts.setUnavailable',
  'takeover.pay.prepare',
  'takeover.pay.check',
  'takeover.collect',
  'takeover.convert',
  'takeover.conversion.confirm',
  'takeover.backOut',
  'takeover.loss.request',
  'takeoverFunding.manage',
  'takeoverFunding.repayment.record',
  'moneyAtRisk.view',
  'takeover.intelligence.view',
  'takeover.opening.record',
  'takeover.opening.confirm',
  // Stage 6 · live gold value
  'risk.view',
  'risk.stressTest',
  'risk.revalue',
  // Stage 6 · B: the morning list
  'collection.view.own',
  'collection.view.all',
  'collection.assign',
  // Stage 6 · C: log a call / visit (a note only for customers not on one's own list, DV 6.091).
  'collection.log',
  // Stage 6 · D: reminders queue, stop list, message templates (an MD approves), holidays.
  'reminders.view',
  'reminders.send',
  'reminders.stop',
  'templates.edit',
  'templates.approve',
  'holidays.manage',
  // Stage 6 · F: overdue ageing and collector performance (a collector sees their own), monthly targets.
  'collection.reports',
  'collection.targets',
  // Stage 6 · F: ask for a waiver (collector, counter; the collection head is a COLLECTION staff member); the monthly report.
  'waivers.request',
  'waivers.report',
  // Stage 6 · E1: margin calls — see, approve the notice (DV 6.136), extend (marginCall.terms decides OH or MD), send.
  'marginCall.view',
  'marginCall.approve',
  'marginCall.extend',
  'marginCall.send',
  // Stage 6 · E2: recovery cases — see, open (recovery.opening decides OH or MD), record steps and valuations.
  'recovery.view',
  'recovery.open',
  'recovery.manage',
  'recovery.approveSale',
  'recovery.sell',
  'ipm.view',
  'ipm.manage',
  'ipm.stop',
  'ipm.kyc.verify',
  'ipm.account.verify',
  'institutions.view',
  'institutions.manage',
  'institutions.approve',
  'institutions.stop',
  'pledges.view',
  'pledges.manage',
  'pledges.receipt.confirm',
  'pledges.money',
  'pledges.gap.accept',
  'pledges.notice.decide',
  'pledges.opening.differences',
  'pledges.opening.signoff',
  'pledges.optimiser',
  'investors.view',
  'investors.manage',
  'investors.kyc.verify',
  'investors.tds',
  'investors.account.verify',
  'investors.hold',
  'investments.record',
  'investments.confirm',
  'investments.payout.prepare',
  'investments.payout.pay',
  'funding.treasury.view',
  'profit.view',
  'bank.view',
  'bank.reconcile',
  'close.view',
  'close.count',
  'close.sign',
  'close.reopen',
  'expenses.view',
  'expenses.submit',
  'expenses.approve',
  'expenses.pay',
  'expenses.heads',
  'vendors.manage',
  'journals.view',
  'journals.prepare',
  'journals.check',
  'tds.view',
  'compliance.flags.view',
  'compliance.flags.decide',
  'kyc.rekyc.view',
  'kyc.risk',
  'deceased.report',
  'deceased.confirm',
  'auditPack.download',
  'accounts.reports',
  'accounts.mapping',
  'accounts.export',
  'hr.employees.view',
  'hr.employees.manage',
  'hr.secrets.reveal',
  'hr.secrets.verify',
  'hr.employees.linkLogin',
  'attendance.self',
  'attendance.team.view',
  'attendance.lock',
  'attendance.branchLocation',
  'leave.manage',
  'payroll.view',
  'payroll.prepare',
  'payroll.review',
  'payroll.approve',
  'payroll.pay',
  'incentives.view',
  'incentives.prepare',
  'incentives.review',
  'incentives.approve',
  'performance.view',
  'advances.decide',
  'advances.pay',
  'claims.decide',
  'exits.manage',
  'exits.clear',
  'exits.settle',
  'exits.approve',
  'exits.pay',
  'ai.usage.view',
  'ai.resume',
  'signals.view',
  'signals.scan',
  'photos.review',
  'ai.notes',
  'brief.view',
  'brief.build',
  'ask.use',
  'paymentLinks.create',
  'onlinePayments.view',
  'onlinePayments.post',
  'onlinePayments.refund',
  'onlinePayments.refundDecide',
  'whatsapp.view',
  'whatsapp.consent',
  'whatsapp.templates',
  'whatsapp.inbox',
  'whatsapp.reply',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const CUSTOMER_READERS: readonly Role[] = ['MD', 'OH', 'OPERATIONS', 'APPRAISER', 'LOCKER', 'ACCOUNTS', 'COMPLIANCE', 'COLLECTION'];

const MATRIX: Record<Permission, readonly Role[]> = {
  'admin.staff.manage': ['MD', 'IT_ADMIN', 'HR_ADMIN'],
  'admin.org.manage': ['MD', 'IT_ADMIN'],
  'settings.manage': ['MD'],
  'schemes.manage': ['MD'],
  'goldRate.propose': ['MD', 'OH', 'ACCOUNTS'],
  'goldRate.approve': ['MD'],
  'audit.view': ['MD', 'OH', 'COMPLIANCE', 'IT_ADMIN'],
  'dashboard.view': ['MD', 'OH'],
  'search.staff': ['MD', 'OH', 'IT_ADMIN', 'HR_ADMIN'],
  /** See customers (list, 360, timeline, notes). Read services filter to the actor's branch unless all-branch. */
  'customers.view': CUSTOMER_READERS,
  'customers.create': ['MD', 'OH', 'OPERATIONS'],
  /** Edit details, phones, nominee, checklist links; add notes needs only customers.view. */
  'customers.edit': ['MD', 'OH', 'OPERATIONS', 'COMPLIANCE'],
  /** Show a full Aadhaar / PAN / account number from the vault (reason required, audited). */
  'kyc.reveal': ['COMPLIANCE'],
  /** Compliance review of a customer record: clear IMPORTED_UNCHECKED after checking an imported customer (reason required). */
  'customers.review': ['COMPLIANCE'],
  /** Upload documents and mark the checklist. */
  'documents.upload': ['MD', 'OH', 'OPERATIONS', 'APPRAISER', 'COMPLIANCE'],
  'documents.verify': ['COMPLIANCE'],
  'documents.auditPack': ['MD', 'COMPLIANCE'],
  'complaints.manage': ['MD', 'OH', 'OPERATIONS', 'COMPLIANCE'],
  'referrals.manage': ['MD', 'OH', 'MARKETING'],
  /** Upload, map, check and see the report of an import. */
  'import.run': ['MD', 'IT_ADMIN'],
  /** Accept the report and commit the import. */
  'import.commit': ['MD'],
  'loans.view': CUSTOMER_READERS,
  // Stage 3a (spec §2.8). Two-person rules are enforced on top: the raiser never decides a step (DB CHECK on approvals),
  // the payout checker differs from the preparer (DB CHECK on payouts).
  /** Add jewels, weigh, test and value gold. */
  'appraisal.create': ['OH', 'APPRAISER'],
  /** See requests and their history (Approvals page). Branch-scoped for branch roles. */
  'requests.view': ['MD', 'OH', 'OPERATIONS', 'APPRAISER', 'ACCOUNTS', 'COMPLIANCE'],
  /** Start a request ("What does the customer want?") and resubmit it after a return. */
  'requests.raise': ['OH', 'OPERATIONS'],
  /** The appraiser check step of a chain. */
  'requests.check': ['OH', 'APPRAISER'],
  /** OH approval step (up to approval.limits.ohMaxPaise); an MD may also take it. Also reassigns requests. */
  'requests.approve.oh': ['MD', 'OH'],
  'requests.approve.md': ['MD'],
  /**
   * Product owner, 30 Nov (Q1): close a request that has an approved step but is not paid out (the customer walked
   * away, the gold rate expired, a BLOCK flag appeared, the concern was switched off) — never one's own request.
   */
  'requests.close': ['MD', 'OH'],
  'payout.prepare': ['ACCOUNTS'],
  /** Second person on a payout; checking books the loan. */
  'payout.check': ['OH', 'ACCOUNTS'],
  /** Booking happens inside checkPayout, so it needs the same people as payout.check. */
  'loans.book': ['OH', 'ACCOUNTS'],
  'ledger.view': ['MD', 'OH', 'ACCOUNTS', 'COMPLIANCE'],
  /** D-2: ask for a posting to be reversed (with a reason). */
  'ledger.reverse.request': ['ACCOUNTS'],
  /** D-2: approve or reject a reversal request — never one's own (TwoPersonViolation). */
  'ledger.reverse.approve': ['MD'],
  /** D-2: add bank accounts to the chart. */
  'ledger.accounts.manage': ['MD'],
  /** D-2: post imported loans' opening balances to the ledger. */
  'ledger.openingBalances.post': ['MD'],
  /** Edit approval chains (new version, audited). */
  'workflow.manage': ['MD'],
  /** Edit agreement / slip / receipt templates (new version, audited). */
  'templates.manage': ['MD'],
  // Stage 4 (plan §3.5, Q16 proposal). Two-person rules sit on top in the service and the DB: giver ≠ receiver on
  // another device, unfreeze proposer (OH) ≠ confirmer (MD), auditor ≠ countersigner, opening registrar ≠ confirmer.
  /** See lots, hand-overs and the lot page (branch-scoped; a field runner sees only lots they hold or are due to receive — service). */
  'custody.view': ['MD', 'OH', 'LOCKER', 'APPRAISER', 'OPERATIONS', 'BANKER', 'FIELD_RUNNER', 'COMPLIANCE', 'ACCOUNTS'],
  /** Start a hand-over of gold one holds (or from one's counter / locker). */
  'custody.handover.give': ['OH', 'LOCKER', 'APPRAISER', 'FIELD_RUNNER', 'BANKER'],
  /** Receive (re-weigh, photograph, confirm) — Operations as the witness of a 3b hand-back. */
  'custody.handover.receive': ['OH', 'LOCKER', 'APPRAISER', 'FIELD_RUNNER', 'BANKER', 'OPERATIONS'],
  /** Freeze a lot on a visible mismatch (STAFF_FLAG, with a note). */
  'custody.freeze.flag': ['MD', 'OH', 'LOCKER', 'APPRAISER', 'FIELD_RUNNER', 'BANKER', 'COMPLIANCE'],
  /** Designate / take a VERIFICATION hand-over of a frozen lot and weigh it for verification. */
  'custody.verify': ['OH'],
  /** Spec §2.6's custody.unfreeze, split so two people are needed by construction (Q7: the OH proposes, an MD confirms). */
  'custody.unfreeze.propose': ['OH'],
  'custody.unfreeze.confirm': ['MD'],
  /** Lockers of a branch (create, rename, switch off when empty). */
  'custody.locations.manage': ['MD', 'OH'],
  /** Start and weigh a surprise audit. */
  'custody.audit.run': ['LOCKER'],
  /** The audit's second person (further limited by custody.audit.secondPersonRoles). */
  'custody.audit.countersign': ['OH', 'COMPLIANCE'],
  /** Audit settings and cancelling an audit (with a reason). */
  'custody.audit.schedule': ['MD'],
  'custody.audit.view': ['MD', 'OH', 'COMPLIANCE'],
  /** Resolve an offline sync conflict (note; the stale action is never re-applied). */
  'custody.conflicts.resolve': ['OH'],
  /** Q14 (product owner, 1 Dec: yes): register an imported loan's gold / confirm it as the second person. */
  'custody.opening.register': ['LOCKER', 'OH'],
  'custody.opening.confirm': ['OH', 'COMPLIANCE'],
  'insurance.manage': ['MD'],
  'insurance.view': ['MD', 'OH', 'ACCOUNTS'],
  'goldPosition.view': ['MD', 'OH', 'ACCOUNTS', 'BANKER', 'COMPLIANCE'],
  // ---- Stage 3b (plan §2; role lists are the plan's proposals, controller-confirmed with the contract). Approval steps of
  // the 3b chains use the 3a step permissions (requests.check / approve.oh / approve.md / payout.*). ----
  /** Take a counter payment on any loan (cash / UPI with UTR / bank with reference). */
  'payments.post': ['OPERATIONS', 'OH', 'ACCOUNTS'],
  /** Ask for a payment to be reversed (PAYMENT_REVERSAL; an MD approves — never one's own). */
  'payments.reverse.request': ['ACCOUNTS', 'OH'],
  /** Ask to date a payment before today (PAYMENT_BACKDATE; the OH approves). */
  'payments.backdate.request': ['OPERATIONS', 'OH', 'ACCOUNTS'],
  /** Ask to apply a customer's credit to a loan (CREDIT_ADJUSTMENT). */
  'adjustment.request': ['OPERATIONS', 'OH', 'ACCOUNTS'],
  /** Ask to refund a customer's credit (CREDIT_REFUND → two-person payout). */
  'credit.refund.request': ['ACCOUNTS', 'OH'],
  'topup.request': ['OPERATIONS', 'OH'],
  'partRelease.request': ['OPERATIONS', 'OH'],
  /** Close a loan at the counter (no chain — open question C-1). */
  'closing.request': ['OPERATIONS', 'OH'],
  'renewal.request': ['OPERATIONS', 'OH'],
  /** Start a gold purchase, upload / confirm the consent (two different people) and submit it. */
  'purchase.request': ['OPERATIONS', 'OH'],
  /** Spec §2.9: the MDs approve purchases (the seeded chain's MD step requires requests.approve.md; D-3 open). */
  'purchase.approve': ['MD'],
  /** The stock list (gold bought, for sale). */
  'stock.view': ['MD', 'OH', 'ACCOUNTS'],
  /** Raise a non-gold EMI loan (unsecured / bike / car). */
  'emiLoan.request': ['OPERATIONS', 'OH'],
  /** Record and change a vehicle (status changes are audited). */
  'vehicle.manage': ['OPERATIONS', 'OH'],
  /** Create or change an auto-approval policy (new version, reason, audited). */
  'policies.manage': ['MD'],
  /** Pause a policy at once (any MD). */
  'policies.pause': ['MD'],
  /** The daily auto-approval report. */
  'policies.report.view': ['MD', 'OH'],
  /** Assign a scheme to an imported loan (3a money M-1; one MD assigns it and it applies at once — PO 3 Dec). */
  'importedLoans.assignScheme': ['MD'],
  /**
   * Ask to correct an imported loan's opening balance (OPENING_CORRECTION; an MD other than the raiser approves). Product
   * owner 2 Dec 2026, placeholder until MMGC answers (client sheet Stage 3 Q46).
   */
  'openingCorrection.request': ['ACCOUNTS', 'MD'],
  // Stage 5 (spec §6). takeover.view is branch-scoped; raisers see their own cases (service). takeover.cancel: the raiser
  // (own case, before payment) or the OH — the service checks it is the raiser's own case for Operations / runners.
  // Two-person rules (service + DB): lender adder ≠ approver; account recorder ≠ verifier; payout preparer ≠ checker;
  // conversion preparer ≠ confirmer; opening recorder ≠ confirmer.
  'takeover.view': ['MD', 'OH', 'ACCOUNTS', 'OPERATIONS', 'APPRAISER', 'COMPLIANCE', 'FIELD_RUNNER'],
  'takeover.raise': ['OPERATIONS', 'OH', 'FIELD_RUNNER'],
  'takeover.receipt.confirm': ['OPERATIONS', 'OH'],
  'takeover.cancel': ['OH', 'OPERATIONS', 'FIELD_RUNNER'],
  'lenders.add': ['OPERATIONS', 'OH', 'FIELD_RUNNER'],
  'lenders.manage': ['OH', 'MD'],
  'lenders.approve': ['OH', 'MD'],
  'lenderAccounts.record': ['ACCOUNTS'],
  'lenderAccounts.verify': ['ACCOUNTS'],
  'bankAccounts.setUnavailable': ['ACCOUNTS'],
  'takeover.pay.prepare': ['ACCOUNTS'],
  'takeover.pay.check': ['ACCOUNTS'],
  'takeover.collect': ['FIELD_RUNNER'],
  'takeover.convert': ['OPERATIONS', 'OH'],
  'takeover.conversion.confirm': ['ACCOUNTS'],
  'takeover.backOut': ['OH'],
  'takeover.loss.request': ['OH'],
  'takeoverFunding.manage': ['OPERATIONS', 'OH'],
  'takeoverFunding.repayment.record': ['ACCOUNTS'],
  'moneyAtRisk.view': ['MD', 'OH', 'ACCOUNTS'],
  'takeover.intelligence.view': ['MD', 'OH'],
  'takeover.opening.record': ['ACCOUNTS'],
  'takeover.opening.confirm': ['OH'],
  // Stage 6 (spec §6): bands and revaluations; the gold-fall test (DV 6.026); revalue now after a weight correction.
  'risk.view': ['MD', 'OH', 'COLLECTION', 'ACCOUNTS', 'COMPLIANCE'],
  'risk.stressTest': ['MD', 'OH'],
  'risk.revalue': ['MD', 'OH'],
  // Spec §6: a collector sees their own list; MD/OH everything (the collection head too, by the department-head flag in the
  // service); OH (and the collection head, in the service) move customers between collectors (DV 6.088).
  'collection.view.own': ['COLLECTION'],
  'collection.view.all': ['MD', 'OH'],
  'collection.assign': ['OH'],
  'collection.log': ['COLLECTION', 'OPERATIONS', 'OH'],
  'reminders.view': ['MD', 'OH', 'COLLECTION'],
  'reminders.send': ['COLLECTION'],
  'reminders.stop': ['MD', 'OH'],
  'templates.edit': ['MD', 'IT_ADMIN'],
  'templates.approve': ['MD'],
  'holidays.manage': ['MD'],
  'collection.reports': ['MD', 'OH', 'COLLECTION'],
  'collection.targets': ['MD', 'OH'],
  'waivers.request': ['COLLECTION', 'OPERATIONS'],
  'waivers.report': ['MD', 'OH'],
  'marginCall.view': ['MD', 'OH', 'COLLECTION'],
  'marginCall.approve': ['MD', 'OH'],
  'marginCall.extend': ['MD', 'OH'],
  'marginCall.send': ['OH', 'COLLECTION'],
  'recovery.view': ['MD', 'OH', 'COLLECTION'],
  'recovery.open': ['MD', 'OH'],
  'recovery.manage': ['MD', 'OH'],
  'recovery.approveSale': ['MD'],
  'recovery.sell': ['MD', 'OH'],
  // Stage 7 · A (spec §6): IPM members and institutions. The Banker proposes; Compliance verifies member KYC; Accounts
  // (or an MD) verifies a member's bank account; an MD approves institutions and rate cards; the OH or an MD stops.
  'ipm.view': ['MD', 'OH', 'BANKER', 'ACCOUNTS', 'COMPLIANCE'],
  // Stage 7 · B: the Banker proposes and records; Accounts confirms receipts and money (≠ the recorder); an MD accepts a gap.
  'pledges.view': ['MD', 'OH', 'BANKER', 'ACCOUNTS'],
  'pledges.manage': ['BANKER'],
  'pledges.receipt.confirm': ['ACCOUNTS'],
  'pledges.money': ['ACCOUNTS', 'MD'],
  'pledges.gap.accept': ['MD'],
  'pledges.notice.decide': ['MD'],
  'pledges.opening.differences': ['OH'],
  'pledges.opening.signoff': ['MD'],
  /** Stage 7 · C (DV 7.163): ask the optimiser for a plan; dismiss a recommendation with a reason. */
  'pledges.optimiser': ['BANKER', 'OH', 'MD'],
  /** Stage 7 · D: investors (PDF §7.7) — Investment enters and records, Accounts confirms money / bank accounts / TDS,
   *  Compliance verifies KYC (DV 7.169); any of them or an MD may place a hold (DV 7.216), cleared by someone else. */
  'investors.view': ['MD', 'INVESTMENT', 'ACCOUNTS', 'COMPLIANCE'],
  'investors.manage': ['INVESTMENT'],
  'investors.kyc.verify': ['COMPLIANCE'],
  'investors.tds': ['ACCOUNTS'],
  'investors.account.verify': ['ACCOUNTS'],
  'investors.hold': ['MD', 'INVESTMENT', 'ACCOUNTS', 'COMPLIANCE'],
  'investments.record': ['INVESTMENT'],
  'investments.confirm': ['ACCOUNTS'],
  /** Stage 7 · D2: Accounts prepares investor payout runs and pays them (one records each transfer, another confirms). */
  'investments.payout.prepare': ['ACCOUNTS'],
  'investments.payout.pay': ['ACCOUNTS'],
  /** Stage 7 · E: the treasury view (where the money is, what it costs, available today). */
  'funding.treasury.view': ['MD', 'OH', 'BANKER', 'ACCOUNTS'],
  /** Stage 7 · F: profit per loan and its roll-ups (MDs and OH only — PDF §11.5). */
  'profit.view': ['MD', 'OH'],
  /** Stage 8 · B: bank statements and reconciliation (Accounts imports and matches; MD / OH see). */
  'bank.view': ['MD', 'OH', 'ACCOUNTS'],
  'bank.reconcile': ['ACCOUNTS'],
  // Stage 8 · C: the daily close. Counted by Accounts or Operations; signed by the Accounts Head then the OH; an MD reopens.
  'close.view': ['MD', 'OH', 'ACCOUNTS', 'OPERATIONS'],
  'close.count': ['ACCOUNTS', 'OPERATIONS'],
  'close.sign': ['ACCOUNTS', 'OH'],
  'close.reopen': ['MD'],
  // Stage 8 · D: expenses (submitted at the branch, approved by band, paid by Accounts), vendors, transfers / adjustments / journals.
  'expenses.view': ['MD', 'OH', 'ACCOUNTS', 'OPERATIONS'],
  'expenses.submit': ['ACCOUNTS', 'OPERATIONS', 'OH'],
  'expenses.approve': ['ACCOUNTS', 'OH', 'MD'],
  'expenses.pay': ['ACCOUNTS'],
  'expenses.heads': ['MD'],
  'vendors.manage': ['ACCOUNTS'],
  'journals.view': ['MD', 'OH', 'ACCOUNTS'],
  'journals.prepare': ['ACCOUNTS'],
  'journals.check': ['ACCOUNTS', 'OH'],
  // Stage 8 · E: the TDS register; unusual-pattern flags are seen by Compliance and the MDs only (DV 8.350).
  'tds.view': ['MD', 'OH', 'ACCOUNTS'],
  'compliance.flags.view': ['MD', 'COMPLIANCE'],
  'compliance.flags.decide': ['COMPLIANCE'],
  // Stage 8 · F: re-KYC (Compliance sets risk and records a re-KYC), deceased borrowers (any front staff reports, the OH confirms),
  // the audit pack (MD, the Accounts Head — checked in the service — and Compliance; every download recorded).
  'kyc.rekyc.view': ['MD', 'OH', 'COMPLIANCE'],
  'kyc.risk': ['COMPLIANCE'],
  'deceased.report': ['OPERATIONS', 'OH', 'ACCOUNTS', 'COLLECTION', 'COMPLIANCE'],
  'deceased.confirm': ['OH'],
  'auditPack.download': ['MD', 'ACCOUNTS', 'COMPLIANCE'],
  // Stage 8 · G: registers and statements; the Tally mapping (Accounts with the CA); the Tally export.
  'accounts.reports': ['MD', 'OH', 'ACCOUNTS'],
  'accounts.mapping': ['ACCOUNTS'],
  'accounts.export': ['MD', 'ACCOUNTS'],
  // Stage 9 · A: employee records (HR keeps them; MD, OH see), the vault (HR reveals; a second person verifies a bank
  // account), and the login link (the MD creates each login — PO 2 Dec).
  'hr.employees.view': ['MD', 'OH', 'HR_ADMIN'],
  'hr.employees.manage': ['HR_ADMIN'],
  'hr.secrets.reveal': ['HR_ADMIN'],
  'hr.secrets.verify': ['MD', 'HR_ADMIN'],
  'hr.employees.linkLogin': ['MD'],
  // Stage 9 · B: everyone punches their own attendance; MD / OH / HR see the team; HR locks a month; MD / HR set branch locations.
  'attendance.self': ['MD', 'OH', 'OPERATIONS', 'APPRAISER', 'LOCKER', 'BANKER', 'ACCOUNTS', 'COMPLIANCE', 'COLLECTION', 'INVESTMENT', 'MARKETING', 'HR_ADMIN', 'IT_ADMIN', 'FIELD_RUNNER'],
  'attendance.team.view': ['MD', 'OH', 'HR_ADMIN'],
  'attendance.lock': ['HR_ADMIN'],
  'attendance.branchLocation': ['MD', 'HR_ADMIN'],
  // Stage 9 · C: HR credits the year and enters opening balances (requests use attendance.self; heads / OH / MD decide).
  'leave.manage': ['HR_ADMIN'],
  // Stage 9 · D: HR prepares (and proposes salaries) → OH reviews → MD approves (and approves salaries) → Accounts pays (two people).
  'payroll.view': ['MD', 'OH', 'HR_ADMIN', 'ACCOUNTS'],
  'payroll.prepare': ['HR_ADMIN'],
  'payroll.review': ['OH'],
  'payroll.approve': ['MD'],
  'payroll.pay': ['ACCOUNTS'],
  // Stage 9 · E: HR prepares the incentive list → OH reviews → MD approves; heads see everyone's performance.
  'incentives.view': ['MD', 'OH', 'HR_ADMIN'],
  'incentives.prepare': ['HR_ADMIN'],
  'incentives.review': ['OH'],
  'incentives.approve': ['MD'],
  'performance.view': ['MD', 'OH', 'HR_ADMIN'],
  // Stage 9 · F: an MD approves advances, Accounts pays (two people); heads approve claims; HR, OH or an MD marks an exit, each
  // desk clears it, HR prepares the settlement, an MD approves, Accounts pays (two people).
  'advances.decide': ['MD'],
  'advances.pay': ['ACCOUNTS'],
  'claims.decide': ['MD', 'OH'],
  'exits.manage': ['MD', 'OH', 'HR_ADMIN'],
  'exits.clear': ['OH', 'LOCKER', 'ACCOUNTS', 'IT_ADMIN', 'HR_ADMIN'],
  'exits.settle': ['HR_ADMIN'],
  'exits.approve': ['MD'],
  'exits.pay': ['ACCOUNTS'],
  // Stage 10 · A: AI reader accuracy and spend; an MD resumes a paused document type.
  'ai.usage.view': ['MD', 'OH', 'IT_ADMIN'],
  'ai.resume': ['MD'],
  // Stage 10 · B: risk signals, routed (collection: call early; Compliance: shared details, top-ups; OH: odd hours; MD: all).
  'signals.view': ['MD', 'OH', 'COMPLIANCE', 'COLLECTION'],
  'signals.scan': ['MD'],
  // Stage 10 · D: a held return photo check.
  'photos.review': ['MD', 'OH'],
  // Stage 10 · F: the morning brief (MDs; the OH when the MD says so) and Ask MMGC-360 (MDs and the OH first — DV 10.154).
  'brief.view': ['MD', 'OH'],
  'brief.build': ['MD'],
  'ask.use': ['MD', 'OH'],
  // Stage 11 · A: payment links (counter, collection, Accounts) and the gateway payments Accounts posts.
  'paymentLinks.create': ['OPERATIONS', 'OH', 'ACCOUNTS', 'COLLECTION'],
  'onlinePayments.view': ['MD', 'OH', 'ACCOUNTS'],
  'onlinePayments.post': ['ACCOUNTS'],
  // Stage 11 · B: refunds — prepared by Accounts, decided by someone else (the OH or an MD above the amount).
  'onlinePayments.refund': ['ACCOUNTS'],
  'onlinePayments.refundDecide': ['ACCOUNTS', 'OH', 'MD'],
  // Stage 11 · C: the WhatsApp outbox, recording consent, and naming the Meta templates (IT).
  'whatsapp.view': ['MD', 'OH', 'COLLECTION', 'IT_ADMIN'],
  'whatsapp.consent': ['OPERATIONS', 'OH', 'COLLECTION', 'ACCOUNTS'],
  'whatsapp.templates': ['IT_ADMIN', 'MD'],
  // Stage 11 · D: the inbox (each role sees its team's messages; MDs all) and free replies (Operations / Collection — DV 11.195).
  'whatsapp.inbox': ['MD', 'OH', 'OPERATIONS', 'ACCOUNTS', 'COLLECTION', 'COMPLIANCE'],
  'whatsapp.reply': ['OPERATIONS', 'COLLECTION'],
  // Stage 10 · E: turn your own spoken update into a written note (a suggestion you edit).
  'ai.notes': ['MD', 'OH', 'OPERATIONS', 'APPRAISER', 'LOCKER', 'BANKER', 'ACCOUNTS', 'COMPLIANCE', 'COLLECTION', 'INVESTMENT', 'MARKETING', 'HR_ADMIN', 'IT_ADMIN', 'FIELD_RUNNER'],
  'ipm.manage': ['BANKER'],
  'ipm.stop': ['MD', 'OH'],
  'ipm.kyc.verify': ['COMPLIANCE'],
  'ipm.account.verify': ['MD', 'ACCOUNTS'],
  'institutions.view': ['MD', 'OH', 'BANKER', 'ACCOUNTS'],
  'institutions.manage': ['BANKER'],
  'institutions.approve': ['MD'],
  'institutions.stop': ['MD', 'OH'],
};

export interface Actor {
  staffId: string;
  roles: readonly Role[];
  branchId: string;
  /** Client IP of the request (null when unknown, e.g. no trusted proxy). Recorded on every audit row the actor writes. */
  ip: string | null;
  /** Hashed id of the session the actor is using, when there is one. */
  sessionId?: string;
  /**
   * Stage 4: the server-made device id of that session (cookie mmgc_device copied to sessions.device_id at sign-in) —
   * the only source of "another device" for custody two-person rules; never taken from a request body. Null / absent
   * for system actors and sessions from before Stage 4 (custody steps then ask the person to sign in again).
   */
  deviceId?: string | null;
}

/** Roles that work across every branch (D1). Everyone else is limited to their own branch. */
export const ALL_BRANCH_ROLES: ReadonlySet<Role> = new Set<Role>(['MD', 'OH', 'COMPLIANCE', 'ACCOUNTS', 'IT_ADMIN']);

export const rolesWith = (p: Permission): readonly Role[] => MATRIX[p];

export interface CanOptions {
  /** The branch of the record being touched. Null/undefined = no branch check. Only checked when an Actor is passed. */
  branchId?: string | null;
}

/**
 * Whether the actor (or a bare role list) has permission `p`. With an Actor and `branchId`, the permission must come
 * from a role that is all-branch, or the record must be in the actor's own branch.
 */
export function can(subject: Actor | readonly Role[], p: Permission, opts: CanOptions = {}): boolean {
  const allowed = MATRIX[p];
  const isRoles = Array.isArray(subject);
  const roles: readonly Role[] = isRoles ? (subject as readonly Role[]) : (subject as Actor).roles;
  const granting = roles.filter((r) => allowed.includes(r));
  if (granting.length === 0) return false;
  if (isRoles || opts.branchId == null) return true;
  return granting.some((r) => ALL_BRANCH_ROLES.has(r)) || (subject as Actor).branchId === opts.branchId;
}

export function assertCan(actor: Actor, p: Permission, opts: CanOptions = {}): void {
  if (!can(actor, p, opts)) throw new ForbiddenError();
}

/**
 * Branch filter for read services: null = every branch, otherwise the actor's branch id.
 * Only roles that grant `p` count (an IT Admin who is also Operations sees customers of one branch), so `p` is required.
 */
export function branchScope(actor: Actor, p: Permission): string | null {
  const allowed = MATRIX[p];
  if (!allowed) throw new Error('branchScope needs the permission being used');
  return actor.roles.some((r) => allowed.includes(r) && ALL_BRANCH_ROLES.has(r)) ? null : actor.branchId;
}

/** APPRAISER added 28 Nov 2026 (product decision): the Appraiser decides the approval chain's check step. */
export const MFA_REQUIRED_ROLES: ReadonlySet<Role> = new Set<Role>(['MD', 'OH', 'APPRAISER', 'ACCOUNTS', 'COMPLIANCE', 'IT_ADMIN', 'HR_ADMIN']);
export const requiresMfa = (roles: readonly Role[]) => roles.some((r) => MFA_REQUIRED_ROLES.has(r));

/**
 * Roles that only an MD may grant, change or reset: every role that needs 2-step verification (MD, OH, Appraiser,
 * Accounts, Compliance, IT Admin, HR Admin), so IT/HR cannot reset the 2-step of, or hand out, a role that guards money or compliance.
 */
export const PRIVILEGED_ROLES: ReadonlySet<Role> = new Set<Role>(MFA_REQUIRED_ROLES);

/** Plain-English refusal when a non-MD tries to grant or touch a privileged role. */
export const PRIVILEGED_ROLES_MESSAGE = 'Only an MD can give or change the MD, OH, Appraiser, Accounts, Compliance, IT Admin or HR Admin roles.';

export function canAssignRoles(actorRoles: readonly Role[], roles: readonly Role[]): boolean {
  if (actorRoles.includes('MD')) return true;
  return roles.every((r) => !PRIVILEGED_ROLES.has(r));
}

/** Two-person rule. `first` is null/undefined only when the system did the first step; any string (even '') is a person. */
export function assertDifferentPeople(first: string | null | undefined, second: string, what: string): void {
  if (first == null) return;
  if (first === second) throw new TwoPersonViolation(what);
}
