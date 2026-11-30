-- Stage 3a final review fixes (FIXER 1: money + security; FIXER 2 adds its DDL here through FIXER 1). Each change and why:
-- (1) documents_one_generated_per_loan — security m5: one current generated PDF per (loan, kind) at the database, not only
--     under generateLoanDocuments' advisory lock.
-- (2) payouts_reference_once — money M-3: one bank / UPI transfer (UTR / UPI reference, case-insensitive) evidences at
--     most one live payout.
-- (2b) ledger_transactions_one_opening_per_source — money I-2: one opening-balance posting per loan event, whether or not
--     it was reversed (the service checks it too; a corrected figure is a new event).
-- (3) payouts_proof_by_preparer — money I-1 (PDF §13.1 "prepared by one Accounts Executive and checked by another"): the
--     payment proof on a payout is always one its PREPARER uploaded, and never one the checker uploaded.
-- (4) payouts_accounts_check — money M-4: a CASH payout comes from the cash account of the payout's own branch.
-- (5) loans_native_scheme — money M-2: also refuses an "early v2" scheme config (a v2 row missing a rule that
--     parseStoredSchemeConfig would have to assume), as the service does.
-- (6) loans_booked_terms_frozen — money M-2: once a NATIVE loan's DISBURSAL exists, its concern, scheme (id + version),
--     principal, loan date, appraisal and pinned agreement version never change (corrections are new events, 3b).
-- (7) kyc_kind UPI_ID, kyc_secrets.upi_handle, payouts.beneficiary_upi_secret_id — decision Q5 (30 Nov 2026): a UPI payout
--     goes only to the customer's own UPI id, saved in the KYC vault like a bank account (several allowed; the one-current
--     AADHAAR / PAN rule is listed positively). The typed payouts.beneficiary_upi text is dropped. payouts_accounts_check
--     (4) checks, when a payout is inserted or its mode / beneficiary / customer / branch changes, that the UPI id is a
--     current UPI id of the payout's customer; the re-check at the payout check is the service's (checkPayout), as for
--     bank accounts. New-enum comparisons use ::text (a value added in this migration cannot be cast here).
-- (8) approvals_payout_not_approver — process review M5: whoever checked or approved the request (the check / approval
--     steps of the latest round that has them, as workflow approvalRoundDeciders) never prepares or checks its payout.
-- NO BACKFILL (re-check N-2): 0019 needs a database with no Stage 3a payouts, opening-balance postings or test loans —
--     reset dev / staging / E2E databases. Production holds no Stage 3a rows yet.
ALTER TYPE "public"."kyc_kind" ADD VALUE 'UPI_ID';--> statement-breakpoint
ALTER TABLE "kyc_secrets" DROP CONSTRAINT "kyc_secrets_last4";--> statement-breakpoint
DROP INDEX "kyc_secrets_one_current";--> statement-breakpoint
ALTER TABLE "kyc_secrets" ADD COLUMN "upi_handle" text;--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN "beneficiary_upi_secret_id" uuid;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_beneficiary_upi_secret_id_kyc_secrets_id_fk" FOREIGN KEY ("beneficiary_upi_secret_id") REFERENCES "public"."kyc_secrets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "documents_one_generated_per_loan" ON "documents" USING btree ("loan_id","type") WHERE "documents"."superseded_at" IS NULL AND "documents"."type" IN ('LOAN_AGREEMENT', 'APPRAISAL_SLIP', 'PAYOUT_RECEIPT');--> statement-breakpoint
CREATE UNIQUE INDEX "payouts_reference_once" ON "payouts" USING btree (upper("reference")) WHERE "payouts"."mode" <> 'CASH' AND "payouts"."status" <> 'CANCELLED';--> statement-breakpoint
CREATE UNIQUE INDEX "kyc_secrets_one_current" ON "kyc_secrets" USING btree ("customer_id","kind") WHERE "kyc_secrets"."superseded_at" IS NULL AND "kyc_secrets"."kind" IN ('AADHAAR', 'PAN');--> statement-breakpoint
ALTER TABLE "kyc_secrets" ADD CONSTRAINT "kyc_secrets_upi_handle" CHECK (("kyc_secrets"."kind"::text = 'UPI_ID') = ("kyc_secrets"."upi_handle" IS NOT NULL)
      AND ("kyc_secrets"."upi_handle" IS NULL OR "kyc_secrets"."upi_handle" ~ '^[a-z][a-z0-9]{1,63}$'));--> statement-breakpoint
