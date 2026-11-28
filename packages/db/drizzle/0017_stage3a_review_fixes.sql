CREATE TYPE "public"."payout_beneficiary_type" AS ENUM('CUSTOMER', 'LENDER', 'INVESTOR', 'OTHER');--> statement-breakpoint
CREATE TYPE "public"."payout_purpose" AS ENUM('LOAN_DISBURSAL', 'TOPUP', 'GOLD_PURCHASE', 'TAKEOVER_LENDER', 'TAKEOVER_FUNDING', 'INVESTOR_PAYOUT', 'REFUND', 'OTHER');--> statement-breakpoint
ALTER TYPE "public"."account_kind" ADD VALUE 'FEE_INCOME';--> statement-breakpoint
ALTER TYPE "public"."account_kind" ADD VALUE 'CUSTOMER_PAYABLE';--> statement-breakpoint
ALTER TYPE "public"."account_kind" ADD VALUE 'ROUNDING';--> statement-breakpoint
ALTER TYPE "public"."account_kind" ADD VALUE 'GST_PAYABLE';--> statement-breakpoint
ALTER TYPE "public"."account_kind" ADD VALUE 'STOCK_GOLD';--> statement-breakpoint
ALTER TABLE "ledger_accounts" DROP CONSTRAINT "ledger_accounts_kind_type";--> statement-breakpoint
ALTER TABLE "payouts" DROP CONSTRAINT "payouts_paid";--> statement-breakpoint
ALTER TABLE "payouts" DROP CONSTRAINT "payouts_beneficiary";--> statement-breakpoint
-- Hand-edited (same final type as the snapshot): rename OPENING in place instead of drizzle-kit's drop/recreate, so
-- existing rows keep their kind.
ALTER TYPE "public"."ledger_txn_kind" RENAME VALUE 'OPENING' TO 'OPENING_BALANCE';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'INTEREST_CHARGE';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'PENAL_CHARGE';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'WAIVER';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'TOPUP';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'PART_RELEASE';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'CLOSURE';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'RENEWAL';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'GOLD_PURCHASE';--> statement-breakpoint
ALTER TABLE "appraisals" ALTER COLUMN "appraiser_staff_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "payouts" ALTER COLUMN "customer_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "appraisals" ADD COLUMN "requested_by" uuid;--> statement-breakpoint
ALTER TABLE "jewels" ADD COLUMN "released_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "jewels" ADD COLUMN "released_by_request_id" uuid;--> statement-breakpoint
ALTER TABLE "approvals" ADD COLUMN "appraiser_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "step_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD COLUMN "created_txid" "xid8" DEFAULT pg_current_xact_id() NOT NULL;--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN "purpose" "payout_purpose" NOT NULL;--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN "beneficiary_type" "payout_beneficiary_type" NOT NULL;--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN "beneficiary_name" text;--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN "beneficiary_upi" text;--> statement-breakpoint
ALTER TABLE "appraisals" ADD CONSTRAINT "appraisals_requested_by_staff_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jewels" ADD CONSTRAINT "jewels_released_by_request_id_requests_id_fk" FOREIGN KEY ("released_by_request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_appraiser_staff_id_staff_id_fk" FOREIGN KEY ("appraiser_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appraisals" ADD CONSTRAINT "appraisals_appraiser" CHECK ("appraisals"."status" = 'DRAFT' OR "appraisals"."appraiser_staff_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "jewels" ADD CONSTRAINT "jewels_released" CHECK (("jewels"."released_at" IS NULL) = ("jewels"."released_by_request_id" IS NULL) AND ("jewels"."released_at" IS NULL OR "jewels"."gold_lot_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_not_appraiser" CHECK ("approvals"."step_kind" NOT IN ('CHECK', 'APPROVE') OR "approvals"."decided_by" IS NULL OR "approvals"."appraiser_staff_id" IS NULL
      OR "approvals"."decided_by" <> "approvals"."appraiser_staff_id");--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_pending_started" CHECK ("requests"."status" <> 'PENDING' OR "requests"."step_started_at" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_kind_type" CHECK ("ledger_accounts"."kind"::text = 'OTHER'
      OR ("ledger_accounts"."kind"::text IN ('CASH', 'BANK', 'LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE', 'STOCK_GOLD') AND "ledger_accounts"."type"::text = 'ASSET')
      OR ("ledger_accounts"."kind"::text IN ('IPM', 'SUSPENSE') AND "ledger_accounts"."type"::text IN ('ASSET', 'LIABILITY'))
      OR ("ledger_accounts"."kind"::text IN ('INTEREST_INCOME', 'PENAL_INCOME', 'FEE_INCOME') AND "ledger_accounts"."type"::text = 'INCOME')
      OR ("ledger_accounts"."kind"::text IN ('CUSTOMER_PAYABLE', 'GST_PAYABLE') AND "ledger_accounts"."type"::text = 'LIABILITY')
      OR ("ledger_accounts"."kind"::text = 'ROUNDING' AND "ledger_accounts"."type"::text IN ('INCOME', 'EXPENSE')));--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_loan_purpose" CHECK ("payouts"."status" <> 'PAID' OR "payouts"."purpose" NOT IN ('LOAN_DISBURSAL', 'TOPUP') OR "payouts"."loan_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_topup_loan" CHECK ("payouts"."purpose" <> 'TOPUP' OR "payouts"."loan_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_customer" CHECK (("payouts"."beneficiary_type" <> 'CUSTOMER' AND "payouts"."purpose" NOT IN ('LOAN_DISBURSAL', 'TOPUP')) OR "payouts"."customer_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_beneficiary_name" CHECK ("payouts"."beneficiary_type" = 'CUSTOMER' OR length(trim(coalesce("payouts"."beneficiary_name", ''))) > 0);--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_proof" CHECK ("payouts"."status" <> 'PAID' OR "payouts"."mode" = 'CASH' OR "payouts"."proof_document_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_beneficiary_upi" CHECK (("payouts"."mode" = 'UPI') = ("payouts"."beneficiary_upi" IS NOT NULL)
      AND ("payouts"."beneficiary_upi" IS NULL OR "payouts"."beneficiary_upi" ~ '^[A-Za-z0-9._-]{2,64}@[A-Za-z][A-Za-z0-9]{1,63}$'));--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_paid" CHECK (("payouts"."status" = 'PAID') = ("payouts"."checked_by" IS NOT NULL AND "payouts"."ledger_transaction_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_beneficiary" CHECK (("payouts"."mode" = 'BANK') = ("payouts"."beneficiary_kyc_secret_id" IS NOT NULL));--> statement-breakpoint
-- ===== Stage 3a review fixes: hand-written guards and seed rows (after the generated DDL above) =====
-- (1) Ledger: lines only in the database transaction that created their ledger transaction (savepoints are the same
-- transaction: pg_current_xact_id() is the top-level id). created_txid is trigger-owned.
CREATE FUNCTION ledger_transactions_txid() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  NEW.created_txid := pg_current_xact_id();
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ledger_transactions_txid BEFORE INSERT ON ledger_transactions FOR EACH ROW EXECUTE FUNCTION ledger_transactions_txid();
--> statement-breakpoint
CREATE FUNCTION ledger_entries_same_txn() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  created xid8;
BEGIN
  SELECT created_txid INTO created FROM ledger_transactions WHERE id = NEW.transaction_id;
  IF created IS NULL OR created <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'ledger: lines can only be added in the database transaction that created ledger transaction %; post a new transaction instead', NEW.transaction_id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ledger_entries_same_txn BEFORE INSERT ON ledger_entries FOR EACH ROW EXECUTE FUNCTION ledger_entries_same_txn();
--> statement-breakpoint
-- (2) Appraisals: customer, branch and requester never change; the appraiser of record is fixed once it leaves DRAFT;
-- CANCELLED never changes; USED goes back to COMPLETED / CANCELLED (status only) while no loan references it and every
-- request on it is RETURNED / REJECTED / CANCELLED.
CREATE OR REPLACE FUNCTION appraisals_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.customer_id IS DISTINCT FROM OLD.customer_id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by THEN
    RAISE EXCEPTION 'appraisals: the customer, branch and requester of an appraisal never change' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status <> 'DRAFT' AND NEW.appraiser_staff_id IS DISTINCT FROM OLD.appraiser_staff_id THEN
    RAISE EXCEPTION 'appraisals: the appraiser of record never changes after the draft' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'CANCELLED' THEN
    RAISE EXCEPTION 'appraisals: a CANCELLED appraisal cannot be changed' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'USED' THEN
    IF NEW.status NOT IN ('COMPLETED', 'CANCELLED')
       OR (to_jsonb(NEW) - 'status' - 'cancel_reason' - 'version' - 'updated_at') <> (to_jsonb(OLD) - 'status' - 'cancel_reason' - 'version' - 'updated_at') THEN
      RAISE EXCEPTION 'appraisals: a USED appraisal can only be freed (back to COMPLETED) or cancelled' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (SELECT 1 FROM loans WHERE appraisal_id = OLD.id) THEN
      RAISE EXCEPTION 'appraisals: a loan was booked on this appraisal' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (SELECT 1 FROM requests WHERE appraisal_id = OLD.id AND status NOT IN ('RETURNED', 'REJECTED', 'CANCELLED')) THEN
      RAISE EXCEPTION 'appraisals: a request using this appraisal is still in progress' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- (3) The rates an appraisal was valued with never change once it is USED or CANCELLED.
CREATE FUNCTION appraisal_gold_rates_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM appraisals WHERE status IN ('USED', 'CANCELLED')
             AND id IN (CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW.appraisal_id END, CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.appraisal_id END)) THEN
    RAISE EXCEPTION 'appraisal_gold_rates: the rates of a used or cancelled appraisal cannot change' USING ERRCODE = 'P0001';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
--> statement-breakpoint
CREATE TRIGGER appraisal_gold_rates_guard BEFORE INSERT OR UPDATE OR DELETE ON appraisal_gold_rates FOR EACH ROW EXECUTE FUNCTION appraisal_gold_rates_guard();
--> statement-breakpoint
CREATE TRIGGER appraisal_gold_rates_no_truncate BEFORE TRUNCATE ON appraisal_gold_rates FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
-- (4) Jewels: as 0016, plus the one change a jewel in a gold lot may have — released once (released_at + request).
CREATE OR REPLACE FUNCTION jewels_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  s appraisal_status;
BEGIN
  SELECT status INTO s FROM appraisals WHERE id = (CASE WHEN TG_OP = 'INSERT' THEN NEW.appraisal_id ELSE OLD.appraisal_id END);
  IF TG_OP = 'INSERT' THEN
    IF s IS DISTINCT FROM 'DRAFT' OR NEW.gold_lot_id IS NOT NULL OR NEW.released_at IS NOT NULL THEN
      RAISE EXCEPTION 'jewels: add jewels only to a draft appraisal' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.gold_lot_id IS NOT NULL THEN
    IF TG_OP = 'UPDATE' AND OLD.released_at IS NULL AND NEW.released_at IS NOT NULL
       AND (to_jsonb(NEW) - 'released_at' - 'released_by_request_id' - 'updated_at' - 'version')
         = (to_jsonb(OLD) - 'released_at' - 'released_by_request_id' - 'updated_at' - 'version') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'jewels: a jewel in a gold lot cannot be changed or deleted (only released once)' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF s <> 'DRAFT' THEN
      RAISE EXCEPTION 'jewels: remove jewels only from a draft appraisal' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.released_at IS NOT NULL THEN
    RAISE EXCEPTION 'jewels: only a jewel in a gold lot can be released' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.gold_lot_id IS NOT NULL THEN
    IF s <> 'USED' OR NEW.appraisal_id IS DISTINCT FROM OLD.appraisal_id
       OR (to_jsonb(NEW) - 'gold_lot_id' - 'updated_at' - 'version') <> (to_jsonb(OLD) - 'gold_lot_id' - 'updated_at' - 'version') THEN
      RAISE EXCEPTION 'jewels: booking may only put the jewels of a used appraisal into a gold lot' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF s <> 'DRAFT' OR NEW.appraisal_id IS DISTINCT FROM OLD.appraisal_id THEN
    RAISE EXCEPTION 'jewels: change jewels only on a draft appraisal' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- (5) Approvals: raiser and appraiser of record come from the request (app values overwritten); the step must be in
-- the request's pinned chain with the same kind; the decider must differ from everyone the step's differentFrom names
-- (RAISER via CHECK approvals_two_person, APPRAISER_OF_RECORD, and the deciders of the named earlier steps this round).
DROP TRIGGER approvals_fill_raiser ON approvals;
--> statement-breakpoint
DROP FUNCTION approvals_fill_raiser();
--> statement-breakpoint
CREATE FUNCTION approvals_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  r requests%ROWTYPE;
  step jsonb;
  ref text;
  other uuid;
BEGIN
  SELECT * INTO r FROM requests WHERE id = NEW.request_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'approvals: request % not found', NEW.request_id USING ERRCODE = 'P0001';
  END IF;
  NEW.raiser_staff_id := r.raised_by;
  NEW.appraiser_staff_id := NULL;
  IF r.appraisal_id IS NOT NULL THEN
    SELECT appraiser_staff_id INTO NEW.appraiser_staff_id FROM appraisals WHERE id = r.appraisal_id;
  END IF;
  SELECT st.value INTO step FROM approval_chain_versions v, jsonb_array_elements(v.definition->'steps') st
    WHERE v.request_type = r.type AND v.version = r.chain_version AND st.value->>'code' = NEW.step_code;
  IF step IS NULL THEN
    RAISE EXCEPTION 'approvals: step % is not in the chain this request was raised under', NEW.step_code USING ERRCODE = 'P0001';
  END IF;
  IF step->>'kind' IS DISTINCT FROM NEW.step_kind::text THEN
    RAISE EXCEPTION 'approvals: step % is a % step, not %', NEW.step_code, step->>'kind', NEW.step_kind USING ERRCODE = 'P0001';
  END IF;
  IF NEW.decided_by IS NOT NULL THEN
    FOR ref IN SELECT jsonb_array_elements_text(step->'differentFrom') LOOP
      IF ref = 'APPRAISER_OF_RECORD' THEN
        IF NEW.decided_by = NEW.appraiser_staff_id THEN
          RAISE EXCEPTION 'approvals: the person who appraised the gold cannot decide step %', NEW.step_code USING ERRCODE = 'P0001';
        END IF;
      ELSIF ref <> 'RAISER' THEN
        SELECT decided_by INTO other FROM approvals WHERE request_id = NEW.request_id AND round = NEW.round AND step_code = ref;
        IF other IS NOT NULL AND other = NEW.decided_by THEN
          RAISE EXCEPTION 'approvals: the person who decided % cannot also decide %', ref, NEW.step_code USING ERRCODE = 'P0001';
        END IF;
      END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER approvals_before_insert BEFORE INSERT ON approvals FOR EACH ROW EXECUTE FUNCTION approvals_before_insert();
--> statement-breakpoint
-- (6) Requests: as 0016 plus the pinned chain version never changes.
CREATE OR REPLACE FUNCTION requests_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.raised_by IS DISTINCT FROM OLD.raised_by OR NEW.type IS DISTINCT FROM OLD.type OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
     OR NEW.ref IS DISTINCT FROM OLD.ref OR NEW.chain_version IS DISTINCT FROM OLD.chain_version THEN
    RAISE EXCEPTION 'requests: ref, type, customer, raiser and chain version cannot change' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status IN ('COMPLETED', 'REJECTED', 'CANCELLED') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'requests: a closed request cannot be reopened' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- A PENDING request on an appraisal needs that appraisal USED and of the same customer (raise, and resubmit — which
-- may carry a new appraisal). FOR SHARE serialises with an appraisal being freed (appraisals_guard).
CREATE FUNCTION requests_appraisal_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  a record;
BEGIN
  IF NEW.status <> 'PENDING' OR NEW.appraisal_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.status = OLD.status AND NEW.appraisal_id IS NOT DISTINCT FROM OLD.appraisal_id THEN
    RETURN NEW;
  END IF;
  SELECT status, customer_id INTO a FROM appraisals WHERE id = NEW.appraisal_id FOR SHARE;
  IF a.status IS DISTINCT FROM 'USED' OR a.customer_id IS DISTINCT FROM NEW.customer_id THEN
    RAISE EXCEPTION 'requests: a pending request needs a USED appraisal of the same customer' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER requests_appraisal_guard BEFORE INSERT OR UPDATE ON requests FOR EACH ROW EXECUTE FUNCTION requests_appraisal_guard();
--> statement-breakpoint
-- (7) Cash hard block, re-checked when the payout is marked PAID (and on any other change of a live CASH payout).
CREATE OR REPLACE FUNCTION payouts_cash_limit() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  stored jsonb;
  raw text;
  lim bigint;
BEGIN
  IF NEW.mode <> 'CASH' OR NEW.status = 'CANCELLED' THEN
    RETURN NEW;
  END IF;
  SELECT value INTO stored FROM settings WHERE key = 'cash.limits' ORDER BY version DESC LIMIT 1;
  IF NOT FOUND THEN
    lim := 2000000;
  ELSE
    raw := stored->>'loanCashBlockAtPaise';
    IF raw IS NULL OR raw !~ '^[1-9][0-9]{0,14}$' THEN
      RAISE EXCEPTION 'payouts: the cash limit setting cannot be read; cash payouts are blocked until an MD saves it' USING ERRCODE = 'P0001';
    END IF;
    lim := raw::bigint;
  END IF;
  IF NEW.amount_paise >= lim THEN
    RAISE EXCEPTION 'payouts: a cash payout of % paise is at or above the cash limit of % paise', NEW.amount_paise, lim USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
DROP TRIGGER payouts_cash_limit ON payouts;
--> statement-breakpoint
CREATE TRIGGER payouts_cash_limit BEFORE INSERT OR UPDATE ON payouts FOR EACH ROW EXECUTE FUNCTION payouts_cash_limit();
--> statement-breakpoint
-- (8) Payout guard: as 0016, plus purpose, beneficiary type and customer never change.
CREATE OR REPLACE FUNCTION payouts_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.status <> 'PREPARED' THEN
    RAISE EXCEPTION 'payouts: a % payout cannot be changed', OLD.status USING ERRCODE = 'P0001';
  END IF;
  IF NEW.prepared_by IS DISTINCT FROM OLD.prepared_by OR NEW.request_id IS DISTINCT FROM OLD.request_id
     OR NEW.amount_paise IS DISTINCT FROM OLD.amount_paise OR NEW.mode IS DISTINCT FROM OLD.mode
     OR NEW.purpose IS DISTINCT FROM OLD.purpose OR NEW.beneficiary_type IS DISTINCT FROM OLD.beneficiary_type
     OR NEW.customer_id IS DISTINCT FROM OLD.customer_id THEN
    RAISE EXCEPTION 'payouts: prepare a new payout instead of changing who prepared it, the request, amount, mode, purpose or beneficiary' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- CASH pays from an active CASH account, BANK / UPI from an active BANK account; a BANK beneficiary is the customer's
-- current vault bank account.
CREATE FUNCTION payouts_accounts_check() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  acc record;
  sec record;
BEGIN
  SELECT kind, active INTO acc FROM ledger_accounts WHERE id = NEW.source_account_id;
  IF acc.kind IS NULL OR NOT acc.active OR (NEW.mode = 'CASH') <> (acc.kind = 'CASH') OR (NEW.mode <> 'CASH' AND acc.kind <> 'BANK') THEN
    RAISE EXCEPTION 'payouts: a % payout must come from an active % account', NEW.mode, CASE WHEN NEW.mode = 'CASH' THEN 'CASH' ELSE 'BANK' END USING ERRCODE = 'P0001';
  END IF;
  IF NEW.beneficiary_kyc_secret_id IS NOT NULL THEN
    SELECT kind, customer_id, superseded_at INTO sec FROM kyc_secrets WHERE id = NEW.beneficiary_kyc_secret_id;
    IF sec.kind IS DISTINCT FROM 'BANK_ACCOUNT' OR sec.superseded_at IS NOT NULL OR sec.customer_id IS DISTINCT FROM NEW.customer_id THEN
      RAISE EXCEPTION 'payouts: the beneficiary must be a current bank account of the payout''s customer' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payouts_accounts_check BEFORE INSERT OR UPDATE OF source_account_id, mode, beneficiary_kyc_secret_id, customer_id ON payouts
  FOR EACH ROW EXECUTE FUNCTION payouts_accounts_check();
--> statement-breakpoint
-- (9) A NATIVE loan is booked under a bookable scheme version: a stored v2 config (an upgraded v1 version, or one
-- carrying an assumed list, is refused until an MD re-saves the scheme).
CREATE FUNCTION loans_native_scheme() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  cfg jsonb;
BEGIN
  IF NEW.source <> 'NATIVE' THEN
    RETURN NEW;
  END IF;
  SELECT config INTO cfg FROM scheme_versions WHERE scheme_id = NEW.scheme_id AND version = NEW.scheme_version;
  IF cfg IS NULL OR cfg->>'schemaVersion' IS DISTINCT FROM '2' OR cfg ? 'assumed' THEN
    RAISE EXCEPTION 'loans: a new loan needs a scheme version saved with the full interest rules (scheme settings v2)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER loans_native_scheme BEFORE INSERT OR UPDATE OF source, scheme_id, scheme_version ON loans
  FOR EACH ROW EXECUTE FUNCTION loans_native_scheme();
--> statement-breakpoint
-- (10) Seeds. GOLD_LOAN chain version 2 = DEFAULT_GOLD_LOAN_CHAIN (APPRAISER_OF_RECORD on the check and approval
-- steps; tested). Version 1 stays in the append-only history.
INSERT INTO approval_chain_versions (request_type, version, definition, note) VALUES ('GOLD_LOAN', 2,
  '{"schemaVersion":1,"steps":[{"code":"APPRAISER_CHECK","kind":"CHECK","permission":"requests.check","assigneeRole":"APPRAISER","slaKey":"appraisalCheck","when":null,"differentFrom":["RAISER","APPRAISER_OF_RECORD"]},{"code":"OH_APPROVAL","kind":"APPROVE","permission":"requests.approve.oh","assigneeRole":"OH","slaKey":"approvalOh","when":{"field":"amountPaise","op":"LTE","setting":"approval.limits.ohMaxPaise"},"differentFrom":["RAISER","APPRAISER_OF_RECORD","APPRAISER_CHECK"]},{"code":"MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"approval.limits.ohMaxPaise"},"differentFrom":["RAISER","APPRAISER_OF_RECORD","APPRAISER_CHECK"]},{"code":"PAYOUT_PREPARE","kind":"PAYOUT_PREPARE","permission":"payout.prepare","assigneeRole":"ACCOUNTS","slaKey":"payoutPrepare","when":null,"differentFrom":["RAISER"]},{"code":"PAYOUT_CHECK","kind":"PAYOUT_CHECK","permission":"payout.check","assigneeRole":"ACCOUNTS","slaKey":"payoutCheck","when":null,"differentFrom":["RAISER","PAYOUT_PREPARE"]}]}'::jsonb,
  'Default chain from the Stage 3a spec, plus: the appraiser of record never checks or approves. Replace with MMGC''s real chain.');
--> statement-breakpoint
-- Agreement DRAFT v2: states every money rule of the pinned scheme version ({{schemeTerms}}) and the tenure end date.
INSERT INTO document_template_versions (kind, language, version, is_draft, note, body) VALUES ('LOAN_AGREEMENT', 'en', 2, true,
  'DRAFT placeholder wording — not legal text. v2 adds the scheme terms. Replace with the wording from MMGC''s lawyer.',
  E'## DRAFT — Gold loan agreement (not for use until MMGC''s lawyer approves the wording)\n\n'
  || 'This draft records that {{companyLegalName}} ({{companyName}}), {{companyAddress}}, branch {{branchName}}, has given a gold loan to '
  || E'{{customerName}} (customer {{customerCid}}), {{customerAddress}}.\n\n'
  || E'## Loan\n\nLoan number {{loanNo}} dated {{loanDate}}. Principal {{principal}} ({{principalInWords}}). Scheme {{schemeName}}, '
  || E'interest {{interestRate}}, tenure {{tenure}} (ends {{tenureEndDate}}).\n\n'
  || E'## Interest, penal and payment rules\n\n{{schemeTerms}}\n\n'
  || E'## Gold pledged\n\n{{jewelTable}}\n\nTotal net weight {{totalNetWeight}}, valued at {{metalValue}} at the approved gold rate of {{goldRateDate}}.\n\n'
  || E'## Terms\n\nThe terms of this loan will be written here by MMGC''s lawyer. Until then this document is a DRAFT and is not an agreement.');
