import { z } from 'zod';
import { parseInput } from '../errors';
import {
  BEST_FIT_RULES, CUSTOMER_LANGUAGES, DEPARTMENTS, DOCUMENT_TYPES, LOAN_TYPES, ROLES, auditSettingSchema, counterToLockerSettingSchema,
  handoverAlertSettingSchema, insuranceCheckSettingSchema, ltvBandsSchemaV2, ltvBasisSchema, ltvScopeSchema, riskOperationsSchema, RISK_OPERATIONS_DV, collectionListSchema, COLLECTION_LIST_DV, collectionOutcomesSchema, COLLECTION_OUTCOMES_DV, collectionPromisesSchema, COLLECTION_PROMISES_DV, remindersScheduleSchema, REMINDERS_SCHEDULE_DV, waiverLimitsSchema, waiverApprovalsSchema, waiverValiditySchema, WAIVER_VALIDITY_DV,
  recoveryProcessSchema, recoveryOpeningSchema, recoverySaleApprovalSchema, recoverySaleRulesSchema, recoveryProceedsOrderSchema, recoveryAfterSaleSchema, recoveryNoticeDeliverySchema, recoveryValuationSchema, pledgingEnabledSchema, ipmApprovalsSchema,
  pledgingConsentRuleSchema, pledgingCapVsDuesSchema, pledgingApprovalLimitsSchema, pledgingCarriersSchema, pledgingMoneyRouteSchema, pledgingAccountingSchema, pledgingClosingReturnSchema, pledgingRemindersSchema, pledgingOperationsSchema, PLEDGING_OPERATIONS_DEFAULT, optimiserRulesSchema, OPTIMISER_RULES_DEFAULT,
  investorsEligibilitySchema, investmentTermsSchema, investmentRatesSchema, investmentApprovalSchema, investmentPayoutApprovalSchema, fundingCashAllowedSchema, investmentSignerSchema, investmentWithdrawalSchema, investmentMaturitySchema, investmentOnDeathSchema, openingInterestFromSchema, investmentLoanAgainstSchema, investmentNoticesSchema, INVESTMENT_NOTICES_DEFAULT, tdsInvestorSchema, fundingReservesSchema, fundingCheckScopeSchema, fundingOwnCapitalSchema, profitStaffCostSchema, profitExpectedLossSchema, paymentsCheckerThresholdsSchema, cashDifferencesSchema, expensesApprovalsSchema, adjustmentApprovalsSchema, tdsPaymentsSchema, complianceFlagRulesSchema, kycRefreshSchema, tallyExportSchema, staffAsBorrowersSchema, hrRevealLimitSchema, workingTimeSchema, lateRulesSchema, leaveTypesSchema, incentiveRulesSchema, expenseClaimRulesSchema, staffAdvanceLimitsSchema, payrollComponentsSchema, payrollDayPaySchema, payrollStatutorySchema, attendanceRulesSchema, ATTENDANCE_RULES_DEFAULT, COMPLIANCE_FLAG_RULES_DEFAULT, PLEDGING_REMINDERS_DEFAULT,
  marginCallTriggerSchema, marginCallCureSchema, marginCallTermsSchema, marginCallNoticeApprovalSchema, MARGIN_CALL_NOTICE_APPROVAL_DV, openingLotsSettingSchema, positivePaiseString as positivePaise,
  runnerLocationSettingSchema, syncConflictSettingSchema, transitAlertSettingSchema, unfreezeSettingSchema, weightToleranceSettingSchema,
  backdateSettingSchema, dailyReportTimeSettingSchema, insuranceReminderDaysSettingSchema, interestRecognitionSettingSchema,
  purchaseDeductionAccountingSettingSchema, purchaseDeductionsSettingSchema, purchaseRateBasisSettingSchema, purchaseShortfallSettingSchema, renewalOfferDaysSettingSchema,
  takeoverAiReadReceiptsSettingSchema, takeoverApprovalLimitsSettingSchema, takeoverBackOutSettingSchema, takeoverBranchCashSettingSchema,
  takeoverCollectionSettingSchema, takeoverCollectionToleranceSettingSchema, takeoverEligibilitySettingSchema, takeoverEscalationSettingSchema,
  takeoverEstimateSettingSchema, takeoverFeeSettingSchema, takeoverFundingAlertsSettingSchema, takeoverFundingChargePayerSettingSchema,
  takeoverFundingChargeSettingSchema, takeoverFundingCommitmentSettingSchema, takeoverFundingEnabledSettingSchema, takeoverFundingLateHandlingSettingSchema,
  takeoverGapDaysInterestSettingSchema, takeoverLenderChargesSettingSchema, takeoverLenderTypesSettingSchema, takeoverListsSettingSchema,
  takeoverLoanTermsSettingSchema, takeoverLossApprovalSettingSchema, takeoverMoneyLimitsSettingSchema, takeoverOperationsSettingSchema,
  takeoverOverpayToleranceSettingSchema, takeoverPaymentModesSettingSchema, takeoverReferralCommissionSettingSchema, takeoverShortfallSettingSchema,
  takeoverTransitSafetySettingSchema, TAKEOVER_FUNDING_ALERTS_DV, TAKEOVER_LISTS_DV, TAKEOVER_OPERATIONS_DV,
  renewalOldLoanClosingRulesSettingSchema, renewalSchemeSettingSchema, renewalDayInterestSettingSchema, openingCorrectionSettingSchema, closingRoundingToleranceSettingSchema, topUpListMinSettingSchema, topUpRulesSchema, upiVpaSettingSchema, aiAccuracySchema, aiAskSchema, onlinePaymentLinksSchema, onlineRefundsSchema, whatsappConsentSchema, whatsappRoutingSchema, whatsappRulesSchema, aiBriefRecipientsSchema, aiCopilotSchema, aiJewelMismatchActionSchema, aiPhotoMatchSchema, aiReadLimitsSchema, aiRiskSignalRulesSchema, aiRiskSignalsSchema, kycMismatchActionSchema } from '@mmgc/domain';

export const TEMPLATE_PLACEHOLDERS = ['name', 'staff', 'company', 'type', 'loan', 'due', 'months'] as const;

/** Every `{` must start an allowed `{placeholder}` and there must be no stray `}`. */
function hasOnlyValidPlaceholders(s: string): boolean {
  const rest = s.replace(/\{(\w+)\}/g, (all, name: string) => ((TEMPLATE_PLACEHOLDERS as readonly string[]).includes(name) ? '' : all));
  return !rest.includes('{') && !rest.includes('}');
}

const template = z
  .string()
  .trim()
  .min(10, 'The message is too short')
  .max(1000)
  .refine(hasOnlyValidPlaceholders, {
    message: 'Use only these placeholders, each written like {name}: {name} {staff} {company} {type} {loan} {due} {months}',
  });

/** Most mobile numbers any customer can have, whatever the setting says (the setting can only lower it). */
export const MAX_PHONES_HARD_CAP = 10;

function def<S extends z.ZodType>(schema: S, defaultValue: z.output<S>) {
  return { schema, default: defaultValue, required: false as const, notSetMessage: undefined };
}