ALTER TABLE "kyc_secrets" ADD CONSTRAINT "kyc_secrets_last4" CHECK (("kyc_secrets"."kind"::text = 'PAN' AND "kyc_secrets"."last4" ~ '^[0-9]{3}[A-Z]$')
      OR ("kyc_secrets"."kind"::text = 'UPI_ID' AND "kyc_secrets"."last4" ~ '^[a-z0-9._-]{1,4}$')
      OR ("kyc_secrets"."kind"::text NOT IN ('PAN', 'UPI_ID') AND "kyc_secrets"."last4" ~ '^[0-9]{4}$'));--> statement-breakpoint
ALTER TABLE "payouts" DROP CONSTRAINT "payouts_beneficiary_upi";--> statement-breakpoint
ALTER TABLE "payouts" DROP COLUMN "beneficiary_upi";--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_beneficiary_upi" CHECK (("payouts"."mode" = 'UPI') = ("payouts"."beneficiary_upi_secret_id" IS NOT NULL));--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_transactions_one_opening_per_source" ON "ledger_transactions" USING btree ("source_type","source_id") WHERE "ledger_transactions"."kind" = 'OPENING_BALANCE';--> statement-breakpoint
-- (3) The proof is the preparer's evidence; the checker only checks it.
CREATE FUNCTION payouts_proof_by_preparer() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  uploader uuid;
BEGIN
  IF NEW.proof_document_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT uploaded_by INTO uploader FROM documents WHERE id = NEW.proof_document_id;
  IF uploader IS DISTINCT FROM NEW.prepared_by OR uploader = NEW.checked_by THEN
    RAISE EXCEPTION 'payouts: the payment proof must be uploaded by the person who prepared the payout, never by its checker' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payouts_proof_by_preparer BEFORE INSERT OR UPDATE OF proof_document_id, status, checked_by, prepared_by ON payouts
  FOR EACH ROW EXECUTE FUNCTION payouts_proof_by_preparer();
--> statement-breakpoint
-- (4) As 0017, plus: a CASH payout's cash account belongs to the payout's branch; (7) a UPI payout's UPI id is a current
-- UPI id of the payout's customer.
CREATE OR REPLACE FUNCTION payouts_accounts_check() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  acc record;
  sec record;
BEGIN
  SELECT kind, active, branch_id INTO acc FROM ledger_accounts WHERE id = NEW.source_account_id;
  IF acc.kind IS NULL OR NOT acc.active OR (NEW.mode = 'CASH') <> (acc.kind = 'CASH') OR (NEW.mode <> 'CASH' AND acc.kind <> 'BANK') THEN
    RAISE EXCEPTION 'payouts: a % payout must come from an active % account', NEW.mode, CASE WHEN NEW.mode = 'CASH' THEN 'CASH' ELSE 'BANK' END USING ERRCODE = 'P0001';
  END IF;
  IF NEW.mode = 'CASH' AND acc.branch_id IS DISTINCT FROM NEW.branch_id THEN
    RAISE EXCEPTION 'payouts: a cash payout must come from the cash account of its own branch' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.beneficiary_kyc_secret_id IS NOT NULL THEN
    SELECT kind, customer_id, superseded_at INTO sec FROM kyc_secrets WHERE id = NEW.beneficiary_kyc_secret_id;
    IF sec.kind IS DISTINCT FROM 'BANK_ACCOUNT' OR sec.superseded_at IS NOT NULL OR sec.customer_id IS DISTINCT FROM NEW.customer_id THEN
      RAISE EXCEPTION 'payouts: the beneficiary must be a current bank account of the payout''s customer' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF NEW.beneficiary_upi_secret_id IS NOT NULL THEN
    SELECT kind, customer_id, superseded_at INTO sec FROM kyc_secrets WHERE id = NEW.beneficiary_upi_secret_id;
    IF sec.kind::text IS DISTINCT FROM 'UPI_ID' OR sec.superseded_at IS NOT NULL OR sec.customer_id IS DISTINCT FROM NEW.customer_id THEN
      RAISE EXCEPTION 'payouts: a UPI payout must go to a current UPI id of the payout''s customer' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
