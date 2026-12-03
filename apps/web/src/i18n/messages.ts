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
import insurance from '../../messages/en/insurance.json';
import lockers from '../../messages/en/lockers.json';
import transit from '../../messages/en/transit.json';

/** English messages, merged by namespace. Owners — Stage 1 / T0: common, errors, nav, roles, departments, loanTypes,
 * auth, account, home, search, staff, org, settings, schemes, goldRates, audit. Stage 2: aadhaar (T1), customers +
 * registration (T2), documents (T3), customer360 + relationships (T4), import (T5), security (T6). Stage 3a: interest (A),
 * appraisal (B), workflow (C), payout + ledger (D), pdf (E), goldLoan (F). Stage 4: custody (A; its actionItems block is the
 * contract's), lockers + audits (B), field + transit (C), insurance (D; actionItems block is the contract's) + goldPosition (D). */
export const messages = {
  common, errors, nav, roles, departments, loanTypes, auth, account, home, search, staff, org, settings, schemes, goldRates, audit,
  aadhaar, customers, registration, documents, customer360, relationships, import: importNs, security,
  interest, appraisal, workflow, payout, ledger, pdf, goldLoan,
  custody, lockers, audits, field, transit, insurance, goldPosition,
};

export type Messages = typeof messages;
export const NAMESPACES = Object.keys(messages) as (keyof Messages)[];