/**
 * A business rule MMGC must choose (policy: a money-changing choice the PDF does not state has no default). It reads
 * as null until an MD saves it; services read it with getRequiredSetting (SettingNotSetError while unset) and the
 * screen that depends on it shows "an MD must choose … in Settings" instead of guessing. Null can never be saved.
 */
function required<S extends z.ZodType>(schema: S, notSetMessage?: string) {
  return { schema, default: null, required: true as const, notSetMessage };
}

/** Every business rule MMGC's admin can change. Add new keys here. */
export const SETTINGS = {
  company: def(
    z.object({
      name: z.string().trim().min(1, 'Enter the short name'),
      legalName: z.string().trim().min(1, 'Enter the legal name'),
      address: z.string().trim().max(300),
      phone: z.string().trim().max(30),
      gstin: z.string().trim().max(15),
    }),
    { name: 'MMGC', legalName: 'Max O Max Gold Consulting Pvt. Ltd.', address: 'Coimbatore, Tamil Nadu', phone: '', gstin: '' },
  ),
  /**
   * Stage 6 (PO 1 Dec, PDF §9.1): the risk bands — 3 or 4 ascending LTV limits, each band named. REQUIRED: while unset, LTV
   * is computed and shown, but no loan has a band, no band task is raised, and the "highest amount within the safe band"
   * best-fit rule recommends nothing. The Stage 1 3-limit value is no longer read (it does not parse).
   */
  'ltv.bands': required(ltvBandsSchemaV2, 'The risk bands are not set. An MD must set them in Settings → LTV risk bands.'),
  /** Stage 6: what "owed" means in LTV, and any cut from the gold's value for selling it (REQUIRED, settings-list 6#1). */
  'risk.ltvBasis': required(ltvBasisSchema, 'What counts as owed in LTV is not set. An MD must set it in Settings → LTV risk bands.'),
  /** Stage 6: per loan or per customer drives bands, tasks and margin calls (REQUIRED, S6-Q1 / S3-Q14). */
  'risk.ltvScope': required(ltvScopeSchema, 'Whether bands apply per loan or per customer is not set. An MD must set it in Settings → LTV risk bands.'),
  /** Stage 6: DigitalVetri defaults (DV 6.009, 6.011, 6.021) — "change in Settings". */
  'risk.operations': def(riskOperationsSchema, RISK_OPERATIONS_DV),
  // Stage 6 · B (DV 6.092–6.098): the collector's morning list.
  'collection.list': def(collectionListSchema, COLLECTION_LIST_DV),
  // Stage 6 · C (DV 6.099–6.130): call outcomes, promises and follow-ups.
  'collection.outcomes': def(collectionOutcomesSchema, COLLECTION_OUTCOMES_DV),
  'collection.promises': def(collectionPromisesSchema, COLLECTION_PROMISES_DV),
  // Stage 6 · D (DV 6.044–6.053): when reminders go (before-due and on-due days are the PDF's).
  'reminders.schedule': def(remindersScheduleSchema, REMINDERS_SCHEDULE_DV),
  // Stage 6 · F: waivers. What may be waived, the caps and who approves are MMGC's answers (6.192–6.196): no default.
  'waivers.limits': required(waiverLimitsSchema, 'An MD must set what may be waived and the limits, in Settings, before waivers can be asked for.'),
  'waivers.approvals': required(waiverApprovalsSchema, 'An MD must set up to which amount the OH approves a waiver, in Settings.'),
  'waivers.validityDays': def(waiverValiditySchema, WAIVER_VALIDITY_DV),
  // Stage 6 · E1: margin calls. Which band, the cure level and the days are MMGC's answers (6.131, 6.132, 6.135, 6.142–6.144).
  'marginCall.trigger': required(marginCallTriggerSchema, 'An MD must set which band raises a margin call, in Settings. No margin call is raised until then.'),
  'marginCall.cure': required(marginCallCureSchema, 'An MD must set the level a margin call must bring the loan back to, in Settings.'),
  'marginCall.terms': required(marginCallTermsSchema, 'An MD must set the margin-call days, extensions and what follows a missed deadline, in Settings.'),
  'marginCall.noticeApproval': def(marginCallNoticeApprovalSchema, MARGIN_CALL_NOTICE_APPROVAL_DV),
  // Stage 6 · E2: recovery — every rule is MMGC's legal adviser's (6.150–6.166): no default; no case opens until all are set.
  'recovery.process': required(recoveryProcessSchema, 'An MD must set the recovery steps and the days between them (from your legal adviser), in Settings.'),
  'recovery.opening': required(recoveryOpeningSchema, 'An MD must set who opens a recovery case and which loans go in, in Settings.'),
  'recovery.noticeDelivery': required(recoveryNoticeDeliverySchema, 'An MD must set how recovery notices are delivered, in Settings.'),
  'recovery.valuation': required(recoveryValuationSchema, 'An MD must set who values the gold before a sale and the reserve price, in Settings.'),
  'recovery.saleRules': required(recoverySaleRulesSchema, 'An MD must set how recovered gold may be sold (methods, bidders, connected buyers), in Settings.'),
  'recovery.proceedsOrder': required(recoveryProceedsOrderSchema, 'An MD must set the order the sale money is applied in, in Settings.'),
  'recovery.afterSale': required(recoveryAfterSaleSchema, 'An MD must set the days to refund a surplus and what follows a shortfall, in Settings.'),
  'recovery.saleApproval': required(recoverySaleApprovalSchema, 'An MD must set whether one MD or both MDs approve the sale of a customer\'s gold, in Settings.'),
  // Stage 7 · A: pledging through IPM members is regulated (PDF §17) — off until an MD records the advisor's word.
  'pledging.enabled': required(pledgingEnabledSchema, 'An MD must record whether MMGC pledges gold with other lenders, and with which kinds, on the advisor\'s word, in Settings.'),
  'ipm.approvals': required(ipmApprovalsSchema, 'An MD must set who approves adding an IPM member or changing their limits, in Settings.'),
  // Stage 7 · B: the pledge rules MMGC has not given yet (spec §7) — each refuses its step until an MD sets it.
  'pledging.consentRule': required(pledgingConsentRuleSchema, 'An MD must set whether customers\' gold may be pledged, and on what consent, in Settings.'),
  'pledging.capVsCustomerDues': required(pledgingCapVsDuesSchema, 'An MD must set how much may be borrowed on a customer\'s gold against what they owe, in Settings.'),
  'pledging.approvalLimits': required(pledgingApprovalLimitsSchema, 'An MD must set who approves pledges and releases, in Settings.'),
  'pledging.carriers': required(pledgingCarriersSchema, 'An MD must set who carries pledged gold, in Settings.'),
  'pledging.moneyRoute': required(pledgingMoneyRouteSchema, 'An MD must set where pledge money comes in, in Settings.'),
  'pledging.accounting': required(pledgingAccountingSchema, 'The CA\'s choice of how pledge money is booked must be set by an MD in Settings before pledge money is recorded.'),
  'pledging.closingReturn': required(pledgingClosingReturnSchema, 'An MD must set how pledged gold comes back for a customer who closes, in Settings.'),
  // Stage 7 · B2: due-date reminders and margin-call deadline — internal defaults (DV 7.125, 7.127, 7.131, 7.135).
  'pledging.reminders': def(pledgingRemindersSchema, PLEDGING_REMINDERS_DEFAULT),
  /** B2d: the IPM member statement (DV 7.037 / 7.039) and the AI receipt read (off until an MD turns it on). */
  'pledging.operations': def(pledgingOperationsSchema, PLEDGING_OPERATIONS_DEFAULT),
  /** Stage 7 · C: the pledge optimiser (DV 7.055, 7.088–7.092, 7.161, 7.162 defaults; the bank reserve is MMGC's to set). */
  'optimiser.rules': def(optimiserRulesSchema, OPTIMISER_RULES_DEFAULT),
  // Stage 7 · D: investors (PDF §7.7, §13.3, §17) — the lawyer's, CA's and MDs' choices; nothing is recorded until each is set.
  'investors.eligibility': required(investorsEligibilitySchema, 'An MD must record who may invest with MMGC, on the lawyer\'s word, in Settings, before investors are entered.'),
  'investments.terms': required(investmentTermsSchema, 'An MD must set the investment terms (interest, payouts, tenures, amounts) in Settings before investments are recorded.'),
  'investments.rates': required(investmentRatesSchema, 'An MD must set how investor rates are set in Settings before investments are recorded.'),
  'investments.approvalLimits': required(investmentApprovalSchema, 'An MD must set when accepting an investment needs an MD, in Settings.'),
  'investments.payoutApproval': required(investmentPayoutApprovalSchema, 'An MD must set who approves investor payouts, in Settings.'),
  'investments.signer': required(investmentSignerSchema, 'An MD must set who signs investment agreements and receipts, in Settings.'),
  'investments.withdrawal': required(investmentWithdrawalSchema, 'An MD must set the early and part withdrawal rules in Settings.'),
  'investments.maturity': required(investmentMaturitySchema, 'An MD must set what happens at maturity in Settings.'),
  'investments.onDeath': required(investmentOnDeathSchema, 'An MD must set what happens when an investor dies, in Settings.'),
  'investments.openingInterestFrom': required(openingInterestFromSchema, 'An MD must set from which date running investments earn interest, in Settings, before they are entered.'),
  'investments.loanAgainst': required(investmentLoanAgainstSchema, 'An MD must set whether investors may borrow against an investment, in Settings.'),
  'funding.cashAllowed': required(fundingCashAllowedSchema, 'The CA\'s rule on investor money in cash must be set by an MD in Settings.'),
  'tds.investor': required(tdsInvestorSchema, 'The CA\'s TDS rule for investor interest must be set by an MD in Settings before investor payouts.'),
  /** Stage 7 · E: money kept aside; which approvals the funding check covers besides takeovers; the MDs' own capital and its cost. */
  'funding.reserves': required(fundingReservesSchema, 'An MD must set the money kept aside (reserves) in Settings; the funding check starts then.'),
  'funding.checkScope': required(fundingCheckScopeSchema, 'An MD must set which approvals the funding check covers, in Settings.'),
  'funding.ownCapital': required(fundingOwnCapitalSchema, 'An MD must set the own capital and its cost in Settings.'),
  /** Stage 7 · F: profit per loan — staff cost and the expected-loss table (MD-set; unset = that term "not set"). */
  'profit.staffCost': required(profitStaffCostSchema, 'An MD must set the staff cost per loan in Settings before profit is complete.'),
  'profit.expectedLossTable': required(profitExpectedLossSchema, 'An MD must set the expected-loss table in Settings before profit is complete.'),
  /** Stage 8 · A: above this amount only the Accounts Head checks a payout (unset: any second Accounts person). */
  'expenses.approvals': required(expensesApprovalsSchema, 'An MD must set who approves expenses up to which amount, in Settings.'),
  'accounts.adjustmentApprovals': required(adjustmentApprovalsSchema, 'An MD must set above which amount a transfer, adjustment or journal also needs the OH, in Settings.'),
  'tally.export': required(tallyExportSchema, 'An MD must set the Tally company name (as the CA gives it), in Settings.'),
  'staffLoans.limits': required(staffAdvanceLimitsSchema, 'An MD must set the advance limits (most per advance, months, how many at once), in Settings.'),
  'expenses.claims': required(expenseClaimRulesSchema, 'An MD must set the expense claim categories and how old a bill may be, in Settings.'),
  'incentives.rules': required(incentiveRulesSchema, 'An MD must set the incentive rules for each role, in Settings.'),
  'payroll.components': required(payrollComponentsSchema, 'An MD must set the salary components (and which count for PF and ESI), in Settings.'),
  'payroll.dayPay': required(payrollDayPaySchema, 'An MD must set how pay is cut for unpaid days and how net pay is rounded, in Settings.'),
  'payroll.statutory': required(payrollStatutorySchema, 'The CA must give the PF, ESI and professional tax rates, entered in Settings.'),
  'hr.leaveTypes': required(leaveTypesSchema, 'An MD must set the leave types (yearly days for each), in Settings.'),
  'hr.workingTime': required(workingTimeSchema, 'An MD must set the working hours and weekly off days, in Settings.'),
  'hr.lateRules': required(lateRulesSchema, 'An MD must set the late rules (grace minutes), in Settings; until then lateness is shown but nobody is marked late.'),
  'attendance.rules': def(attendanceRulesSchema, ATTENDANCE_RULES_DEFAULT), // DV 9.055, 9.056, 9.060, 9.066
  'staff.asBorrowers': required(staffAsBorrowersSchema, 'An MD must decide whether staff (and their relatives) may borrow, in Settings.'),
  'kyc.mismatchAction': required(kycMismatchActionSchema, 'An MD must choose what a document mismatch does, in Settings.'),
  'ai.riskSignals': required(aiRiskSignalsSchema, 'An MD must choose whether risk signals run, in Settings.'),
  'ai.riskSignalRules': def(aiRiskSignalRulesSchema, { oddFrom: '21:00', oddTo: '07:00', topUpsIn90Days: 3, callEarlyDays: 7 }), // DV 10.167–10.177
  'ai.copilot': def(aiCopilotSchema, { ltvNearMaxBps: 500, unusualMultiple: 3, firstLoanAbovePaise: '50000000', recentCount: 3, recentDays: 30, otherOverdueDays: 30 }), // DV 10.091–10.100
  'ai.photoMatch': def(aiPhotoMatchSchema, { requiredAtReturn: false, passFromPct: 85, warnFromPct: 70 }), // DV 10.113–10.114
  'ai.jewelMismatchAction': required(aiJewelMismatchActionSchema, 'An MD must choose what a photo mismatch at a return does (until then it is held for an OH).'),
  'onlinePayments.links': required(onlinePaymentLinksSchema, 'An MD must set the payment link rules in Settings before links can be sent.'),
  'onlinePayments.refunds': required(onlineRefundsSchema, 'An MD must set who approves refunds, in Settings, before refunds can be made.'),
  'whatsapp.consent': required(whatsappConsentSchema, 'An MD must choose who may get WhatsApp messages by the API, in Settings. Until then only customers whose consent is recorded.'),
  'whatsapp.routing': required(whatsappRoutingSchema, 'An MD must choose which team gets each kind of WhatsApp message, in Settings. Until then all go to the OH.'),
  'whatsapp.rules': def(whatsappRulesSchema, { fromHour: 8, toHour: 20, perDay: 2 }), // DV 11.128–11.130
  'ai.morningBrief.recipients': required(aiBriefRecipientsSchema, 'An MD must choose who gets the morning brief, in Settings.'),
  'ai.ask': def(aiAskSchema, { perDay: 50 }), // DV 10.162
  'ai.readLimits': def(aiReadLimitsSchema, { perDay: 150 }), // DV 10.011: 150 reads a day per staff member, nobody exempt
  'ai.accuracy': def(aiAccuracySchema, { pauseAbovePct: 20, minFields: 20 }), // DV 10.020: more than 20 % corrected in a month pauses the type
  'hr.revealLimit': def(hrRevealLimitSchema, { perDay: 20 }), // DV 9.022: an HR person reveals at most 20 identity numbers a day
  'kyc.refresh': required(kycRefreshSchema, 'An MD must set how often each risk level\'s KYC is refreshed, in Settings.'),
  'tds.payments': required(tdsPaymentsSchema, 'The CA must set the TDS sections and rates for vendor payments, in Settings.'),
  // Stage 8 · E: repeated cash just under the limit (DigitalVetri default, DV 8.227).
  'compliance.flagRules': def(complianceFlagRulesSchema, COMPLIANCE_FLAG_RULES_DEFAULT),
  'cash.differences': required(cashDifferencesSchema, 'An MD must set up to what amount a counted cash difference may be accepted with an explanation, in Settings.'),
  'payments.checkerThresholds': required(paymentsCheckerThresholdsSchema, 'An MD must set from which amount the Accounts Head checks payouts, in Settings.'),
  /** Stage 7 · D: holiday shift, maturity flags, statements (DV 7.188, 7.201, 7.202, 7.232–7.236 defaults). */
  'investments.notices': def(investmentNoticesSchema, INVESTMENT_NOTICES_DEFAULT),
  /**
   * The OH approves loan requests up to ohMaxPaise; above it the MD approves. Required, no default (Stage 3a
   * integration: the Stage 1 ₹2,00,000 was an assumed MMGC number) — raising a request is refused until an MD sets it.
   */
  'approval.limits': required(
    z.object({ ohMaxPaise: positivePaise }),
    'An MD must set the OH approval limit in Settings before loan requests can be raised.',
  ),
  'cash.limits': def(
    z.object({ receiptBlockAtPaise: positivePaise, loanCashBlockAtPaise: positivePaise }),
    // Block cash receipts of ₹2,00,000 or more; block cash loans/repayments of ₹20,000 or more.
    // Exact values must be confirmed with MMGC's chartered accountant.
    { receiptBlockAtPaise: '20000000', loanCashBlockAtPaise: '2000000' },
  ),
  'gold.purities': def(
    z
      .array(z.object({ ppt: z.number().int().min(1).max(999), label: z.string().trim().min(1).max(40) }))
      .min(1, 'Keep at least one purity')
      .refine((l) => new Set(l.map((p) => p.ppt)).size === l.length, { message: 'Each purity can appear only once' })
      .refine((l) => new Set(l.map((p) => p.label.trim().toLowerCase())).size === l.length, { message: 'Each purity needs a different name' }),
    [
      { ppt: 999, label: '999 · 24K' },
      { ppt: 916, label: '916 · 22K' },
      { ppt: 750, label: 'Ordinary' },
    ],
  ),
  'loan.series': def(
    z
      .array(
        z.object({
          concernCode: z.string().regex(/^[A-Z]{2,6}$/, 'Concern code like GRC'),
          loanType: z.enum(LOAN_TYPES),
          prefix: z.string().regex(/^[A-Z0-9 -]{0,10}$/, 'Capital letters, digits, space or dash'),
          nextNumber: z.number().int().min(1),
          padding: z.number().int().min(0).max(8),
        }),
      )
      .refine((l) => new Set(l.map((s) => `${s.concernCode}:${s.loanType}`)).size === l.length, {
        message: 'Each concern and loan type can have only one series',
      }),
    [],
  ),
  'whatsapp.templates': def(
    z.object({ reminder: template }),
    {
      reminder:
        'Dear {name}, this is {staff}{company}. Your {type} loan {loan} has ₹{due} due{months}. Please pay at the earliest. Thank you.',
    },
  ),
  'sla.hours': def(
    z.object({
      approvalOh: z.number().int().min(1).max(720),
      approvalMd: z.number().int().min(1).max(720),
      takeoverOpen: z.number().int().min(1).max(720),
      /**
       * NO LONGER READ — replaced by custody.transitAlert, Stage 4 (plan §9 conflict 4: the 4 h here was a Stage 1 assumed
       * default). Kept in the schema so saved values still read; the settings screen hides it (HIDDEN_SLA_FIELDS).
       */
      goldInTransit: z.number().int().min(1).max(72),
      // Stage 3a chain steps (approval chain steps name these keys as `slaKey`). Defaulted so older saved values read;
      // placeholders until MMGC sets them.
      appraisalCheck: z.number().int().min(1).max(720).default(4),
      payoutPrepare: z.number().int().min(1).max(720).default(4),
      payoutCheck: z.number().int().min(1).max(720).default(2),
    }),
    { approvalOh: 24, approvalMd: 24, takeoverOpen: 48, goldInTransit: 4, appraisalCheck: 4, payoutPrepare: 4, payoutCheck: 2 },
  ),
  /**
   * Stage 3a SLA escalation ladder: when a step passes its deadline the assignee is reminded; this many hours after the
   * deadline it goes to the department head, then to the OH. Placeholders until MMGC sets them.
   */
  'workflow.escalation': def(
    z
      .object({
        /** Level 1 (remind the assignee): hours after sla_due_at. Defaulted so older saved values still read. */
        personAfterHours: z.number().int().min(0).max(168).default(0),
        /** Level 2 (the department head of the assignee role's department, via org.roleDepartments): hours after sla_due_at. */
        departmentHeadAfterHours: z.number().int().min(0).max(168),
        /** Level 3 (the OH of the branch): hours after sla_due_at. */
        ohAfterHours: z.number().int().min(0).max(168),
      })
      .refine((v) => v.departmentHeadAfterHours >= v.personAfterHours, { message: 'Escalate to the department head after the reminder', path: ['departmentHeadAfterHours'] })
      .refine((v) => v.ohAfterHours >= v.departmentHeadAfterHours, { message: 'Escalate to the OH after the department head', path: ['ohAfterHours'] }),
    { personAfterHours: 0, departmentHeadAfterHours: 2, ohAfterHours: 4 },
  ),
  /**
   * Stage 3a: which department each role belongs to, for escalation level 2 (the department head). Required, no
   * default: until an MD sets it, escalation reminds (level 1) and goes to the OH (level 3) but cannot reach a
   * department head (escalateOverdue raises `workflow.escalationBlocked` for MDs instead of guessing).
   */
  'org.roleDepartments': required(
    z.partialRecord(z.enum(ROLES), z.enum(DEPARTMENTS)).refine((m) => Object.keys(m).length > 0, { message: 'Give at least one role its department' }),
  ),
  /**
   * Stage 3a: how the recommended scheme is chosen on a completed appraisal (BEST_FIT_RULES). Required, no default —
   * until an MD sets it, appraisals store no recommendation and the journey shows none.
   */
  'appraisal.bestFitRule': required(z.enum(BEST_FIT_RULES, 'Choose how the recommended scheme is picked')),
  /**
   * Stage 3a: the oldest gold rate a loan may be booked on, in days before the booking date (0 = the booking day's
   * rate only). Required, no default — booking refuses until an MD sets it.
   */
  'appraisal.maxRateAgeDays': required(z.number().int('Enter whole days').min(0, 'Enter 0 or more days').max(365, 'At most 365 days')),
  /** Stage 3a: jewel categories offered on the appraisal screen (jewels.category stores the code). */
  'appraisal.jewelCategories': def(
    z
      .array(z.object({ code: z.string().regex(/^[A-Z][A-Z0-9_]{1,29}$/, 'Code like CHAIN'), label: z.string().trim().min(1).max(40) }))
      .min(1, 'Keep at least one category')
      .refine((l) => new Set(l.map((c) => c.code)).size === l.length, { message: 'Each category code can appear only once' }),
    [
      { code: 'CHAIN', label: 'Chain' },
      { code: 'NECKLACE', label: 'Necklace' },
      { code: 'BANGLE', label: 'Bangle' },
      { code: 'BRACELET', label: 'Bracelet' },
      { code: 'RING', label: 'Ring' },
      { code: 'EARRING', label: 'Earring' },
      { code: 'PENDANT', label: 'Pendant' },
      { code: 'ANKLET', label: 'Anklet' },
      { code: 'COIN', label: 'Coin' },
      { code: 'OTHER', label: 'Other' },
    ],
  ),
  /** Document checklist templates per request type (Stage 2: REGISTRATION; later stages add theirs). */
  'documents.checklists': def(
    z
      .array(
        z.object({
          requestType: z.string().regex(/^[A-Z][A-Z0-9_]{1,39}$/, 'Request type like REGISTRATION'),
          label: z.string().trim().min(1).max(60),
          items: z
            .array(
              z.object({
                code: z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/, 'Item code like PAN'),
                label: z.string().trim().min(1).max(80),
                /** The document that satisfies the item when uploaded (null = paper only). */
                documentType: z.enum(DOCUMENT_TYPES).nullable(),
                required: z.boolean(),
              }),
            )
            .min(1, 'Add at least one item')
            .refine((l) => new Set(l.map((i) => i.code)).size === l.length, { message: 'Each item code can appear only once' }),
        }),
      )
      .refine((l) => new Set(l.map((c) => c.requestType)).size === l.length, { message: 'Each request type can have only one checklist' }),
    [
      {
        requestType: 'REGISTRATION',
        label: 'Registration',
        items: [
          { code: 'AADHAAR', label: 'Aadhaar', documentType: 'AADHAAR', required: true },
          { code: 'PAN', label: 'PAN card', documentType: 'PAN', required: false },
          { code: 'PHOTO', label: 'Photo', documentType: 'PHOTO', required: true },
          { code: 'PASSBOOK', label: 'Bank passbook or cancelled cheque', documentType: 'PASSBOOK', required: false },
        ],
      },
    ],
  ),
  /**
   * Stage 2 limits (decision 30 Nov: MD settings pre-filled with the values the code used before). Reveals and
   * duplicate checks are per staff member; AI reads too (each read sends a customer's document to the AI provider).
   */
  'customers.limits': def(
    z.object({
      revealsPerDay: z.number().int('Use a whole number').min(1, 'At least 1').max(200, 'At most 200'),
      dedupeChecksPerHour: z.number().int('Use a whole number').min(1, 'At least 1').max(1000, 'At most 1000'),
      phonesPerCustomer: z.number().int('Use a whole number').min(1, 'At least 1').max(MAX_PHONES_HARD_CAP, `At most ${MAX_PHONES_HARD_CAP}`),
      aiReadsPerHour: z.number().int('Use a whole number').min(1, 'At least 1').max(500, 'At most 500'),
    }),
    { revealsPerDay: 20, dedupeChecksPerHour: 60, phonesPerCustomer: 5, aiReadsPerHour: 30 },
  ),
  /** Language of messages to a new customer when none is chosen (registration and import). */
  'customers.defaultLanguage': def(z.enum(CUSTOMER_LANGUAGES, 'Pick a language'), 'ta'),
  /**
   * Lending to a customer who carries a risk flag (e.g. imported, Aadhaar not verified): BLOCK or WARN. No default
   * (null = not chosen yet): Stage 3 refuses such loans until the MD chooses (money-changing choice, no silent default).
   */
  'customers.flaggedLoanPolicy': required(z.enum(['BLOCK', 'WARN'], 'Choose Block or Warn')),
  /**
   * Whether the person who uploaded a document may also verify it (decision 30 Nov). null (not chosen) or false keep
   * the two-person rule; every self-verify is audited with selfVerified: true.
   */
  'documents.uploaderMayVerify': required(z.boolean('Choose yes or no')),
  /** Days after a commit that an import's row copies (names, phones, addresses, DOBs) are kept; issues and totals stay. */
  'imports.rowDataRetentionDays': def(z.number().int('Use a whole number').min(1, 'At least 1 day').max(3650, 'At most 3650 days'), 90),
  // ---- Stage 4 (gold custody), plan §3.6 / s4-open-questions.md. Every one is an MD choice with NO default. ----
  /**
   * Q1: how far (mg) a re-weighed lot may differ from its reference before it freezes. Required — but while unset the
   * custody kernel uses 0 mg (decision 28 Nov 2026, confirmed by the product owner 1 Dec: any difference freezes and
   * hand-overs keep working), with a banner on the hand-over screens. Read only through custodySettings().
   */
  'custody.weightToleranceMg': required(weightToleranceSettingSchema, 'An MD must set the weight tolerance in Settings. Until then any difference freezes the lot.'),
  /** Q3: remind the receiver, then tell the OH, about a hand-over not yet received. Unset: items show their age, no escalation. */
  'custody.handoverAlert': required(handoverAlertSettingSchema, 'An MD must set when unreceived hand-overs are escalated in Settings.'),
  /** Q5: how long gold may stay at the counter after booking. Unset: no overdue alert. */
  'custody.counterToLocker': required(counterToLockerSettingSchema, 'An MD must set when gold at the counter is overdue for the locker in Settings.'),
  /** Q7 (b, c): exclude staff involved in the hand-over; allow a reference correction. Unset: unfreezing is refused. */
  'custody.unfreeze': required(unfreezeSettingSchema, 'An MD must set the unfreeze rules in Settings before a lot can be unfrozen.'),
  /** Q11 / Q12: surprise audit frequency, sample, start window, hours to complete, second person's roles. Unset: no audits. */
  'custody.audit': required(auditSettingSchema, 'An MD must set the surprise audit rules in Settings before audits are scheduled.'),
  /** Q14 follow-up: an opening weighing that differs from the GOLD MASTERSHEET. Unset: opening registration is refused. */
  'custody.openingLots': required(openingLotsSettingSchema, 'An MD must choose what happens when an opening weighing differs from the sheet, in Settings.'),
  /** Q4: tell the OH, then the MDs, about gold on the road too long (replaces sla.hours.goldInTransit). Unset: no alert. */
  'custody.transitAlert': required(transitAlertSettingSchema, 'An MD must set when gold in transit is escalated in Settings.'),
  /** Q10: a runner leg without a location. Unset: runner legs are refused. */
  'custody.runnerLocation': required(runnerLocationSettingSchema, 'An MD must choose what happens when a runner\'s phone has no location, in Settings.'),
  /** Q8: freeze the lot on an offline sync conflict. Unset: the conflict is recorded, the OH told, and the lot frozen (fail closed). */
  'custody.syncConflict': required(syncConflictSettingSchema, 'An MD must choose whether a sync conflict freezes the lot, in Settings. Until then it does.'),
  /** Q13: how held gold is valued against the cover, the expiry warning, an optional early warning. Unset: SETTING_NOT_SET + MD item. */
  'insurance.check': required(insuranceCheckSettingSchema, 'An MD must set how the insurance check values the gold, in Settings.'),
  // ---- Stage 3b (servicing, purchase, EMI, policies), plan §2 "Settings" + the question-sheet answers of 1 Dec 2026 (the
  // product owner's provisional answers, waiting for MMGC). Every money rule still TBC is required with NO default. Rules
  // answered provisionally are built in, not settings (servicing-settings.ts lists them: 1.2 overpayment — the customer
  // chooses each time; 1.3 / 1.4 top-up and part release; 1.5 / 1.6 renewal).
  /** A-4 (TBC): how many days back a payment may be dated, with the OH's approval. */
  'payments.backdate': required(backdateSettingSchema, 'An MD must set how many days back a payment may be dated, in Settings.'),
  /** A-10 (TBC): MMGC's UPI id for the receipt QR. Unset: the QR is left off with a note (payments still work). */
  'payments.upiVpa': required(upiVpaSettingSchema, 'An MD must enter MMGC\'s UPI id in Settings to print the UPI QR on receipts.'),
  /** B-2 (TBC): a top-up keeps or restarts the tenure; minimum days on the top-up amount (copied into each TOP_UP event). */
  'servicing.topUp': required(topUpRulesSchema, 'An MD must set the top-up tenure and minimum-days rules in Settings.'),
  /** B-6 (TBC): which schemes a renewal may use. */
  'servicing.renewal.scheme': required(renewalSchemeSettingSchema, 'An MD must choose which schemes a renewal may use, in Settings.'),
  /** TBC: whether the old loan settles under the closing rules (minimum days, closing-only part months) on a renewal. */
  'servicing.renewal.oldLoanClosingRules': required(renewalOldLoanClosingRulesSettingSchema, 'An MD must choose whether the closing rules apply to the old loan on a renewal, in Settings.'),
  /** Money review M-3 (2 Dec, TBC): the renewal day is charged on the old loan only, or on both loans (copied into RENEWAL IN). */
  'servicing.renewal.renewalDayInterest': required(renewalDayInterestSettingSchema, 'An MD must choose whether the renewal day is charged on the old loan only or on both loans, in Settings.'),
  /** Money review I-3 (2 Dec, TBC): when interest on a corrected opening balance falls due (copied into every OPENING_CORRECTION adjustment). */
  'servicing.openingCorrection': required(openingCorrectionSettingSchema, 'An MD must choose how interest on a corrected opening balance is charged, in Settings.'),
  /** H (C's ₹1 rule made a setting): the rounding difference a closing may clear to the rounding account (paise; 0 = none). */
  'closing.roundingTolerancePaise': required(closingRoundingToleranceSettingSchema, 'An MD must set how much rounding difference a loan closing may clear to the rounding account (₹0 = none), in Settings.'),
  /** D-2 / answer 1.7: the four deduction types are fixed; every amount is TBC (required, each % or fixed). */
  'purchase.deductions': required(purchaseDeductionsSettingSchema, 'An MD must set each gold-purchase deduction (a percentage or a fixed amount) in Settings.'),
  /** D-4 (TBC): the loan owed is more than the gold's net value. */
  'purchase.shortfall': required(purchaseShortfallSettingSchema, 'An MD must choose what happens when a loan is more than the gold is worth, in Settings.'),
  /** D-6 (TBC, CA): deductions as a lower purchase price or as fee income. */
  'purchase.deductionAccounting': required(purchaseDeductionAccountingSettingSchema, 'An MD must choose how purchase deductions are booked, in Settings (ask the CA).'),
  /** D-5 (open; controller 2 Dec): the purchase rate — the loans' approved gold rate or a separate buying rate (refused until it exists). */
  'purchase.rateBasis': required(purchaseRateBasisSettingSchema, 'An MD must choose the rate gold is bought at, in Settings.'),
  /** A-11 (TBC, CA): interest income on settlement only, or also at each month end. */
  'ledger.interestRecognition': required(interestRecognitionSettingSchema, 'An MD must choose when interest income is recorded, in Settings (ask the CA).'),
  /** Operational placeholder (not money) until MMGC sets it: list loans in "renewals due" this many days before maturity. */
  'servicing.renewalOfferDaysBeforeMaturity': def(renewalOfferDaysSettingSchema, 7),
  /** Operational placeholder (not money): the "top-up eligible" list hides amounts below ₹1,000. */
  'servicing.topUpListMinPaise': def(topUpListMinSettingSchema, '100000'),
  /** Operational placeholder (not money): the vehicle insurance expiry reminder, days before (through Stage 2 document expiry). */
  'vehicles.insuranceReminderDays': def(insuranceReminderDaysSettingSchema, 30),
  /** Operational placeholder (not money; F-4 open): the daily auto-approval report time, IST. */
  'policies.dailyReportTime': def(dailyReportTimeSettingSchema, '08:00'),

  // ---- Stage 5 (takeovers & takeover funding; spec §7). Every SL 5#n item is REQUIRED with no default (each refuses
  // with its own message and raises takeover.settingsMissing for MDs); the DigitalVetri defaults (DV 5.nnn) that move no
  // money are def(...). Rules that change a running case are copied into takeovers.settings_snapshot at submit.
  /** SL 5#1. */
  'takeover.lenderTypes': required(takeoverLenderTypesSettingSchema, 'An MD must choose which kinds of lender MMGC takes loans over from, in Settings.'),
  /** SL 5#2. */
  'takeover.eligibility': required(takeoverEligibilitySettingSchema, 'An MD must choose which customers may ask for a takeover, in Settings.'),
  /** SL 5#3 (TAKEOVER / TAKEOVER_FUNDING / TAKEOVER_PAYMENT_CORRECTION chain limits). */
  'takeover.approvalLimits': required(takeoverApprovalLimitsSettingSchema, 'An MD must set who approves a takeover up to which amount, in Settings.'),
  /** SL 5#4. */
  'takeover.moneyLimits': required(takeoverMoneyLimitsSettingSchema, 'An MD must set the takeover money limits (per case, per customer, in all), in Settings.'),
  /** SL 5#7. */
  'takeover.branchCashAllowed': required(takeoverBranchCashSettingSchema, 'An MD must choose whether branch cash may pay another lender, in Settings.'),
  /** SL 5#8. */
  'takeover.loanTerms': required(takeoverLoanTermsSettingSchema, 'An MD must choose the loan terms a takeover converts to, in Settings.'),
  /** SL 5#9. */
  'takeover.estimate': required(takeoverEstimateSettingSchema, 'An MD must set how a takeover is estimated from the lender receipt, in Settings.'),
  /** SL 5#10. */
  // Review T-03: options whose money handling is not built are refused here (and so at submit, before a lender is paid).
  'takeover.shortfall': required(takeoverShortfallSettingSchema.refine((v) => v.gap.kind === 'MD_EXCEPTION' || v.gap.kind === 'REFUSE_OR_SALE', { message: 'The customer paying the gap is not built yet. Choose another option for now; it is on the build list.', path: ['gap'] }), 'An MD must choose what happens when the gold is worth less than the payoff, in Settings.'),
  /** SL 5#11 (GST: the CA, S8-Q5). */
  'takeover.fee': required(takeoverFeeSettingSchema.refine((v) => v.fee.kind === 'NONE', { message: 'A takeover fee (its GST waits for the CA) is not built yet. Choose another option for now; it is on the build list.', path: ['fee'] }), 'An MD must set the takeover fee (or choose no fee), in Settings.'),
  /** SL 5#12. */
  'takeover.gapDaysInterest': required(takeoverGapDaysInterestSettingSchema.refine((v) => v.rule.kind !== 'SEPARATE_MONTHLY_RATE', { message: 'Gap days at a separate rate is not built yet. Choose another option for now; it is on the build list.', path: ['rule'] }), 'An MD must choose how the days between paying the lender and booking the loan are charged, in Settings.'),
  /** SL 5#13. */
  'takeover.lenderCharges': required(takeoverLenderChargesSettingSchema.refine((v) => v.bearer === 'CUSTOMER_ADDED', { message: 'Only lender charges added to the new loan are built. Other options are on the build list.', path: ['bearer'] }), 'An MD must choose who bears the other lender\'s charges, in Settings.'),
  /** SL 5#14 (the lower of ₹ and % applies). */
  'takeover.overpayTolerance': required(takeoverOverpayToleranceSettingSchema, 'An MD must set how much more than approved Accounts may pay a lender, in Settings.'),
  /** SL 5#15 (no cheque, no DD — PO). */
  'takeover.paymentModes': required(takeoverPaymentModesSettingSchema, 'An MD must choose how MMGC pays other lenders (bank, UPI, cash), in Settings.'),
  /** SL 5#16. */
  'takeover.collection': required(takeoverCollectionSettingSchema, 'An MD must choose who collects gold from another lender, in Settings.'),
  /** SL 5#17. */
  'takeover.transitSafety': required(takeoverTransitSafetySettingSchema, 'An MD must set the transit safety limits for takeover collections, in Settings.'),
  /** SL 5#18 (replaces the custody tolerance for COLLECTION only). */
  'takeover.collectionTolerance': required(takeoverCollectionToleranceSettingSchema, 'An MD must set the weight difference allowed when gold is collected from a lender, in Settings.'),
  /** SL 5#19 (replaces sla.hours.takeoverOpen). */
  'takeover.escalation': required(takeoverEscalationSettingSchema, 'An MD must set when money at risk is escalated (owner, department head, OH, MDs), in Settings.'),
  /** SL 5#20, S5-Q1. */
  'takeover.backOut': required(takeoverBackOutSettingSchema.refine((v) => v.charges.kind === 'NONE', { message: 'Back-out charges (their GST waits for the CA) are not built yet. Choose no charges for now; they are on the build list.', path: ['charges'] }), 'An MD must choose what happens when a customer backs out after MMGC paid the lender, in Settings.'),
  /** SL 5#21. */
  'takeover.lossApproval': required(takeoverLossApprovalSettingSchema, 'An MD must choose who approves a takeover loss (one MD or both MDs), in Settings.'),
  /** SL 5#24. */
  'takeover.aiReadReceipts': required(takeoverAiReadReceiptsSettingSchema, 'An MD must choose whether the AI reads lender receipts, in Settings. Until then staff type every figure.'),
  /** SL 5#31, S5-Q5. */
  'takeover.referralCommission': required(takeoverReferralCommissionSettingSchema, 'An MD must set the referral partner commission for takeovers (or choose none), in Settings.'),
  /** S5-Q3 (decided overnight: funded takeovers stay off until the lawyer confirms). */
  'takeoverFunding.enabled': required(takeoverFundingEnabledSettingSchema, 'An MD must switch takeover funding on in Settings (after the lawyer confirms it is allowed).'),
  /** SL 5#26. */
  'takeoverFunding.charge': required(takeoverFundingChargeSettingSchema, 'An MD must set the takeover funding charge (or choose none), in Settings.'),
  /** PO (v6 stage5 Q5). */
  'takeoverFunding.chargePayer': required(takeoverFundingChargePayerSettingSchema, 'An MD must choose who pays the takeover funding charge, in Settings.'),
  /** SL 5#27. */
  'takeoverFunding.commitment': required(takeoverFundingCommitmentSettingSchema, 'An MD must set when the new lender\'s written commitment is needed and when the gold is handed over, in Settings.'),
  /** SL 5#28. */
  'takeoverFunding.lateHandling': required(takeoverFundingLateHandlingSettingSchema, 'An MD must choose what happens when a new lender repays late, in Settings.'),
  /** DigitalVetri defaults (DV 5.072, 5.083, 5.084, 5.139, 5.116, 5.117, 5.109, 5.110, 5.100, 5.113) — "change in Settings". */
  'takeover.operations': def(takeoverOperationsSettingSchema, TAKEOVER_OPERATIONS_DV),
  /** DigitalVetri defaults (DV 5.141–5.143): switch reasons, drop reasons, extra fields. */
  'takeover.lists': def(takeoverListsSettingSchema, TAKEOVER_LISTS_DV),
  /** DigitalVetri defaults (DV 5.159–5.161): funding late alarms. */
  'takeoverFunding.alerts': def(takeoverFundingAlertsSettingSchema, TAKEOVER_FUNDING_ALERTS_DV),
} as const;

