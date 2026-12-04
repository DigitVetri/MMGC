import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { TEMPLATE_PLACEHOLDERS, listConcerns, listSettings, type SettingKey, type SettingValue } from '@mmgc/platform';
import { Card, CardBody, CardHeader, PageHeader, buttonClass } from '@mmgc/ui';
import { FUNDING_CHECK_ALWAYS, REQUEST_TYPES } from '@mmgc/domain';
import { REQUEST_TYPE_REGISTRY } from '@mmgc/workflow';
import { getDb } from '@/server/db';
import { requireUser } from '@/server/session';
import {
  ApprovalLimitsForm, CashLimitsForm, CompanyForm, CustomerLimitsForm, DefaultLanguageForm, FlaggedLoanPolicyForm, ImportRetentionForm,
  LoanSeriesForm, LtvBandsForm, PuritiesForm, RiskBasisForm, RiskOperationsForm, RiskScopeForm, CollectionListForm, CollectionOutcomesForm, CollectionPromisesForm, RemindersScheduleForm, WaiverApprovalsForm, PledgingEnabledForm, IpmApprovalsForm, PledgeAccountingForm, PledgeApprovalLimitsForm, PledgeCapForm, PledgeCarriersForm, PledgeClosingReturnForm, PledgeConsentForm, PledgeMoneyRouteForm, PledgeRemindersForm, PledgeOperationsForm, OptimiserRulesForm, InvestorsEligibilityForm, InvestmentTermsForm, InvestmentRatesForm, InvestmentApprovalForm, InvestmentPayoutApprovalForm, FundingCashForm, InvestmentSignerForm, InvestmentWithdrawalForm, InvestmentMaturityForm, InvestmentOnDeathForm, OpeningInterestFromForm, LoanAgainstForm, TdsInvestorForm, InvestmentNoticesForm, FundingReservesForm, FundingCheckScopeForm, FundingOwnCapitalForm, ProfitStaffCostForm, ProfitLossTableForm, PaymentsCheckerForm, CashDifferencesForm, ExpensesApprovalsForm, AdjustmentApprovalsForm, TdsPaymentsForm, ComplianceFlagRulesForm, KycRefreshForm, TallyExportForm, StaffAsBorrowersForm, HrRevealLimitForm, WorkingTimeForm, LateRulesForm, LeaveTypesForm, PayrollComponentsForm, PayrollDayPayForm, PayrollStatutoryForm, IncentiveRulesForm, StaffAdvanceLimitsForm, ExpenseClaimRulesForm, KycMismatchActionForm, RiskSignalsForm, RiskSignalRulesForm, JewelMismatchActionForm, PhotoMatchForm, BriefRecipientsForm, AskLimitForm, PaymentLinkRulesForm, RefundRulesForm, WhatsappConsentForm, WhatsappRulesForm, WhatsappRoutingForm, WaiverLimitsForm, WaiverValidityForm, MarginCallCureForm, MarginCallNoticeApprovalForm, MarginCallTermsForm, MarginCallTriggerForm, RecoveryNoticeDeliveryForm, RecoveryOpeningForm, RecoveryProcessForm, RecoveryValuationForm as RecoveryValuationSettingForm, RecoverySaleApprovalForm, RecoverySaleRulesForm, RecoveryProceedsOrderForm, RecoveryAfterSaleForm, SlaForm, TemplatesForm, UploaderMayVerifyForm,
} from './settings-forms';
import { CustodyAuditSettings } from './custody/audit-settings';
import { CustodyHandoverSettings } from './custody/handover-settings';
import { CustodyTransitSettings } from './custody/transit-settings';
import { InsuranceSettings } from './custody/insurance-settings';
import { TakeoverCollectionConversionSettings } from './takeovers/collection-conversion-settings';
import { TakeoverFundingSettings } from './takeovers/funding-settings';
import { TakeoverLendersReceiptsSettings } from './takeovers/lenders-receipts-settings';
import { TakeoverPayoutsEscalationSettings } from './takeovers/payouts-escalation-settings';
import { ProvisionalRules } from './servicing/provisional-rules';
import { EmiSettings } from './servicing/emi-settings';
import { PaymentsSettings } from './servicing/payments-settings';
import { PoliciesSettings } from './servicing/policies-settings';
import { PurchaseSettings } from './servicing/purchase-settings';
import { TopUpRenewalSettings } from './servicing/topup-renewal-settings';
import { ClosingSettings } from './servicing/closing-settings';