DROP TRIGGER payouts_accounts_check ON payouts;
--> statement-breakpoint
CREATE TRIGGER payouts_accounts_check BEFORE INSERT OR UPDATE OF source_account_id, mode, beneficiary_kyc_secret_id, beneficiary_upi_secret_id, customer_id, branch_id ON payouts
  FOR EACH ROW EXECUTE FUNCTION payouts_accounts_check();
--> statement-breakpoint
-- (5) As 0017, plus the "early v2" rows parseStoredSchemeConfig (scheme-v2.ts readEarlyV2) fills with assumed rules.
CREATE OR REPLACE FUNCTION loans_native_scheme() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  cfg jsonb;
  part_month boolean;
BEGIN
  IF NEW.source <> 'NATIVE' THEN
    RETURN NEW;
  END IF;
  SELECT config INTO cfg FROM scheme_versions WHERE scheme_id = NEW.scheme_id AND version = NEW.scheme_version;
  IF cfg IS NULL OR cfg->>'schemaVersion' IS DISTINCT FROM '2' OR cfg ? 'assumed' THEN
    RAISE EXCEPTION 'loans: a new loan needs a scheme version saved with the full interest rules (scheme settings v2)' USING ERRCODE = 'P0001';
  END IF;
  part_month := cfg ? 'partMonthAsFull' AND jsonb_typeof(cfg->'partMonthAsFull') <> 'null';
  IF NOT cfg ? 'dayCount'
     OR (part_month AND NOT cfg ? 'partMonthCharge' AND cfg->>'monthlyToDaily' IS DISTINCT FROM 'CALENDAR_MONTH_THEN_DAILY')
     OR (part_month AND NOT cfg ? 'partMonthAppliesOn')
     OR (cfg->'interestDueCycle'->>'kind' = 'CALENDAR_MONTH_END' AND NOT cfg ? 'firstStubCycle') THEN
    RAISE EXCEPTION 'loans: this scheme version was saved before every interest rule existed; an MD must save the scheme again before lending under it' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- (6) A booked native loan's terms never change (corrections are new events, Stage 3b).
CREATE FUNCTION loans_booked_terms_frozen() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.source = 'NATIVE'
     AND (NEW.source IS DISTINCT FROM OLD.source OR NEW.concern_id IS DISTINCT FROM OLD.concern_id
       OR NEW.scheme_id IS DISTINCT FROM OLD.scheme_id OR NEW.scheme_version IS DISTINCT FROM OLD.scheme_version
       OR NEW.principal_paise IS DISTINCT FROM OLD.principal_paise OR NEW.loan_date IS DISTINCT FROM OLD.loan_date
       OR NEW.appraisal_id IS DISTINCT FROM OLD.appraisal_id OR NEW.agreement_template_id IS DISTINCT FROM OLD.agreement_template_id)
     AND EXISTS (SELECT 1 FROM loan_events WHERE loan_id = OLD.id AND kind = 'DISBURSAL') THEN
    RAISE EXCEPTION 'loans: a booked loan''s concern, scheme, principal, loan date, appraisal and agreement version cannot be changed' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER loans_booked_terms_frozen BEFORE UPDATE ON loans FOR EACH ROW EXECUTE FUNCTION loans_booked_terms_frozen();
--> statement-breakpoint
-- (8) An approver of this request (latest round with check / approval steps) never prepares or checks its payout.
CREATE FUNCTION approvals_payout_not_approver() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.decided_by IS NOT NULL AND NEW.step_kind::text IN ('PAYOUT_PREPARE', 'PAYOUT_CHECK') AND EXISTS (
    SELECT 1 FROM approvals a
    WHERE a.request_id = NEW.request_id AND a.decided_by = NEW.decided_by AND a.step_kind::text IN ('CHECK', 'APPROVE')
      AND a.round = (SELECT max(b.round) FROM approvals b WHERE b.request_id = NEW.request_id AND b.step_kind::text IN ('CHECK', 'APPROVE'))
  ) THEN
    RAISE EXCEPTION 'approvals: whoever checked or approved this request cannot also prepare or check its payout' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER approvals_payout_not_approver BEFORE INSERT ON approvals FOR EACH ROW EXECUTE FUNCTION approvals_payout_not_approver();