/** sla.hours fields the settings screen no longer shows (still in the schema so saved values read). */
/** Stage 5: takeoverOpen (Stage 1's assumed 48 h) is no longer read — replaced by the required takeover.escalation. */
export const HIDDEN_SLA_FIELDS = ['goldInTransit', 'takeoverOpen'] as const;
/** Stage 4: every custody / insurance setting (each required, no default; custody.weightToleranceMg reads 0 while unset). */
export const CUSTODY_SETTING_KEYS = [
  'custody.weightToleranceMg', 'custody.handoverAlert', 'custody.counterToLocker', 'custody.unfreeze', 'custody.audit', 'custody.openingLots',
  'custody.transitAlert', 'custody.runnerLocation', 'custody.syncConflict', 'insurance.check',
] as const satisfies readonly (keyof typeof SETTINGS)[];

/** Stage 3b: the money rules (each required, no default). */
export const STAGE3B_REQUIRED_SETTING_KEYS = [
  'payments.backdate', 'payments.upiVpa', 'servicing.topUp', 'servicing.renewal.scheme', 'servicing.renewal.oldLoanClosingRules',
  'servicing.renewal.renewalDayInterest', 'servicing.openingCorrection', 'closing.roundingTolerancePaise', 'purchase.deductions', 'purchase.shortfall', 'purchase.deductionAccounting', 'purchase.rateBasis', 'ledger.interestRecognition',
] as const satisfies readonly (keyof typeof SETTINGS)[];
/**
 * Stage 5: every takeover / takeover-funding money or business rule (each required, no default; spec §7). The TAKEOVER
 * and TAKEOVER_FUNDING entries of documents.checklists are required too (no entry → payout refused; checked by B).
 */
