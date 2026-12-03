CREATE TYPE "public"."margin_call_option" AS ENUM('ADD_GOLD', 'PART_REPAY', 'RELEASE', 'OTHER');--> statement-breakpoint
CREATE TYPE "public"."pledge_due_plan" AS ENUM('RENEW', 'RELEASE');--> statement-breakpoint
CREATE TYPE "public"."pledge_notice_kind" AS ENUM('NOTICE', 'MARGIN_CALL');--> statement-breakpoint
CREATE TYPE "public"."pledge_notice_status" AS ENUM('OPEN', 'DECIDED', 'RESOLVED');--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'PLEDGE_INTEREST_PAYMENT';--> statement-breakpoint
ALTER TYPE "public"."pledge_event_kind" ADD VALUE 'DUE_PLAN';--> statement-breakpoint
ALTER TYPE "public"."pledge_event_kind" ADD VALUE 'RENEWED';--> statement-breakpoint
ALTER TYPE "public"."pledge_event_kind" ADD VALUE 'NOTICE';--> statement-breakpoint
ALTER TYPE "public"."pledge_event_kind" ADD VALUE 'MARGIN_CALL';--> statement-breakpoint
CREATE TABLE "pledge_interest_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pledge_id" uuid NOT NULL,
	"paid_on" date NOT NULL,
	"amount_paise" bigint NOT NULL,
	"from_account_id" uuid NOT NULL,
	"payment_ref" text NOT NULL,
	"slip_file_key" text NOT NULL,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone,
	"to_payable_paise" bigint,
	"extra_paise" bigint,
	"transaction_id" uuid,
	CONSTRAINT "pledge_interest_payments_amount" CHECK ("pledge_interest_payments"."amount_paise" > 0),
	CONSTRAINT "pledge_interest_payments_two_people" CHECK ("pledge_interest_payments"."confirmed_by" IS NULL OR "pledge_interest_payments"."confirmed_by" <> "pledge_interest_payments"."recorded_by"),
	CONSTRAINT "pledge_interest_payments_confirmed" CHECK (("pledge_interest_payments"."confirmed_by" IS NULL) = ("pledge_interest_payments"."transaction_id" IS NULL)
      AND ("pledge_interest_payments"."confirmed_by" IS NULL) = ("pledge_interest_payments"."to_payable_paise" IS NULL) AND ("pledge_interest_payments"."confirmed_by" IS NULL) = ("pledge_interest_payments"."extra_paise" IS NULL)
      AND ("pledge_interest_payments"."to_payable_paise" IS NULL OR "pledge_interest_payments"."to_payable_paise" + "pledge_interest_payments"."extra_paise" = "pledge_interest_payments"."amount_paise"))
);
--> statement-breakpoint
CREATE TABLE "pledge_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pledge_id" uuid NOT NULL,
	"kind" "pledge_notice_kind" NOT NULL,
	"status" "pledge_notice_status" DEFAULT 'OPEN' NOT NULL,
	"received_on" date NOT NULL,
	"photo_file_key" text NOT NULL,
	"summary" text NOT NULL,
	"institution_deadline" date,
	"deadline" date,
	"shortfall_paise" bigint,
	"options" jsonb,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"chosen_option" "margin_call_option",
	"chosen_by" uuid,
	"chosen_at" timestamp with time zone,
	"choice_reason" text,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"resolution" text,
	CONSTRAINT "pledge_notices_margin_call" CHECK (("pledge_notices"."kind" = 'MARGIN_CALL') = ("pledge_notices"."deadline" IS NOT NULL AND "pledge_notices"."shortfall_paise" IS NOT NULL AND "pledge_notices"."options" IS NOT NULL)),
	CONSTRAINT "pledge_notices_decided" CHECK (("pledge_notices"."chosen_by" IS NULL) = ("pledge_notices"."chosen_option" IS NULL) AND ("pledge_notices"."chosen_by" IS NULL) = ("pledge_notices"."chosen_at" IS NULL)
      AND ("pledge_notices"."kind" = 'MARGIN_CALL' OR "pledge_notices"."chosen_by" IS NULL)),
	CONSTRAINT "pledge_notices_resolved" CHECK (("pledge_notices"."resolved_by" IS NULL) = ("pledge_notices"."resolved_at" IS NULL) AND ("pledge_notices"."resolved_by" IS NULL) = ("pledge_notices"."status" <> 'RESOLVED')
      AND ("pledge_notices"."status" = 'OPEN') = ("pledge_notices"."chosen_by" IS NULL AND "pledge_notices"."resolved_by" IS NULL)
      AND ("pledge_notices"."kind" = 'NOTICE' OR "pledge_notices"."resolved_by" IS NULL OR "pledge_notices"."chosen_by" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "pledge_renewals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pledge_id" uuid NOT NULL,
	"old_due_date" date NOT NULL,
	"new_due_date" date NOT NULL,
	"old_institution_pledge_no" text,
	"new_institution_pledge_no" text,
	"receipt_file_key" text NOT NULL,
	"note" text,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone,
	CONSTRAINT "pledge_renewals_later" CHECK ("pledge_renewals"."new_due_date" > "pledge_renewals"."old_due_date"),
	CONSTRAINT "pledge_renewals_two_people" CHECK ("pledge_renewals"."confirmed_by" IS NULL OR "pledge_renewals"."confirmed_by" <> "pledge_renewals"."recorded_by"),
	CONSTRAINT "pledge_renewals_confirmed" CHECK (("pledge_renewals"."confirmed_by" IS NULL) = ("pledge_renewals"."confirmed_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "pledges" ADD COLUMN "due_plan" "pledge_due_plan";--> statement-breakpoint
ALTER TABLE "pledges" ADD COLUMN "due_plan_by" uuid;--> statement-breakpoint
ALTER TABLE "pledges" ADD COLUMN "due_plan_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pledge_interest_payments" ADD CONSTRAINT "pledge_interest_payments_pledge_id_pledges_id_fk" FOREIGN KEY ("pledge_id") REFERENCES "public"."pledges"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_interest_payments" ADD CONSTRAINT "pledge_interest_payments_from_account_id_ledger_accounts_id_fk" FOREIGN KEY ("from_account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_interest_payments" ADD CONSTRAINT "pledge_interest_payments_recorded_by_staff_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_interest_payments" ADD CONSTRAINT "pledge_interest_payments_confirmed_by_staff_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_interest_payments" ADD CONSTRAINT "pledge_interest_payments_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_notices" ADD CONSTRAINT "pledge_notices_pledge_id_pledges_id_fk" FOREIGN KEY ("pledge_id") REFERENCES "public"."pledges"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_notices" ADD CONSTRAINT "pledge_notices_recorded_by_staff_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_notices" ADD CONSTRAINT "pledge_notices_chosen_by_staff_id_fk" FOREIGN KEY ("chosen_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_notices" ADD CONSTRAINT "pledge_notices_resolved_by_staff_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_renewals" ADD CONSTRAINT "pledge_renewals_pledge_id_pledges_id_fk" FOREIGN KEY ("pledge_id") REFERENCES "public"."pledges"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_renewals" ADD CONSTRAINT "pledge_renewals_recorded_by_staff_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_renewals" ADD CONSTRAINT "pledge_renewals_confirmed_by_staff_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pledge_interest_payments_pledge_idx" ON "pledge_interest_payments" USING btree ("pledge_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pledge_interest_payments_one_open" ON "pledge_interest_payments" USING btree ("pledge_id") WHERE "pledge_interest_payments"."confirmed_by" IS NULL;--> statement-breakpoint
CREATE INDEX "pledge_notices_pledge_idx" ON "pledge_notices" USING btree ("pledge_id");--> statement-breakpoint
CREATE INDEX "pledge_notices_open_idx" ON "pledge_notices" USING btree ("status");--> statement-breakpoint
CREATE INDEX "pledge_renewals_pledge_idx" ON "pledge_renewals" USING btree ("pledge_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pledge_renewals_one_open" ON "pledge_renewals" USING btree ("pledge_id") WHERE "pledge_renewals"."confirmed_by" IS NULL;--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_due_plan_by_staff_id_fk" FOREIGN KEY ("due_plan_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- ================================================================ Stage 7 · B2 hand-written guards
-- pledges_guard (0047) + the due date moving only with a confirmed renewal; the due-date plan complete.
CREATE OR REPLACE FUNCTION pledges_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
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
  IF OLD.receipt_confirmed_by IS NOT NULL AND (NEW.receipt_file_key, NEW.receipt_date, NEW.received_paise, NEW.receipt_rate_bps_per_year,
      NEW.charges_paise, NEW.institution_gross_mg, NEW.institution_net_mg, NEW.receipt_recorded_by, NEW.receipt_confirmed_by)
     IS DISTINCT FROM (OLD.receipt_file_key, OLD.receipt_date, OLD.received_paise, OLD.receipt_rate_bps_per_year,
      OLD.charges_paise, OLD.institution_gross_mg, OLD.institution_net_mg, OLD.receipt_recorded_by, OLD.receipt_confirmed_by) THEN
    RAISE EXCEPTION 'pledges: a confirmed receipt never changes' USING ERRCODE = 'P0001';
  END IF;
  -- Stage 7 · B2: after the receipt is confirmed, the due date (and the institution's number) move only with a renewal
  -- confirmed in this transaction, from the old date to the new one (DV 7.128).
  IF OLD.receipt_confirmed_by IS NOT NULL AND (NEW.due_date, NEW.institution_pledge_no) IS DISTINCT FROM (OLD.due_date, OLD.institution_pledge_no)
     AND NOT EXISTS (SELECT 1 FROM pledge_renewals r WHERE r.pledge_id = NEW.id AND r.confirmed_at = now() AND r.old_due_date = OLD.due_date
       AND r.new_due_date = NEW.due_date AND NEW.institution_pledge_no IS NOT DISTINCT FROM coalesce(r.new_institution_pledge_no, OLD.institution_pledge_no)) THEN
    RAISE EXCEPTION 'pledges: the due date moves only with a confirmed renewal' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.due_plan IS NULL) <> (NEW.due_plan_by IS NULL) OR (NEW.due_plan IS NULL) <> (NEW.due_plan_at IS NULL) THEN
    RAISE EXCEPTION 'pledges: a due-date plan says who marked it and when' USING ERRCODE = 'P0001';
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
-- Renewals: never deleted; recorded unconfirmed against the pledge's current due date (ACTIVE); confirmed once, by
-- another person; nothing else ever changes.
CREATE FUNCTION pledge_renewals_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'pledge_renewals: a renewal is never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.confirmed_by IS NOT NULL OR NOT EXISTS (SELECT 1 FROM pledges p WHERE p.id = NEW.pledge_id AND p.status::text = 'ACTIVE' AND p.due_date = NEW.old_due_date) THEN
      RAISE EXCEPTION 'pledge_renewals: a renewal is recorded on an active pledge, from its current due date, unconfirmed' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.confirmed_by IS NOT NULL OR NEW.confirmed_by IS NULL
     OR (NEW.pledge_id, NEW.old_due_date, NEW.new_due_date, NEW.old_institution_pledge_no, NEW.new_institution_pledge_no, NEW.receipt_file_key, NEW.note, NEW.recorded_by, NEW.recorded_at)
        IS DISTINCT FROM (OLD.pledge_id, OLD.old_due_date, OLD.new_due_date, OLD.old_institution_pledge_no, OLD.new_institution_pledge_no, OLD.receipt_file_key, OLD.note, OLD.recorded_by, OLD.recorded_at) THEN
    RAISE EXCEPTION 'pledge_renewals: a renewal is only confirmed, once' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER pledge_renewals_guard BEFORE INSERT OR UPDATE OR DELETE ON pledge_renewals FOR EACH ROW EXECUTE FUNCTION pledge_renewals_guard();
--> statement-breakpoint
-- Interest payments: never deleted; recorded unconfirmed; confirmed once with its posting (another person, checked by the
-- table's CHECKs); nothing recorded ever changes.
CREATE FUNCTION pledge_interest_payments_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'pledge_interest_payments: a payment is never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.confirmed_by IS NOT NULL THEN
      RAISE EXCEPTION 'pledge_interest_payments: a payment is recorded first, then confirmed' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.confirmed_by IS NOT NULL OR NEW.confirmed_by IS NULL
     OR (NEW.pledge_id, NEW.paid_on, NEW.amount_paise, NEW.from_account_id, NEW.payment_ref, NEW.slip_file_key, NEW.recorded_by, NEW.recorded_at)
        IS DISTINCT FROM (OLD.pledge_id, OLD.paid_on, OLD.amount_paise, OLD.from_account_id, OLD.payment_ref, OLD.slip_file_key, OLD.recorded_by, OLD.recorded_at) THEN
    RAISE EXCEPTION 'pledge_interest_payments: a payment is only confirmed, once' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER pledge_interest_payments_guard BEFORE INSERT OR UPDATE OR DELETE ON pledge_interest_payments FOR EACH ROW EXECUTE FUNCTION pledge_interest_payments_guard();
--> statement-breakpoint
-- Notices: never deleted; what was received never changes; inserted OPEN; OPEN → DECIDED (a margin call, once) →
-- RESOLVED, or OPEN → RESOLVED (a notice); the choice and the resolution are written once.
CREATE FUNCTION pledge_notices_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'pledge_notices: a notice is never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text <> 'OPEN' THEN
      RAISE EXCEPTION 'pledge_notices: a notice is recorded open' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.pledge_id, NEW.kind, NEW.received_on, NEW.photo_file_key, NEW.summary, NEW.institution_deadline, NEW.deadline, NEW.shortfall_paise, NEW.options, NEW.recorded_by, NEW.recorded_at)
     IS DISTINCT FROM (OLD.pledge_id, OLD.kind, OLD.received_on, OLD.photo_file_key, OLD.summary, OLD.institution_deadline, OLD.deadline, OLD.shortfall_paise, OLD.options, OLD.recorded_by, OLD.recorded_at)
     OR OLD.chosen_by IS NOT NULL AND (NEW.chosen_option, NEW.chosen_by, NEW.chosen_at, NEW.choice_reason) IS DISTINCT FROM (OLD.chosen_option, OLD.chosen_by, OLD.chosen_at, OLD.choice_reason)
     OR OLD.status::text = 'RESOLVED' THEN
    RAISE EXCEPTION 'pledge_notices: what was received, chosen or done never changes' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER pledge_notices_guard BEFORE INSERT OR UPDATE OR DELETE ON pledge_notices FOR EACH ROW EXECUTE FUNCTION pledge_notices_guard();
--> statement-breakpoint
CREATE TRIGGER pledge_renewals_no_truncate BEFORE TRUNCATE ON pledge_renewals FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
--> statement-breakpoint
CREATE TRIGGER pledge_interest_payments_no_truncate BEFORE TRUNCATE ON pledge_interest_payments FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
--> statement-breakpoint
CREATE TRIGGER pledge_notices_no_truncate BEFORE TRUNCATE ON pledge_notices FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
