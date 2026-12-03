CREATE TYPE "public"."pledge_event_kind" AS ENUM('RECEIPT_RECORDED', 'RECEIPT_CONFIRMED', 'MONEY_IN', 'INTEREST_ACCRUED', 'INTEREST_PAID', 'RELEASE_PAID', 'RELEASE_CONFIRMED', 'RETURNED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."pledge_interest_method" AS ENUM('SIMPLE_DAILY_365', 'SIMPLE_DAILY_360', 'MONTHLY_FLAT', 'MONTHLY_COMPOUND');--> statement-breakpoint
CREATE TYPE "public"."pledge_rate_source" AS ENUM('CARD', 'OVERRIDE');--> statement-breakpoint
CREATE TYPE "public"."pledge_status" AS ENUM('DRAFT', 'APPROVED', 'DELIVERING', 'ACTIVE', 'RELEASING', 'RELEASED', 'CANCELLED');--> statement-breakpoint
ALTER TYPE "public"."account_kind" ADD VALUE 'PLEDGE_LOAN';--> statement-breakpoint
ALTER TYPE "public"."account_kind" ADD VALUE 'INTEREST_PAYABLE';--> statement-breakpoint
ALTER TYPE "public"."account_kind" ADD VALUE 'INTEREST_EXPENSE';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'PLEDGE_RECEIPT';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'PLEDGE_INTEREST';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'PLEDGE_RELEASE';--> statement-breakpoint
CREATE TABLE "pledge_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pledge_id" uuid NOT NULL,
	"kind" "pledge_event_kind" NOT NULL,
	"on_date" date NOT NULL,
	"amount_paise" bigint,
	"cumulative_paise" bigint,
	"transaction_id" uuid,
	"recorded_by" uuid,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pledge_events_accrual" CHECK ("pledge_events"."kind" <> 'INTEREST_ACCRUED' OR ("pledge_events"."amount_paise" > 0 AND "pledge_events"."cumulative_paise" >= "pledge_events"."amount_paise" AND "pledge_events"."transaction_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "pledge_lots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pledge_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"loan_id" uuid,
	"customer_id" uuid,
	"status_before" "gold_lot_status" NOT NULL,
	"gross_mg" integer NOT NULL,
	"net_mg" integer NOT NULL,
	"open" boolean DEFAULT true NOT NULL,
	"delivery_handover_id" uuid,
	"delivered_at" timestamp with time zone,
	"return_handover_id" uuid,
	"returned_at" timestamp with time zone,
	CONSTRAINT "pledge_lots_once" UNIQUE("pledge_id","lot_id"),
	CONSTRAINT "pledge_lots_weights" CHECK ("pledge_lots"."gross_mg" > 0 AND "pledge_lots"."net_mg" > 0 AND "pledge_lots"."net_mg" <= "pledge_lots"."gross_mg"),
	CONSTRAINT "pledge_lots_loan_customer" CHECK (("pledge_lots"."loan_id" IS NULL) = ("pledge_lots"."customer_id" IS NULL)),
	CONSTRAINT "pledge_lots_order" CHECK (("pledge_lots"."delivered_at" IS NULL) = ("pledge_lots"."delivery_handover_id" IS NULL) AND ("pledge_lots"."returned_at" IS NULL) = ("pledge_lots"."return_handover_id" IS NULL)
      AND ("pledge_lots"."returned_at" IS NULL OR "pledge_lots"."delivered_at" IS NOT NULL) AND ("pledge_lots"."returned_at" IS NULL OR NOT "pledge_lots"."open"))
);
--> statement-breakpoint
CREATE TABLE "pledges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ref" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"institution_branch_id" uuid NOT NULL,
	"rate_card_id" uuid NOT NULL,
	"status" "pledge_status" DEFAULT 'DRAFT' NOT NULL,
	"amount_paise" bigint NOT NULL,
	"rate_bps_per_year" integer NOT NULL,
	"rate_source" "pledge_rate_source" NOT NULL,
	"rate_reason" text,
	"interest_method" "pledge_interest_method" NOT NULL,
	"minimum_days" integer NOT NULL,
	"tenure_days" integer NOT NULL,
	"proposed_by" uuid NOT NULL,
	"proposed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"request_id" uuid,
	"approved_at" timestamp with time zone,
	"cancelled_by" uuid,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"receipt_file_key" text,
	"institution_pledge_no" text,
	"receipt_date" date,
	"received_paise" bigint,
	"receipt_rate_bps_per_year" integer,
	"charges_paise" bigint,
	"due_date" date,
	"institution_gross_mg" integer,
	"institution_net_mg" integer,
	"institution_valuation_paise" bigint,
	"name_on_receipt" text,
	"receipt_recorded_by" uuid,
	"receipt_recorded_at" timestamp with time zone,
	"receipt_confirmed_by" uuid,
	"receipt_confirmed_at" timestamp with time zone,
	"gap_accepted_by" uuid,
	"gap_accepted_at" timestamp with time zone,
	"money_in_date" date,
	"money_in_by" uuid,
	"money_in_account_id" uuid,
	"money_in_transaction_id" uuid,
	"loan_account_id" uuid,
	"interest_payable_account_id" uuid,
	"release_request_id" uuid,
	"release_for_loan_id" uuid,
	"release_reason" text,
	"release_approved_at" timestamp with time zone,
	"release_paid_on" date,
	"release_interest_paise" bigint,
	"release_from_account_id" uuid,
	"release_payment_ref" text,
	"release_paid_by" uuid,
	"release_confirmed_by" uuid,
	"release_confirmed_at" timestamp with time zone,
	"release_transaction_id" uuid,
	"release_slip_file_key" text,
	"released_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "pledges_ref_unique" UNIQUE("ref"),
	CONSTRAINT "pledges_amount" CHECK ("pledges"."amount_paise" > 0 AND "pledges"."rate_bps_per_year" BETWEEN 1 AND 10000 AND "pledges"."tenure_days" >= 1 AND "pledges"."minimum_days" >= 0),
	CONSTRAINT "pledges_rate_reason" CHECK (("pledges"."rate_source" = 'OVERRIDE') = (length(trim(coalesce("pledges"."rate_reason", ''))) >= 3)),
	CONSTRAINT "pledges_cancelled" CHECK (("pledges"."status" = 'CANCELLED') = ("pledges"."cancelled_by" IS NOT NULL AND "pledges"."cancelled_at" IS NOT NULL AND length(trim(coalesce("pledges"."cancel_reason", ''))) >= 3)),
	CONSTRAINT "pledges_receipt_two_people" CHECK ("pledges"."receipt_confirmed_by" IS NULL OR ("pledges"."receipt_recorded_by" IS NOT NULL AND "pledges"."receipt_confirmed_by" <> "pledges"."receipt_recorded_by")),
	CONSTRAINT "pledges_release_two_people" CHECK ("pledges"."release_confirmed_by" IS NULL OR ("pledges"."release_paid_by" IS NOT NULL AND "pledges"."release_confirmed_by" <> "pledges"."release_paid_by")),
	CONSTRAINT "pledges_receipt_complete" CHECK ("pledges"."receipt_recorded_by" IS NULL OR ("pledges"."receipt_file_key" IS NOT NULL AND "pledges"."institution_pledge_no" IS NOT NULL AND "pledges"."receipt_date" IS NOT NULL
      AND "pledges"."received_paise" > 0 AND "pledges"."receipt_rate_bps_per_year" > 0 AND "pledges"."charges_paise" >= 0 AND "pledges"."due_date" IS NOT NULL AND "pledges"."due_date" > "pledges"."receipt_date")),
	CONSTRAINT "pledges_active" CHECK ("pledges"."status"::text NOT IN ('ACTIVE', 'RELEASING', 'RELEASED')
      OR ("pledges"."receipt_confirmed_by" IS NOT NULL AND "pledges"."money_in_transaction_id" IS NOT NULL AND "pledges"."money_in_date" IS NOT NULL)),
	CONSTRAINT "pledges_released" CHECK (("pledges"."status" = 'RELEASED') = ("pledges"."released_at" IS NOT NULL) AND ("pledges"."released_at" IS NULL OR ("pledges"."release_transaction_id" IS NOT NULL AND "pledges"."release_slip_file_key" IS NOT NULL)))
);
--> statement-breakpoint
ALTER TABLE "ledger_accounts" DROP CONSTRAINT "ledger_accounts_kind_type";--> statement-breakpoint
ALTER TABLE "custody_handovers" DROP CONSTRAINT "custody_handovers_from";--> statement-breakpoint
ALTER TABLE "pledge_events" ADD CONSTRAINT "pledge_events_pledge_id_pledges_id_fk" FOREIGN KEY ("pledge_id") REFERENCES "public"."pledges"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_events" ADD CONSTRAINT "pledge_events_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_events" ADD CONSTRAINT "pledge_events_recorded_by_staff_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_lots" ADD CONSTRAINT "pledge_lots_pledge_id_pledges_id_fk" FOREIGN KEY ("pledge_id") REFERENCES "public"."pledges"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_lots" ADD CONSTRAINT "pledge_lots_lot_id_gold_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."gold_lots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_lots" ADD CONSTRAINT "pledge_lots_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_lots" ADD CONSTRAINT "pledge_lots_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_lots" ADD CONSTRAINT "pledge_lots_delivery_handover_id_custody_handovers_id_fk" FOREIGN KEY ("delivery_handover_id") REFERENCES "public"."custody_handovers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_lots" ADD CONSTRAINT "pledge_lots_return_handover_id_custody_handovers_id_fk" FOREIGN KEY ("return_handover_id") REFERENCES "public"."custody_handovers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_member_id_ipm_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."ipm_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_institution_branch_id_institution_branches_id_fk" FOREIGN KEY ("institution_branch_id") REFERENCES "public"."institution_branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_rate_card_id_institution_rate_cards_id_fk" FOREIGN KEY ("rate_card_id") REFERENCES "public"."institution_rate_cards"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_proposed_by_staff_id_fk" FOREIGN KEY ("proposed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_request_id_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_cancelled_by_staff_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_receipt_recorded_by_staff_id_fk" FOREIGN KEY ("receipt_recorded_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_receipt_confirmed_by_staff_id_fk" FOREIGN KEY ("receipt_confirmed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_gap_accepted_by_staff_id_fk" FOREIGN KEY ("gap_accepted_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_money_in_by_staff_id_fk" FOREIGN KEY ("money_in_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_money_in_account_id_ledger_accounts_id_fk" FOREIGN KEY ("money_in_account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_money_in_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("money_in_transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_loan_account_id_ledger_accounts_id_fk" FOREIGN KEY ("loan_account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_interest_payable_account_id_ledger_accounts_id_fk" FOREIGN KEY ("interest_payable_account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_release_request_id_requests_id_fk" FOREIGN KEY ("release_request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_release_for_loan_id_loans_id_fk" FOREIGN KEY ("release_for_loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_release_from_account_id_ledger_accounts_id_fk" FOREIGN KEY ("release_from_account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_release_paid_by_staff_id_fk" FOREIGN KEY ("release_paid_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_release_confirmed_by_staff_id_fk" FOREIGN KEY ("release_confirmed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_release_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("release_transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pledge_events_pledge_idx" ON "pledge_events" USING btree ("pledge_id","on_date");--> statement-breakpoint
CREATE UNIQUE INDEX "pledge_events_one_accrual_per_day" ON "pledge_events" USING btree ("pledge_id","on_date") WHERE "pledge_events"."kind" = 'INTEREST_ACCRUED';--> statement-breakpoint
CREATE UNIQUE INDEX "pledge_lots_one_open_per_lot" ON "pledge_lots" USING btree ("lot_id") WHERE "pledge_lots"."open";--> statement-breakpoint
CREATE INDEX "pledges_member_idx" ON "pledges" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "pledges_institution_branch_idx" ON "pledges" USING btree ("institution_branch_id");--> statement-breakpoint
CREATE INDEX "pledges_status_idx" ON "pledges" USING btree ("status");--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_kind_type" CHECK ("ledger_accounts"."kind"::text = 'OTHER'
      OR ("ledger_accounts"."kind"::text IN ('CASH', 'BANK', 'LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE', 'STOCK_GOLD', 'PENAL_RECEIVABLE', 'FEE_RECEIVABLE', 'TAKEOVER_RECEIVABLE') AND "ledger_accounts"."type"::text = 'ASSET')
      OR ("ledger_accounts"."kind"::text IN ('IPM', 'SUSPENSE') AND "ledger_accounts"."type"::text IN ('ASSET', 'LIABILITY'))
      OR ("ledger_accounts"."kind"::text IN ('INTEREST_INCOME', 'PENAL_INCOME', 'FEE_INCOME', 'INTEREST_WAIVED') AND "ledger_accounts"."type"::text = 'INCOME')
      OR ("ledger_accounts"."kind"::text IN ('CUSTOMER_PAYABLE', 'GST_PAYABLE', 'PLEDGE_LOAN', 'INTEREST_PAYABLE') AND "ledger_accounts"."type"::text = 'LIABILITY')
      OR ("ledger_accounts"."kind"::text = 'INTEREST_EXPENSE' AND "ledger_accounts"."type"::text = 'EXPENSE')
      OR ("ledger_accounts"."kind"::text = 'ROUNDING' AND "ledger_accounts"."type"::text IN ('INCOME', 'EXPENSE')));--> statement-breakpoint
ALTER TABLE "custody_handovers" ADD CONSTRAINT "custody_handovers_from" CHECK (("custody_handovers"."from_kind" IN ('LOCATION', 'STAFF') OR ("custody_handovers"."from_kind" = 'INSTITUTION' AND "custody_handovers"."purpose" = 'PLEDGE_COLLECTION'))
      AND ("custody_handovers"."from_kind" = 'LOCATION') = ("custody_handovers"."from_location_id" IS NOT NULL));--> statement-breakpoint
-- Stage 7 · B (hand-written). Requests about a pledge: PLEDGE and PLEDGE_RELEASE name the pledge in their data, at the
-- pledge's branch. (Replaces 0046's function; IPM_MEMBER_CHANGE unchanged.)
CREATE OR REPLACE FUNCTION requests_subject_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.subject_type IS DISTINCT FROM OLD.subject_type OR NEW.subject_id IS DISTINCT FROM OLD.subject_id THEN
      RAISE EXCEPTION 'requests: what a request is about never changes' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.type = 'IPM_MEMBER_CHANGE' THEN
    IF NEW.subject_type::text <> 'IPM_MEMBER' OR NEW.subject_id::text IS DISTINCT FROM NEW.data->>'memberId'
       OR NOT EXISTS (SELECT 1 FROM ipm_members m WHERE m.id = NEW.subject_id AND m.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'requests: an IPM member change is about that member (at the member''s branch)' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.type IN ('PLEDGE', 'PLEDGE_RELEASE') THEN
    IF NEW.subject_type::text <> 'PLEDGE' OR NEW.subject_id::text IS DISTINCT FROM NEW.data->>'pledgeId'
       OR NOT EXISTS (SELECT 1 FROM pledges p WHERE p.id = NEW.subject_id AND p.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'requests: a pledge request is about that pledge (at its branch)' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.subject_type::text <> 'CUSTOMER' THEN
    RAISE EXCEPTION 'requests: this kind of request is about a customer' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
INSERT INTO counters (name, next_value) VALUES ('pledge.ref', 1);
--> statement-breakpoint
INSERT INTO request_types (code) VALUES ('PLEDGE'), ('PLEDGE_RELEASE');
--> statement-breakpoint
-- Placeholder chains (amount = the pledge amount): the OH up to pledging.approvalLimits (REQUIRED, refused while unset),
-- one MD up to its limit, both MDs above. An MD may change them (a new version).
INSERT INTO approval_chain_versions (request_type, version, definition, note) VALUES
  ('PLEDGE', 1, '{"schemaVersion":1,"steps":[{"code":"OH_APPROVAL","kind":"APPROVE","permission":"requests.approve.oh","assigneeRole":"OH","slaKey":"approvalOh","when":{"field":"amountPaise","op":"LTE","setting":"pledging.approvalLimits.pledge.ohMaxPaise"},"differentFrom":["RAISER"]},{"code":"MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"pledging.approvalLimits.pledge.ohMaxPaise"},"differentFrom":["RAISER"]},{"code":"SECOND_MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"pledging.approvalLimits.pledge.oneMdMaxPaise"},"differentFrom":["RAISER","MD_APPROVAL"]}]}'::jsonb,
   'Placeholder chain (Stage 7, 3 Dec 2026): the OH up to pledging.approvalLimits, one MD up to its limit, both MDs above. An MD may change it.'),
  ('PLEDGE_RELEASE', 1, '{"schemaVersion":1,"steps":[{"code":"OH_APPROVAL","kind":"APPROVE","permission":"requests.approve.oh","assigneeRole":"OH","slaKey":"approvalOh","when":{"field":"amountPaise","op":"LTE","setting":"pledging.approvalLimits.release.ohMaxPaise"},"differentFrom":["RAISER"]},{"code":"MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"pledging.approvalLimits.release.ohMaxPaise"},"differentFrom":["RAISER"]},{"code":"SECOND_MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"pledging.approvalLimits.release.oneMdMaxPaise"},"differentFrom":["RAISER","MD_APPROVAL"]}]}'::jsonb,
   'Placeholder chain (Stage 7, 3 Dec 2026): the OH up to pledging.approvalLimits, one MD up to its limit, both MDs above. An MD may change it.');
--> statement-breakpoint
-- Pledges: never deleted; who / what / where never change; status only forward (DRAFT → APPROVED → DELIVERING → ACTIVE →
-- RELEASING → RELEASED; CANCELLED from DRAFT / APPROVED / DELIVERING while no lot has reached the institution).
-- APPROVED only with its PLEDGE request completed; RELEASING only with a completed PLEDGE_RELEASE or a customer's
-- closing (release_for_loan_id). The terms never change once proposed; the receipt never changes once confirmed.
CREATE FUNCTION pledges_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'pledges: a pledge is never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text <> 'DRAFT' OR NEW.receipt_recorded_by IS NOT NULL OR NEW.money_in_transaction_id IS NOT NULL THEN
      RAISE EXCEPTION 'pledges: a pledge starts as a DRAFT' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.ref, NEW.branch_id, NEW.member_id, NEW.institution_branch_id, NEW.rate_card_id, NEW.amount_paise, NEW.rate_bps_per_year, NEW.rate_source,
      NEW.rate_reason, NEW.interest_method, NEW.minimum_days, NEW.tenure_days, NEW.proposed_by, NEW.proposed_at)
     IS DISTINCT FROM (OLD.ref, OLD.branch_id, OLD.member_id, OLD.institution_branch_id, OLD.rate_card_id, OLD.amount_paise, OLD.rate_bps_per_year,
      OLD.rate_source, OLD.rate_reason, OLD.interest_method, OLD.minimum_days, OLD.tenure_days, OLD.proposed_by, OLD.proposed_at) THEN
    RAISE EXCEPTION 'pledges: what was proposed never changes (propose a new pledge)' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.request_id IS NOT NULL AND NEW.request_id IS DISTINCT FROM OLD.request_id
     OR OLD.release_request_id IS NOT NULL AND NEW.release_request_id IS DISTINCT FROM OLD.release_request_id
     OR OLD.money_in_transaction_id IS NOT NULL AND (NEW.money_in_transaction_id, NEW.money_in_date, NEW.money_in_account_id) IS DISTINCT FROM (OLD.money_in_transaction_id, OLD.money_in_date, OLD.money_in_account_id)
     OR OLD.release_transaction_id IS NOT NULL AND NEW.release_transaction_id IS DISTINCT FROM OLD.release_transaction_id THEN
    RAISE EXCEPTION 'pledges: a recorded request or posting never changes' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.receipt_confirmed_by IS NOT NULL AND (NEW.receipt_file_key, NEW.institution_pledge_no, NEW.receipt_date, NEW.received_paise, NEW.receipt_rate_bps_per_year,
      NEW.charges_paise, NEW.due_date, NEW.institution_gross_mg, NEW.institution_net_mg, NEW.receipt_recorded_by, NEW.receipt_confirmed_by)
     IS DISTINCT FROM (OLD.receipt_file_key, OLD.institution_pledge_no, OLD.receipt_date, OLD.received_paise, OLD.receipt_rate_bps_per_year,
      OLD.charges_paise, OLD.due_date, OLD.institution_gross_mg, OLD.institution_net_mg, OLD.receipt_recorded_by, OLD.receipt_confirmed_by) THEN
    RAISE EXCEPTION 'pledges: a confirmed receipt never changes' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status::text, NEW.status::text) IN (('DRAFT', 'APPROVED'), ('APPROVED', 'DELIVERING'), ('DELIVERING', 'ACTIVE'), ('ACTIVE', 'RELEASING'),
        ('RELEASING', 'RELEASED'), ('DRAFT', 'CANCELLED'), ('APPROVED', 'CANCELLED'), ('DELIVERING', 'CANCELLED'))) THEN
      RAISE EXCEPTION 'pledges: % cannot become %', OLD.status, NEW.status USING ERRCODE = 'P0001';
    END IF;
    IF NEW.status::text = 'APPROVED' AND NOT EXISTS (
        SELECT 1 FROM requests r WHERE r.id = NEW.request_id AND r.type = 'PLEDGE' AND r.subject_id = NEW.id AND r.status::text = 'COMPLETED' AND r.withdrawn_at IS NULL) THEN
      RAISE EXCEPTION 'pledges: a pledge is approved only by its completed PLEDGE request' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.status::text = 'CANCELLED' AND EXISTS (SELECT 1 FROM pledge_lots WHERE pledge_id = NEW.id AND delivered_at IS NOT NULL) THEN
      RAISE EXCEPTION 'pledges: gold has reached the institution; the pledge is released, not cancelled' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.status::text = 'RELEASING' AND NOT (NEW.release_for_loan_id IS NOT NULL OR EXISTS (
        SELECT 1 FROM requests r WHERE r.id = NEW.release_request_id AND r.type = 'PLEDGE_RELEASE' AND r.subject_id = NEW.id AND r.status::text = 'COMPLETED' AND r.withdrawn_at IS NULL)) THEN
      RAISE EXCEPTION 'pledges: a release starts only with its approved PLEDGE_RELEASE (or a customer''s closing)' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.status::text = 'RELEASED' AND EXISTS (SELECT 1 FROM pledge_lots WHERE pledge_id = NEW.id AND open) THEN
      RAISE EXCEPTION 'pledges: every lot must be back before the pledge is released' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER pledges_guard BEFORE INSERT OR UPDATE OR DELETE ON pledges FOR EACH ROW EXECUTE FUNCTION pledges_guard();
--> statement-breakpoint
-- Pledge lots: added only while the pledge is a DRAFT; never deleted; the lot, pledge, loan and weights never change;
-- delivered / returned once each; closed (open = false) only when returned or the pledge is cancelled.
CREATE FUNCTION pledge_lots_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  st text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'pledge_lots: never deleted' USING ERRCODE = 'P0001';
  END IF;
  SELECT status::text INTO st FROM pledges WHERE id = NEW.pledge_id;
  IF TG_OP = 'INSERT' THEN
    IF st IS DISTINCT FROM 'DRAFT' OR NOT NEW.open OR NEW.delivered_at IS NOT NULL OR NEW.returned_at IS NOT NULL THEN
      RAISE EXCEPTION 'pledge_lots: lots are added to a pledge only as it is proposed' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.pledge_id, NEW.lot_id, NEW.loan_id, NEW.customer_id, NEW.status_before, NEW.gross_mg, NEW.net_mg)
     IS DISTINCT FROM (OLD.pledge_id, OLD.lot_id, OLD.loan_id, OLD.customer_id, OLD.status_before, OLD.gross_mg, OLD.net_mg)
     OR OLD.delivered_at IS NOT NULL AND (NEW.delivered_at, NEW.delivery_handover_id) IS DISTINCT FROM (OLD.delivered_at, OLD.delivery_handover_id)
     OR OLD.returned_at IS NOT NULL AND (NEW.returned_at, NEW.return_handover_id) IS DISTINCT FROM (OLD.returned_at, OLD.return_handover_id)
     OR (NOT OLD.open AND NEW.open) THEN
    RAISE EXCEPTION 'pledge_lots: a pledged lot''s record only moves forward' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.open AND NOT NEW.open AND NEW.returned_at IS NULL AND st IS DISTINCT FROM 'CANCELLED' THEN
    RAISE EXCEPTION 'pledge_lots: a lot leaves its pledge only when it is back, or the pledge is cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.delivered_at IS NOT NULL AND OLD.delivered_at IS NULL AND st NOT IN ('APPROVED', 'DELIVERING') THEN
    RAISE EXCEPTION 'pledge_lots: gold is delivered only for an approved pledge' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.returned_at IS NOT NULL AND OLD.returned_at IS NULL AND st <> 'RELEASING' THEN
    RAISE EXCEPTION 'pledge_lots: gold comes back only for a pledge being released' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER pledge_lots_guard BEFORE INSERT OR UPDATE OR DELETE ON pledge_lots FOR EACH ROW EXECUTE FUNCTION pledge_lots_guard();
--> statement-breakpoint
CREATE FUNCTION pledge_events_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'pledge_events: append-only' USING ERRCODE = 'P0001';
END
$$;
--> statement-breakpoint
CREATE TRIGGER pledge_events_append_only BEFORE UPDATE OR DELETE ON pledge_events FOR EACH ROW EXECUTE FUNCTION pledge_events_append_only();
--> statement-breakpoint
CREATE TRIGGER pledges_no_truncate BEFORE TRUNCATE ON pledges FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
--> statement-breakpoint
CREATE TRIGGER pledge_lots_no_truncate BEFORE TRUNCATE ON pledge_lots FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
--> statement-breakpoint
CREATE TRIGGER pledge_events_no_truncate BEFORE TRUNCATE ON pledge_events FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
--> statement-breakpoint
-- Custody: a PLEDGE_DELIVERY hand-over only for an open lot of an approved pledge not yet delivered; a PLEDGE_COLLECTION
-- only for a delivered lot of a pledge being released whose payment is confirmed.
CREATE FUNCTION custody_handovers_pledge_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.purpose::text = 'PLEDGE_DELIVERY' AND NOT EXISTS (
       SELECT 1 FROM pledge_lots pl JOIN pledges p ON p.id = pl.pledge_id
        WHERE pl.lot_id = NEW.lot_id AND pl.open AND pl.delivered_at IS NULL AND p.status::text IN ('APPROVED', 'DELIVERING')) THEN
    RAISE EXCEPTION 'custody_handovers: only a lot of an approved pledge goes to the institution' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.purpose::text = 'PLEDGE_COLLECTION' AND NOT EXISTS (
       SELECT 1 FROM pledge_lots pl JOIN pledges p ON p.id = pl.pledge_id
        WHERE pl.lot_id = NEW.lot_id AND pl.open AND pl.delivered_at IS NOT NULL AND p.status::text = 'RELEASING' AND p.release_confirmed_by IS NOT NULL) THEN
    RAISE EXCEPTION 'custody_handovers: gold is collected from the institution only once its release is paid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER custody_handovers_pledge_before_insert BEFORE INSERT ON custody_handovers FOR EACH ROW EXECUTE FUNCTION custody_handovers_pledge_before_insert();
--> statement-breakpoint
-- Lot changes PLEDGE_OUT / PLEDGE_RETURN only with the lot's open pledge in the right state.
CREATE FUNCTION gold_lot_changes_pledge_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.kind::text = 'PLEDGE_OUT' AND (NEW.status_after::text IS DISTINCT FROM 'PLEDGED_OUT' OR NOT EXISTS (
       SELECT 1 FROM pledge_lots pl JOIN pledges p ON p.id = pl.pledge_id
        WHERE pl.lot_id = NEW.lot_id AND pl.open AND p.status::text IN ('APPROVED', 'DELIVERING'))) THEN
    RAISE EXCEPTION 'gold_lot_changes: a lot goes out only on its approved pledge' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.kind::text = 'PLEDGE_RETURN' AND (NEW.status_before::text IS DISTINCT FROM 'PLEDGED_OUT' OR NOT EXISTS (
       SELECT 1 FROM pledge_lots pl JOIN pledges p ON p.id = pl.pledge_id
        WHERE pl.lot_id = NEW.lot_id AND pl.open AND p.status::text = 'RELEASING' AND pl.status_before = NEW.status_after)) THEN
    RAISE EXCEPTION 'gold_lot_changes: a lot comes back only from a pledge being released, to its status before' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER gold_lot_changes_pledge_before_insert BEFORE INSERT ON gold_lot_changes FOR EACH ROW EXECUTE FUNCTION gold_lot_changes_pledge_before_insert();
--> statement-breakpoint
-- custody_events_before_insert (0045) + Stage 7 · B: a collection from an institution has no MMGC person on its from-side
-- (the Banker who started it stands on the hand-over only).
CREATE OR REPLACE FUNCTION custody_events_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  l gold_lots%ROWTYPE;
  h custody_handovers%ROWTYPE;
  expected text;
BEGIN
  NEW.created_txid := pg_current_xact_id();
  SELECT * INTO l FROM gold_lots WHERE id = NEW.lot_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'custody_events: lot % not found', NEW.lot_id USING ERRCODE = 'P0001';
  END IF;
  IF NEW.seq <> l.last_event_seq + 1 THEN
    RAISE EXCEPTION 'custody_events: event % of lot % must follow its last event %', NEW.seq, l.lot_no, l.last_event_seq USING ERRCODE = 'P0001';
  END IF;
  IF NEW.reference_gross_mg <> l.reference_gross_mg OR NEW.reference_net_mg <> l.reference_net_mg THEN
    RAISE EXCEPTION 'custody_events: the reference must be the lot''s current reference' USING ERRCODE = 'P0001';
  END IF;
  IF l.frozen AND NEW.kind::text NOT IN ('VERIFICATION_WEIGH', 'AUDIT_WEIGH') THEN
    RAISE EXCEPTION 'custody_events: lot % is frozen; only a verification or an audit re-weigh is allowed', l.lot_no USING ERRCODE = 'P0001';
  END IF;
  IF NEW.seq > 1 AND NOT custody_from_matches(l, NEW.from_kind::text, NEW.from_location_id, NEW.from_staff_id) THEN
    RAISE EXCEPTION 'custody_events: lot % is not where this event says it comes from', l.lot_no USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.kind::text = 'COLLECTION' AND NOT (NEW.seq = 1 AND l.owner_kind::text = 'TAKEOVER'))
     OR (NEW.seq = 1 AND l.owner_kind::text = 'TAKEOVER' AND NEW.kind::text NOT IN ('COLLECTION', 'OPENING')) THEN
    RAISE EXCEPTION 'custody_events: a takeover lot''s first event is its collection from the lender (or its go-live opening), and only then' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.kind::text = 'COLLECTION' AND (NEW.to_staff_id IS DISTINCT FROM NEW.recorded_by OR l.holder_staff_id IS DISTINCT FROM NEW.recorded_by) THEN
    RAISE EXCEPTION 'custody_events: the runner who collects the gold records the collection and holds the lot' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.kind::text = 'VERIFICATION_WEIGH' THEN
    IF NOT l.frozen THEN
      RAISE EXCEPTION 'custody_events: only a frozen lot is weighed for verification' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.handover_id IS NULL AND NOT (l.location::text = 'STAFF' AND l.holder_staff_id = NEW.recorded_by
                                         AND custody_staff_has_role(NEW.recorded_by, ARRAY['OH'])) THEN
      RAISE EXCEPTION 'custody_events: without a hand-over, only the OH holding the lot weighs it for verification' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF NEW.handover_id IS NOT NULL THEN
    SELECT * INTO h FROM custody_handovers WHERE id = NEW.handover_id;
    expected := CASE h.purpose::text WHEN 'VERIFICATION' THEN 'VERIFICATION_WEIGH' WHEN 'RETURN_TO_CUSTOMER' THEN 'RELEASE_TO_CUSTOMER'
                  WHEN 'TAKEOVER_COLLECTION' THEN 'COLLECTION' WHEN 'TAKEOVER_FUNDING_DELIVERY' THEN 'RELEASE_TO_LENDER'
                  WHEN 'RECOVERY_SALE_DELIVERY' THEN 'RELEASE_TO_BUYER' ELSE 'HANDOVER' END;
    IF h.lot_id IS DISTINCT FROM NEW.lot_id OR h.status::text <> 'PENDING_RECEIPT' OR NEW.kind::text <> expected THEN
      RAISE EXCEPTION 'custody_events: this receipt does not match an open hand-over of the lot' USING ERRCODE = 'P0001';
    END IF;
    IF h.jewel_ids IS NOT NULL THEN
      -- 3b final review C-3 (0029, kept here): a part release's hand-back — the jewels leave, the lot (the jewels kept)
      -- stays where it is with its holder; the receiver is still another person on another device.
      IF (NEW.from_kind, NEW.from_location_id, NEW.from_staff_id) IS DISTINCT FROM (h.from_kind, h.from_location_id, h.from_staff_id)
         OR NOT (CASE l.location::text
                   WHEN 'STAFF' THEN NEW.to_kind::text = 'STAFF' AND NEW.to_location_id IS NULL AND NEW.to_staff_id IS NOT DISTINCT FROM l.holder_staff_id
                   ELSE NEW.to_kind::text = 'LOCATION' AND NEW.to_location_id IS NOT DISTINCT FROM l.location_id AND NEW.to_staff_id IS NOT DISTINCT FROM l.holder_staff_id
                 END)
         OR (h.to_staff_id IS NOT NULL AND NEW.recorded_by IS DISTINCT FROM h.to_staff_id)
         OR NEW.recorded_by = h.from_staff_id
         OR NEW.device_id IS NOT DISTINCT FROM h.giver_device_id THEN
        RAISE EXCEPTION 'custody_events: a part hand-back keeps the lot where it is; another person on another device records it' USING ERRCODE = 'P0001';
      END IF;
    ELSIF (NEW.from_kind, NEW.from_location_id, NEW.from_staff_id)
          IS DISTINCT FROM (h.from_kind, h.from_location_id, CASE WHEN h.from_kind::text = 'INSTITUTION' THEN NULL ELSE h.from_staff_id END)
       OR (NEW.to_kind, NEW.to_location_id) IS DISTINCT FROM (h.to_kind, h.to_location_id)
       OR (h.to_staff_id IS NOT NULL AND NEW.recorded_by IS DISTINCT FROM h.to_staff_id)
       OR (NEW.to_kind::text IN ('LOCATION', 'STAFF') AND NEW.to_staff_id IS DISTINCT FROM NEW.recorded_by)
       OR NEW.recorded_by = h.from_staff_id
       OR NEW.device_id IS NOT DISTINCT FROM h.giver_device_id THEN
      RAISE EXCEPTION 'custody_events: the receiver (another person, on another device) records the hand-over as it was started' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.kind::text = 'RELEASE_TO_LENDER' THEN
    RAISE EXCEPTION 'custody_events: gold goes to a new lender only through its delivery hand-over' USING ERRCODE = 'P0001';
  ELSIF NEW.kind::text = 'RELEASE_TO_BUYER' THEN
    RAISE EXCEPTION 'custody_events: recovered gold goes to its buyer only through its delivery hand-over' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.audit_item_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM locker_audit_items i JOIN locker_audits a ON a.id = i.audit_id
     WHERE i.id = NEW.audit_item_id AND i.lot_id = NEW.lot_id AND i.result IS NULL AND a.status = 'IN_PROGRESS' AND a.started_by = NEW.recorded_by) THEN
    RAISE EXCEPTION 'custody_events: an audit weigh belongs to a lot of an audit its auditor has started' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