export const STAGE5_REQUIRED_SETTING_KEYS = [
  'takeover.lenderTypes', 'takeover.eligibility', 'takeover.approvalLimits', 'takeover.moneyLimits', 'takeover.branchCashAllowed', 'takeover.loanTerms',
  'takeover.estimate', 'takeover.shortfall', 'takeover.fee', 'takeover.gapDaysInterest', 'takeover.lenderCharges', 'takeover.overpayTolerance',
  'takeover.paymentModes', 'takeover.collection', 'takeover.transitSafety', 'takeover.collectionTolerance', 'takeover.escalation', 'takeover.backOut',
  'takeover.lossApproval', 'takeover.aiReadReceipts', 'takeover.referralCommission',
  'takeoverFunding.enabled', 'takeoverFunding.charge', 'takeoverFunding.chargePayer', 'takeoverFunding.commitment', 'takeoverFunding.lateHandling',
] as const satisfies readonly (keyof typeof SETTINGS)[];
/** Stage 5: DigitalVetri defaults (seeded through def — editable, move no money). */
export const STAGE5_DV_SETTING_KEYS = ['takeover.operations', 'takeover.lists', 'takeoverFunding.alerts'] as const satisfies readonly (keyof typeof SETTINGS)[];
/** Stage 5: the checklist request types that must exist in documents.checklists before a lender payout (SL 5#6). */
export const STAGE5_REQUIRED_CHECKLISTS = ['TAKEOVER', 'TAKEOVER_FUNDING'] as const;
/** Stage 6: the collection and live-gold-value rules (each required, no default; spec §7). Grows with each Stage 6 part. */
export const STAGE6_REQUIRED_SETTING_KEYS = ['ltv.bands', 'risk.ltvBasis', 'risk.ltvScope', 'waivers.limits', 'waivers.approvals', 'marginCall.trigger', 'marginCall.cure', 'marginCall.terms', 'recovery.process', 'recovery.opening', 'recovery.noticeDelivery', 'recovery.valuation', 'recovery.saleApproval', 'recovery.saleRules', 'recovery.proceedsOrder', 'recovery.afterSale'] as const satisfies readonly (keyof typeof SETTINGS)[];
/** Stage 7: funding, treasury and profit rules (each required, no default; spec §7). Grows with each Stage 7 part. */
export const STAGE7_REQUIRED_SETTING_KEYS = [
  'pledging.enabled', 'ipm.approvals', 'pledging.consentRule', 'pledging.capVsCustomerDues', 'pledging.approvalLimits', 'pledging.carriers',
  'pledging.moneyRoute', 'pledging.accounting', 'pledging.closingReturn',
  'investors.eligibility', 'investments.terms', 'investments.rates', 'investments.approvalLimits', 'investments.payoutApproval', 'investments.signer',
  'investments.withdrawal', 'investments.maturity', 'investments.onDeath', 'investments.openingInterestFrom', 'investments.loanAgainst', 'funding.cashAllowed', 'tds.investor',
  'funding.reserves', 'funding.checkScope', 'funding.ownCapital',
  'profit.staffCost', 'profit.expectedLossTable',
] as const satisfies readonly (keyof typeof SETTINGS)[];
/** Stage 8: required settings (accounts, daily close and compliance). */
export const STAGE8_REQUIRED_SETTING_KEYS = ['payments.checkerThresholds', 'cash.differences', 'expenses.approvals', 'accounts.adjustmentApprovals', 'tds.payments', 'kyc.refresh', 'tally.export'] as const satisfies readonly (keyof typeof SETTINGS)[];
export const STAGE9_REQUIRED_SETTING_KEYS = ['staff.asBorrowers', 'hr.workingTime', 'hr.lateRules', 'hr.leaveTypes', 'payroll.components', 'payroll.dayPay', 'payroll.statutory', 'incentives.rules', 'staffLoans.limits', 'expenses.claims', 'kyc.mismatchAction', 'ai.riskSignals', 'ai.jewelMismatchAction', 'ai.morningBrief.recipients', 'onlinePayments.links', 'onlinePayments.refunds', 'whatsapp.consent', 'whatsapp.routing'] as const satisfies readonly (keyof typeof SETTINGS)[];
/** Stage 6: DigitalVetri defaults (seeded through def — editable, move no money). */
export const STAGE6_DV_SETTING_KEYS = ['risk.operations', 'collection.list', 'collection.outcomes', 'collection.promises', 'reminders.schedule', 'waivers.validityDays', 'marginCall.noticeApproval'] as const satisfies readonly (keyof typeof SETTINGS)[];
/** Stage 3b: operational placeholders (defaults until MMGC sets them; listed in the contract report). */
export const STAGE3B_PLACEHOLDER_SETTING_KEYS = [
  'servicing.renewalOfferDaysBeforeMaturity', 'servicing.topUpListMinPaise', 'vehicles.insuranceReminderDays', 'policies.dailyReportTime',
] as const satisfies readonly (keyof typeof SETTINGS)[];

export type SettingKey = keyof typeof SETTINGS;
/** The saved value; `null` only for a required setting an MD has not saved yet. */
export type SettingValue<K extends SettingKey> = z.output<(typeof SETTINGS)[K]['schema']> | (typeof SETTINGS)[K]['default'];
export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];
export type RequiredSettingKey = { [K in SettingKey]: (typeof SETTINGS)[K]['required'] extends true ? K : never }[SettingKey];
/** Settings with no default (see `required`). */
export const REQUIRED_SETTING_KEYS = SETTING_KEYS.filter((k) => SETTINGS[k].required) as RequiredSettingKey[];

export function isSettingKey(key: unknown): key is SettingKey {
  return typeof key === 'string' && Object.hasOwn(SETTINGS, key);
}

/** The one place the registry's per-key schema union is narrowed to a typed schema. */
export function settingSchema<K extends SettingKey>(key: K): z.ZodType<SettingValue<K>> {
  return SETTINGS[key].schema as unknown as z.ZodType<SettingValue<K>>;
}

export function parseSettingValue<K extends SettingKey>(key: K, value: unknown): SettingValue<K> {
  return parseInput(settingSchema(key), value);
}