export default async function SettingsPage() {
  await requireUser({ permission: 'settings.manage' });
  const t = await getTranslations('settings');
  const td = await getTranslations('documents.checklistSettings');
  const tcol = await getTranslations('collection.settings');
  const trem = await getTranslations('reminders.settings');
  const twv = await getTranslations('waivers.settings');
  const tfu = await getTranslations('funding.settings');
  const tiv = await getTranslations('investors.settings');
  const ttr = await getTranslations('settings.treasury');
  const tpr = await getTranslations('settings.profit');
  const tpd = await getTranslations('settings.paymentsDesk');
  const trt = await getTranslations('workflow.requestTypes');
  const tmc = await getTranslations('marginCalls.settings');
  const trc = await getTranslations('recovery.settings');
  const db = getDb();
  const [list, concerns] = await Promise.all([listSettings(db), listConcerns(db, { activeOnly: true })]);
  const get = <K extends SettingKey>(key: K) => {
    const row = list.find((r) => r.key === key)!;
    return {
      value: row.value as SettingValue<K>,
      meta: { version: row.version, updatedBy: row.updatedBy, updatedAt: row.updatedAt?.toISOString() ?? null },
    };
  };
  const isSet = (key: SettingKey) => list.find((r) => r.key === key)?.value != null;
  const section = (title: string, desc: string, form: React.ReactNode) => (
    <Card>
      <CardHeader title={title} />
      <CardBody className="space-y-4">
        <p className="text-sm text-muted">{desc}</p>
        {form}
      </CardBody>
    </Card>
  );
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {section(t('ltv.title'), t('ltv.desc'), <LtvBandsForm {...get('ltv.bands')} />)}
      <div id="risk" className="space-y-6">
        {section(t('risk.basisTitle'), t('risk.basisDesc'), <RiskBasisForm {...get('risk.ltvBasis')} />)}
        {section(t('risk.scopeTitle'), t('risk.scopeDesc'), <RiskScopeForm {...get('risk.ltvScope')} />)}
        {section(t('risk.opsTitle'), t('risk.opsDesc'), <RiskOperationsForm {...get('risk.operations')} />)}
        {section(tcol('title'), tcol('desc'), <CollectionListForm {...get('collection.list')} />)}
        {section(tcol('promises.title'), tcol('promises.desc'), <CollectionPromisesForm {...get('collection.promises')} />)}
        {section(tcol('outcomes.title'), tcol('outcomes.desc'), <CollectionOutcomesForm {...get('collection.outcomes')} />)}
        {section(trem('title'), trem('desc'), <RemindersScheduleForm {...get('reminders.schedule')} />)}
      </div>
      <div id="margin-calls" className="space-y-6">
        {section(tmc('title'), tmc('desc'), <><MarginCallTriggerForm {...get('marginCall.trigger')} /><MarginCallCureForm {...get('marginCall.cure')} /><MarginCallTermsForm {...get('marginCall.terms')} /><MarginCallNoticeApprovalForm {...get('marginCall.noticeApproval')} /></>)}
      </div>
      <div id="recovery" className="space-y-6">
        {section(trc('title'), trc('desc'), <><RecoveryProcessForm {...get('recovery.process')} /><RecoveryOpeningForm {...get('recovery.opening')} /><RecoveryNoticeDeliveryForm {...get('recovery.noticeDelivery')} /><RecoveryValuationSettingForm {...get('recovery.valuation')} /><RecoverySaleApprovalForm {...get('recovery.saleApproval')} /><RecoverySaleRulesForm {...get('recovery.saleRules')} /><RecoveryProceedsOrderForm {...get('recovery.proceedsOrder')} /><RecoveryAfterSaleForm {...get('recovery.afterSale')} /></>)}
      </div>
      <div id="funding" className="space-y-6">
        {section(tfu('title'), tfu('desc'), <><PledgingEnabledForm {...get('pledging.enabled')} /><IpmApprovalsForm {...get('ipm.approvals')} /></>)}
        {section(tfu('pledgeRules'), tfu('desc'), (
          <>
            <PledgeConsentForm {...get('pledging.consentRule')} /><PledgeCapForm {...get('pledging.capVsCustomerDues')} />
            <PledgeApprovalLimitsForm {...get('pledging.approvalLimits')} /><PledgeCarriersForm {...get('pledging.carriers')} />
            <PledgeMoneyRouteForm {...get('pledging.moneyRoute')} /><PledgeAccountingForm {...get('pledging.accounting')} /><PledgeClosingReturnForm {...get('pledging.closingReturn')} />
            <PledgeRemindersForm {...get('pledging.reminders')} /><PledgeOperationsForm {...get('pledging.operations')} /><OptimiserRulesForm {...get('optimiser.rules')} />
          </>
        ))}
      </div>
      <div id="investors" className="space-y-6">
        {section(tiv('title'), tiv('desc'), (
          <>
            <InvestorsEligibilityForm {...get('investors.eligibility')} /><InvestmentTermsForm {...get('investments.terms')} /><InvestmentRatesForm {...get('investments.rates')} />
            <InvestmentApprovalForm {...get('investments.approvalLimits')} /><FundingCashForm {...get('funding.cashAllowed')} /><TdsInvestorForm {...get('tds.investor')} />
            <InvestmentPayoutApprovalForm {...get('investments.payoutApproval')} /><InvestmentSignerForm {...get('investments.signer')} /><InvestmentWithdrawalForm {...get('investments.withdrawal')} />
            <InvestmentMaturityForm {...get('investments.maturity')} /><InvestmentOnDeathForm {...get('investments.onDeath')} /><OpeningInterestFromForm {...get('investments.openingInterestFrom')} />
            <LoanAgainstForm {...get('investments.loanAgainst')} /><InvestmentNoticesForm {...get('investments.notices')} />
          </>
        ))}
        {section(ttr('title'), ttr('desc'), (
          <>
            <FundingReservesForm {...get('funding.reserves')} /><FundingOwnCapitalForm {...get('funding.ownCapital')} />
            <FundingCheckScopeForm {...get('funding.checkScope')} types={REQUEST_TYPES.filter((c) => (REQUEST_TYPE_REGISTRY[c].payoutPurpose !== null || c === 'INVESTOR_PAYOUT_RUN') && !(FUNDING_CHECK_ALWAYS as readonly string[]).includes(c)).map((c) => ({ code: c, label: trt(c as never) }))} />
          </>
        ))}
        {section(tpr('title'), tpr('desc'), (
          <>
            <ProfitStaffCostForm {...get('profit.staffCost')} />
            <ProfitLossTableForm {...get('profit.expectedLossTable')} bandLabels={(get('ltv.bands').value as { labels?: string[] } | null)?.labels ?? []} />
          </>
        ))}
        {section(tpd('title'), tpd('desc'), (
          <>
            <PaymentsCheckerForm {...get('payments.checkerThresholds')} />
            <CashDifferencesForm {...get('cash.differences')} />
            <ExpensesApprovalsForm {...get('expenses.approvals')} />
            <AdjustmentApprovalsForm {...get('accounts.adjustmentApprovals')} />
            <TdsPaymentsForm {...get('tds.payments')} />
            <ComplianceFlagRulesForm {...get('compliance.flagRules')} />
            <KycRefreshForm {...get('kyc.refresh')} />
            <TallyExportForm {...get('tally.export')} />
            <StaffAsBorrowersForm {...get('staff.asBorrowers')} />
            <HrRevealLimitForm {...get('hr.revealLimit')} />
            <WorkingTimeForm {...get('hr.workingTime')} />
            <LateRulesForm {...get('hr.lateRules')} />
            <LeaveTypesForm {...get('hr.leaveTypes')} />
            <PayrollComponentsForm {...get('payroll.components')} />
            <PayrollDayPayForm {...get('payroll.dayPay')} />
            <PayrollStatutoryForm {...get('payroll.statutory')} />
            <IncentiveRulesForm {...get('incentives.rules')} />
            <StaffAdvanceLimitsForm {...get('staffLoans.limits')} />
            <ExpenseClaimRulesForm {...get('expenses.claims')} />
            <KycMismatchActionForm {...get('kyc.mismatchAction')} />
            <RiskSignalsForm {...get('ai.riskSignals')} />
            <RiskSignalRulesForm {...get('ai.riskSignalRules')} />
            <JewelMismatchActionForm {...get('ai.jewelMismatchAction')} />
            <PhotoMatchForm {...get('ai.photoMatch')} />
            <BriefRecipientsForm {...get('ai.morningBrief.recipients')} />
            <AskLimitForm {...get('ai.ask')} />
            <PaymentLinkRulesForm {...get('onlinePayments.links')} />
            <RefundRulesForm {...get('onlinePayments.refunds')} />
            <WhatsappConsentForm {...get('whatsapp.consent')} />
            <WhatsappRulesForm {...get('whatsapp.rules')} />
            <WhatsappRoutingForm {...get('whatsapp.routing')} />
          </>
        ))}
      </div>
      <div id="waivers" className="space-y-6">
        {section(twv('title'), twv('intro'), <><WaiverLimitsForm {...get('waivers.limits')} /><WaiverApprovalsForm {...get('waivers.approvals')} /><WaiverValidityForm {...get('waivers.validityDays')} /></>)}
      </div>
      {section(t('approval.title'), t('approval.desc'), <ApprovalLimitsForm {...get('approval.limits')} />)}
      {section(t('cash.title'), t('cash.desc'), <CashLimitsForm {...get('cash.limits')} />)}
      {section(t('purities.title'), t('purities.desc'), <PuritiesForm {...get('gold.purities')} />)}
      {section(t('series.title'), t('series.desc'), <LoanSeriesForm {...get('loan.series')} concernCodes={concerns.map((c) => c.code)} />)}
      {section(t('templates.title'), t('templates.desc'), <TemplatesForm {...get('whatsapp.templates')} placeholders={TEMPLATE_PLACEHOLDERS} />)}
      {section(t('sla.title'), t('sla.desc'), <SlaForm {...get('sla.hours')} />)}
      {section(t('flaggedLoans.title'), t('flaggedLoans.desc'), <FlaggedLoanPolicyForm {...get('customers.flaggedLoanPolicy')} />)}
      {section(t('limits.title'), t('limits.desc'), <CustomerLimitsForm {...get('customers.limits')} />)}
      {section(t('selfVerify.title'), t('selfVerify.desc'), <UploaderMayVerifyForm {...get('documents.uploaderMayVerify')} />)}
      {section(t('language.title'), t('language.desc'), <DefaultLanguageForm {...get('customers.defaultLanguage')} />)}
      {section(t('importRetention.title'), t('importRetention.desc'), <ImportRetentionForm {...get('imports.rowDataRetentionDays')} />)}
      {section(t('company.title'), t('company.desc'), <CompanyForm {...get('company')} />)}
      {/* Stage 3a: settings that live with their screens (each required with no default until an MD chooses). */}
      {section(t('lending.appraisalTitle'), t('lending.appraisalDesc'), (
        <Link href="/appraisals/settings" className={buttonClass('secondary')}>{t('lending.appraisalLink')}</Link>
      ))}
      {section(t('lending.escalationTitle'), t('lending.escalationDesc'), (
        <Link href="/admin/workflow#escalation" className={buttonClass('secondary')}>{t('lending.escalationLink')}</Link>
      ))}
      {/* Stage 4: the Custody section — one slot per track (A hand-overs, B audits, C transit, D insurance). */}
      {section(t('custody.title'), t('custody.desc'), (
        <div className="space-y-6">
          <CustodyHandoverSettings isSet={isSet} />
          <CustodyAuditSettings isSet={isSet} />
          <CustodyTransitSettings isSet={isSet} />
          <InsuranceSettings isSet={isSet} />
        </div>
      ))}
      {/* Stage 5: the Takeovers section — one slot per track (A lenders + receipts, B payouts + escalation, C collection +
          conversion, D funding). Each required key refuses its feature until an MD sets it (takeover.settingsMissing). */}
      <div id="takeovers">
        {section(t('takeovers.title'), t('takeovers.desc'), (
          <div className="space-y-6">
            <TakeoverLendersReceiptsSettings isSet={(k) => isSet(k as SettingKey)} />
            <TakeoverPayoutsEscalationSettings isSet={(k) => isSet(k as SettingKey)} />
            <TakeoverCollectionConversionSettings isSet={(k) => isSet(k as SettingKey)} />
            <TakeoverFundingSettings isSet={(k) => isSet(k as SettingKey)} />
          </div>
        ))}
      </div>
      {/* Stage 3b: one slot per track with settings (A payments, B top-up + renewal, D purchase, E EMI, F policies; C: the closing rounding tolerance (H); 1.4 is a provisional rule, below). */}
      {section(t('servicing.title'), t('servicing.desc'), (
        <div className="space-y-6">
          <PaymentsSettings isSet={isSet} />
          <TopUpRenewalSettings isSet={isSet} />
          <ClosingSettings isSet={isSet} />
          <PurchaseSettings isSet={isSet} />
          <EmiSettings isSet={isSet} />
          <PoliciesSettings isSet={isSet} />
          {/* The provisional servicing rules (product owner's answers of 1 Dec 2026, waiting for MMGC), read-only (no setting rows). */}
          <ProvisionalRules />
        </div>
      ))}
      {/* Checklists have their own editor (one card per request type), owned by the documents module. */}
      {section(td('title'), td('subtitle'), (
        <Link href="/admin/document-checklists" className={buttonClass('secondary')}>{td('link')}</Link>
      ))}
    </div>
  );
}
