/*
 * Messages are split per namespace (messages/en/<namespace>.json) so each Stage 2 track owns its own file.
 * To add a namespace: create the file and add one import + one entry below.
 */
import account from '../../messages/en/account.json';
import appraisal from '../../messages/en/appraisal.json';
import aadhaar from '../../messages/en/aadhaar.json';
import audit from '../../messages/en/audit.json';
import auth from '../../messages/en/auth.json';
import common from '../../messages/en/common.json';
import customer360 from '../../messages/en/customer360.json';
import customers from '../../messages/en/customers.json';
import departments from '../../messages/en/departments.json';
import documents from '../../messages/en/documents.json';
import errors from '../../messages/en/errors.json';
import goldLoan from '../../messages/en/goldLoan.json';
import goldRates from '../../messages/en/goldRates.json';
import home from '../../messages/en/home.json';
import importNs from '../../messages/en/import.json';
import interest from '../../messages/en/interest.json';
import ledger from '../../messages/en/ledger.json';
import loanTypes from '../../messages/en/loanTypes.json';
import nav from '../../messages/en/nav.json';
import org from '../../messages/en/org.json';
import payout from '../../messages/en/payout.json';
import pdf from '../../messages/en/pdf.json';
import registration from '../../messages/en/registration.json';
import relationships from '../../messages/en/relationships.json';
import roles from '../../messages/en/roles.json';
import schemes from '../../messages/en/schemes.json';
import search from '../../messages/en/search.json';
import security from '../../messages/en/security.json';
import settings from '../../messages/en/settings.json';
import staff from '../../messages/en/staff.json';
import workflow from '../../messages/en/workflow.json';
// Stage 4 (gold custody)
import audits from '../../messages/en/audits.json';
import custody from '../../messages/en/custody.json';
import field from '../../messages/en/field.json';
import goldPosition from '../../messages/en/goldPosition.json';
// Stage 5 (takeovers)
import lenders from '../../messages/en/lenders.json';
import moneyAtRisk from '../../messages/en/moneyAtRisk.json';
import takeover from '../../messages/en/takeover.json';
import takeoverConversion from '../../messages/en/takeoverConversion.json';
import takeoverFunding from '../../messages/en/takeoverFunding.json';
import takeoverPayouts from '../../messages/en/takeoverPayouts.json';
import takeoverReports from '../../messages/en/takeoverReports.json';
import takeovers from '../../messages/en/takeovers.json';
import insurance from '../../messages/en/insurance.json';
import lockers from '../../messages/en/lockers.json';
import transit from '../../messages/en/transit.json';
// Stage 3b (servicing, purchase, EMI loans, policies)
import closing from '../../messages/en/closing.json';
import emi from '../../messages/en/emi.json';
import importedLoans from '../../messages/en/importedLoans.json';
import partRelease from '../../messages/en/partRelease.json';
import payments from '../../messages/en/payments.json';
import policies from '../../messages/en/policies.json';
import purchase from '../../messages/en/purchase.json';
import renewal from '../../messages/en/renewal.json';
import topUp from '../../messages/en/topUp.json';
import vehicles from '../../messages/en/vehicles.json';
// Stage 6 (collection & live gold value)
import risk from '../../messages/en/risk.json';
import dashboard from '../../messages/en/dashboard.json';
import collection from '../../messages/en/collection.json';
import reminders from '../../messages/en/reminders.json';
import waivers from '../../messages/en/waivers.json';
import marginCalls from '../../messages/en/marginCalls.json';
import recovery from '../../messages/en/recovery.json';
import funding from '../../messages/en/funding.json';
import investors from '../../messages/en/investors.json';
import profit from '../../messages/en/profit.json';
import bank from '../../messages/en/bank.json';
import close from '../../messages/en/close.json';
import expenses from '../../messages/en/expenses.json';
import compliance from '../../messages/en/compliance.json';
import hr from '../../messages/en/hr.json';
import ai from '../../messages/en/ai.json';
import online from '../../messages/en/online.json';
import whatsapp from '../../messages/en/whatsapp.json';

/** English messages, merged by namespace. Owners — Stage 1 / T0: common, errors, nav, roles, departments, loanTypes,
 * auth, account, home, search, staff, org, settings, schemes, goldRates, audit. Stage 2: aadhaar (T1), customers +
 * registration (T2), documents (T3), customer360 + relationships (T4), import (T5), security (T6). Stage 3a: interest (A),
 * appraisal (B), workflow (C), payout + ledger (D), pdf (E), goldLoan (F). Stage 4: custody (A; its actionItems block is the
 * contract's), lockers + audits (B), field + transit (C), insurance (D; actionItems block is the contract's) + goldPosition (D).
 * Stage 3b (actionItems blocks are the contract's): payments + importedLoans (A), topUp + renewal (B), partRelease + closing
 * (C), purchase (D), emi + vehicles (E), policies (F). Stage 5: takeover (contract: actionItems only), takeovers + lenders (A;
 * lenders' actionItems block is the contract's), takeoverPayouts + moneyAtRisk (B), takeoverConversion (C), takeoverFunding (D),
 * takeoverReports (E); ledger.actionItems.bankAccountUnavailable (contract). Stage 6: risk + dashboard (A), collection (B). */
export const messages = {
  common, errors, nav, roles, departments, loanTypes, auth, account, home, search, staff, org, settings, schemes, goldRates, audit,
  aadhaar, customers, registration, documents, customer360, relationships, import: importNs, security,
  interest, appraisal, workflow, payout, ledger, pdf, goldLoan,
  custody, lockers, audits, field, transit, insurance, goldPosition,
  payments, importedLoans, topUp, renewal, partRelease, closing, purchase, emi, vehicles, policies,
  takeover, takeovers, lenders, takeoverPayouts, moneyAtRisk, takeoverConversion, takeoverFunding, takeoverReports,
  risk, dashboard, collection, reminders, waivers, marginCalls, recovery, funding, investors, profit, bank, close, expenses, compliance, hr, ai, online, whatsapp,
};

export type Messages = typeof messages;
export const NAMESPACES = Object.keys(messages) as (keyof Messages)[];
