CREATE TYPE "public"."investor_payout_hold_code" AS ENUM('INVESTOR_HOLD', 'DECEASED', 'NO_ACCOUNT', 'TDS_HOLD', 'TDS_NOT_SET');--> statement-breakpoint
CREATE TYPE "public"."investor_payout_run_status" AS ENUM('AWAITING_APPROVAL', 'APPROVED', 'COMPLETED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."investor_payout_status" AS ENUM('HELD', 'TO_PAY', 'PAYMENT_RECORDED', 'PAID', 'CANCELLED');--> statement-breakpoint
ALTER TYPE "public"."request_subject_type" ADD VALUE 'PAYOUT_RUN';--> statement-breakpoint
CREATE TABLE "investor_payout_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ref" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"up_to" date NOT NULL,
	"status" "investor_payout_run_status" NOT NULL,
	"approval_rule" jsonb NOT NULL,
	"request_id" uuid,
	"to_pay" integer NOT NULL,
	"held" integer NOT NULL,
	"interest_paise" bigint NOT NULL,
	"principal_paise" bigint NOT NULL,
	"tds_paise" bigint NOT NULL,
	"net_paise" bigint NOT NULL,
	"prepared_by" uuid NOT NULL,
	"prepared_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"cancelled_by" uuid,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "investor_payout_runs_ref_unique" UNIQUE("ref"),
	CONSTRAINT "investor_payout_runs_totals" CHECK ("investor_payout_runs"."to_pay" >= 0 AND "investor_payout_runs"."held" >= 0 AND "investor_payout_runs"."to_pay" + "investor_payout_runs"."held" > 0 AND "investor_payout_runs"."interest_paise" >= 0 AND "investor_payout_runs"."principal_paise" >= 0
      AND "investor_payout_runs"."tds_paise" >= 0 AND "investor_payout_runs"."tds_paise" <= "investor_payout_runs"."interest_paise" AND "investor_payout_runs"."net_paise" = "investor_payout_runs"."interest_paise" + "investor_payout_runs"."principal_paise" - "investor_payout_runs"."tds_paise"),
	CONSTRAINT "investor_payout_runs_completed" CHECK (("investor_payout_runs"."status" = 'COMPLETED') = ("investor_payout_runs"."completed_at" IS NOT NULL)),
	CONSTRAINT "investor_payout_runs_cancelled" CHECK (("investor_payout_runs"."status" = 'CANCELLED') = ("investor_payout_runs"."cancelled_by" IS NOT NULL AND "investor_payout_runs"."cancelled_at" IS NOT NULL
      AND length(trim(coalesce("investor_payout_runs"."cancel_reason", ''))) > 0))
);
--> statement-breakpoint
CREATE TABLE "investor_payouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"schedule_line_id" uuid NOT NULL,
	"investment_id" uuid NOT NULL,
	"investor_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"pay_date" date NOT NULL,
	"interest_paise" bigint NOT NULL,
	"principal_paise" bigint NOT NULL,
	"tds_paise" bigint NOT NULL,
	"net_paise" bigint NOT NULL,
	"tds_rate_bps" integer,
	"tds_section" text,
	"tds_why" text NOT NULL,
	"status" "investor_payout_status" NOT NULL,
	"hold_code" "investor_payout_hold_code",
	"hold_note" text,
	"bank_account_id" uuid,
	"from_account_id" uuid,
	"paid_on" date,
	"payment_ref" text,
	"proof_file_key" text,
	"paid_by" uuid,
	"paid_at" timestamp with time zone,
	"checked_by" uuid,
	"checked_at" timestamp with time zone,
	"ledger_transaction_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "investor_payouts_ledger_transaction_id_unique" UNIQUE("ledger_transaction_id"),
	CONSTRAINT "investor_payouts_amounts" CHECK ("investor_payouts"."interest_paise" >= 0 AND "investor_payouts"."principal_paise" >= 0 AND "investor_payouts"."tds_paise" >= 0 AND "investor_payouts"."tds_paise" <= "investor_payouts"."interest_paise"
      AND "investor_payouts"."net_paise" = "investor_payouts"."interest_paise" + "investor_payouts"."principal_paise" - "investor_payouts"."tds_paise"),
	CONSTRAINT "investor_payouts_tds_rate" CHECK (("investor_payouts"."tds_rate_bps" IS NULL) = ("investor_payouts"."tds_section" IS NULL) AND ("investor_payouts"."tds_rate_bps" IS NULL OR "investor_payouts"."tds_rate_bps" BETWEEN 0 AND 10000)),
	CONSTRAINT "investor_payouts_held" CHECK (("investor_payouts"."status" = 'HELD') = ("investor_payouts"."hold_code" IS NOT NULL) AND ("investor_payouts"."hold_code" IS NULL OR length(trim(coalesce("investor_payouts"."hold_note", ''))) > 0)),
	CONSTRAINT "investor_payouts_account" CHECK ("investor_payouts"."status" IN ('HELD', 'CANCELLED') OR "investor_payouts"."bank_account_id" IS NOT NULL),
	CONSTRAINT "investor_payouts_recorded" CHECK (("investor_payouts"."status" IN ('PAYMENT_RECORDED', 'PAID')) = ("investor_payouts"."paid_by" IS NOT NULL)
      AND ("investor_payouts"."paid_by" IS NULL) = ("investor_payouts"."paid_at" IS NULL) AND ("investor_payouts"."paid_by" IS NULL) = ("investor_payouts"."paid_on" IS NULL) AND ("investor_payouts"."paid_by" IS NULL) = ("investor_payouts"."from_account_id" IS NULL)
      AND ("investor_payouts"."paid_by" IS NULL OR (length(trim(coalesce("investor_payouts"."payment_ref", ''))) >= 3 AND "investor_payouts"."proof_file_key" IS NOT NULL))),
	CONSTRAINT "investor_payouts_proof_key" CHECK (proof_file_key IS NULL OR proof_file_key ~ '^investors/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$'),
	CONSTRAINT "investor_payouts_two_person" CHECK ("investor_payouts"."checked_by" IS NULL OR "investor_payouts"."checked_by" <> "investor_payouts"."paid_by"),
	CONSTRAINT "investor_payouts_paid" CHECK (("investor_payouts"."status" = 'PAID') = ("investor_payouts"."checked_by" IS NOT NULL AND "investor_payouts"."checked_at" IS NOT NULL AND "investor_payouts"."ledger_transaction_id" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "investor_payout_runs" ADD CONSTRAINT "investor_payout_runs_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_payout_runs" ADD CONSTRAINT "investor_payout_runs_request_id_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_payout_runs" ADD CONSTRAINT "investor_payout_runs_prepared_by_staff_id_fk" FOREIGN KEY ("prepared_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_payout_runs" ADD CONSTRAINT "investor_payout_runs_cancelled_by_staff_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_payouts" ADD CONSTRAINT "investor_payouts_run_id_investor_payout_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."investor_payout_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_payouts" ADD CONSTRAINT "investor_payouts_schedule_line_id_investment_schedule_lines_id_fk" FOREIGN KEY ("schedule_line_id") REFERENCES "public"."investment_schedule_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_payouts" ADD CONSTRAINT "investor_payouts_investment_id_investments_id_fk" FOREIGN KEY ("investment_id") REFERENCES "public"."investments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_payouts" ADD CONSTRAINT "investor_payouts_investor_id_investors_id_fk" FOREIGN KEY ("investor_id") REFERENCES "public"."investors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_payouts" ADD CONSTRAINT "investor_payouts_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_payouts" ADD CONSTRAINT "investor_payouts_bank_account_id_investor_bank_accounts_id_fk" FOREIGN KEY ("bank_account_id") REFERENCES "public"."investor_bank_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_payouts" ADD CONSTRAINT "investor_payouts_from_account_id_ledger_accounts_id_fk" FOREIGN KEY ("from_account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_payouts" ADD CONSTRAINT "investor_payouts_paid_by_staff_id_fk" FOREIGN KEY ("paid_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_payouts" ADD CONSTRAINT "investor_payouts_checked_by_staff_id_fk" FOREIGN KEY ("checked_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_payouts" ADD CONSTRAINT "investor_payouts_ledger_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("ledger_transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "investor_payout_runs_one_open" ON "investor_payout_runs" USING btree ("branch_id") WHERE "investor_payout_runs"."status" IN ('AWAITING_APPROVAL', 'APPROVED');--> statement-breakpoint
CREATE UNIQUE INDEX "investor_payouts_line_live" ON "investor_payouts" USING btree ("schedule_line_id") WHERE "investor_payouts"."status" NOT IN ('CANCELLED', 'HELD');--> statement-breakpoint
CREATE UNIQUE INDEX "investor_payouts_line_in_run" ON "investor_payouts" USING btree ("run_id","schedule_line_id");--> statement-breakpoint
CREATE UNIQUE INDEX "investor_payouts_ref_once" ON "investor_payouts" USING btree (upper("payment_ref")) WHERE "investor_payouts"."payment_ref" IS NOT NULL AND "investor_payouts"."status" <> 'CANCELLED';--> statement-breakpoint
CREATE INDEX "investor_payouts_investor_idx" ON "investor_payouts" USING btree ("investor_id","status");--> statement-breakpoint
INSERT INTO request_types (code) VALUES ('INVESTOR_PAYOUT_RUN');
--> statement-breakpoint
-- Placeholder chain: one MD (≠ who prepared the run). Raised only when investments.payoutApproval asks for an MD.
INSERT INTO approval_chain_versions (request_type, version, definition, note) VALUES
  ('INVESTOR_PAYOUT_RUN', 1, '{"schemaVersion":1,"steps":[{"code":"MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","differentFrom":["RAISER"]}]}'::jsonb,
   'Placeholder chain (Stage 7 · D2, 4 Dec 2026): one MD approves an investor payout run (raised only when investments.payoutApproval asks for it). An MD may change it.');
--> statement-breakpoint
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
  ELSIF NEW.type IN ('PLEDGE', 'PLEDGE_RELEASE', 'PLEDGE_AMOUNT_CHANGE', 'PLEDGE_PART_RELEASE') THEN
    IF NEW.subject_type::text <> 'PLEDGE' OR NEW.subject_id::text IS DISTINCT FROM NEW.data->>'pledgeId'
       OR NOT EXISTS (SELECT 1 FROM pledges p WHERE p.id = NEW.subject_id AND p.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'requests: a pledge request is about that pledge (at its branch)' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.type = 'INVESTMENT_IN' THEN
    IF NEW.subject_type::text <> 'INVESTOR' OR NEW.subject_id::text IS DISTINCT FROM NEW.data->>'investorId'
       OR NOT EXISTS (SELECT 1 FROM investments i WHERE i.id::text = NEW.data->>'investmentId' AND i.investor_id = NEW.subject_id AND i.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'requests: an investment request is about that investor and investment (at its branch)' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.type = 'INVESTOR_PAYOUT_RUN' THEN
    IF NEW.subject_type::text <> 'PAYOUT_RUN' OR NEW.subject_id::text IS DISTINCT FROM NEW.data->>'runId'
       OR NOT EXISTS (SELECT 1 FROM investor_payout_runs r WHERE r.id = NEW.subject_id AND r.branch_id = NEW.branch_id AND r.status::text = 'AWAITING_APPROVAL') THEN
      RAISE EXCEPTION 'requests: a payout-run request is about that run (at its branch, waiting for approval)' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.subject_type::text <> 'CUSTOMER' THEN
    RAISE EXCEPTION 'requests: this kind of request is about a customer' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- investor_payout_runs: never deleted; what was prepared never changes; the request is set once (while waiting); a run
-- waiting for its MD is approved only once that request is completed; the status moves only forward.
CREATE FUNCTION investor_payout_runs_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'investor_payout_runs: never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text NOT IN ('AWAITING_APPROVAL', 'APPROVED') OR NEW.request_id IS NOT NULL THEN
      RAISE EXCEPTION 'investor_payout_runs: a run starts waiting or approved, without a request' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.ref, NEW.branch_id, NEW.up_to, NEW.approval_rule, NEW.to_pay, NEW.held, NEW.interest_paise, NEW.principal_paise, NEW.tds_paise, NEW.net_paise, NEW.prepared_by, NEW.prepared_at)
     IS DISTINCT FROM (OLD.ref, OLD.branch_id, OLD.up_to, OLD.approval_rule, OLD.to_pay, OLD.held, OLD.interest_paise, OLD.principal_paise, OLD.tds_paise, OLD.net_paise, OLD.prepared_by, OLD.prepared_at) THEN
    RAISE EXCEPTION 'investor_payout_runs: what was prepared never changes' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.request_id IS DISTINCT FROM OLD.request_id AND (OLD.request_id IS NOT NULL OR OLD.status::text <> 'AWAITING_APPROVAL') THEN
    RAISE EXCEPTION 'investor_payout_runs: the request is set once, while the run waits for it' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status::text = 'AWAITING_APPROVAL' AND NEW.status::text IN ('APPROVED', 'CANCELLED'))
    OR (OLD.status::text = 'APPROVED' AND NEW.status::text IN ('COMPLETED', 'CANCELLED'))) THEN
    RAISE EXCEPTION 'investor_payout_runs: % → % is not allowed', OLD.status, NEW.status USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status::text = 'AWAITING_APPROVAL' AND NEW.status::text = 'APPROVED'
     AND NOT EXISTS (SELECT 1 FROM requests r WHERE r.id = NEW.request_id AND r.status::text = 'COMPLETED' AND r.withdrawn_at IS NULL) THEN
    RAISE EXCEPTION 'investor_payout_runs: not approved before an MD approves it' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER investor_payout_runs_guard BEFORE INSERT OR UPDATE OR DELETE ON investor_payout_runs FOR EACH ROW EXECUTE FUNCTION investor_payout_runs_guard();
--> statement-breakpoint
CREATE TRIGGER investor_payout_runs_no_truncate BEFORE TRUNCATE ON investor_payout_runs FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
--> statement-breakpoint
-- investor_payouts: never deleted; the line, amounts and TDS never change; the payout account is the investor's own,
-- verified and current when the payment is recorded; nothing is recorded as paid before its run is approved; the status
-- moves only forward (a recorded payment the checker finds wrong goes back to be paid, its fields cleared); paid is final.
CREATE FUNCTION investor_payouts_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE run_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'investor_payouts: never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text NOT IN ('HELD', 'TO_PAY') OR NOT EXISTS (
         SELECT 1 FROM investment_schedule_lines l JOIN investments i ON i.id = l.investment_id
          WHERE l.id = NEW.schedule_line_id AND l.investment_id = NEW.investment_id AND i.investor_id = NEW.investor_id AND i.branch_id = NEW.branch_id
            AND l.pay_date = NEW.pay_date AND l.interest_paise = NEW.interest_paise AND l.principal_paise = NEW.principal_paise) THEN
      RAISE EXCEPTION 'investor_payouts: a payout is its schedule line''s, held or to pay' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.run_id, NEW.schedule_line_id, NEW.investment_id, NEW.investor_id, NEW.branch_id, NEW.pay_date, NEW.interest_paise, NEW.principal_paise, NEW.tds_paise,
      NEW.net_paise, NEW.tds_rate_bps, NEW.tds_section, NEW.tds_why, NEW.hold_code, NEW.hold_note, NEW.bank_account_id, NEW.created_at)
     IS DISTINCT FROM (OLD.run_id, OLD.schedule_line_id, OLD.investment_id, OLD.investor_id, OLD.branch_id, OLD.pay_date, OLD.interest_paise, OLD.principal_paise, OLD.tds_paise,
      OLD.net_paise, OLD.tds_rate_bps, OLD.tds_section, OLD.tds_why, OLD.hold_code, OLD.hold_note, OLD.bank_account_id, OLD.created_at)
     OR OLD.status::text IN ('PAID', 'CANCELLED', 'HELD') THEN
    RAISE EXCEPTION 'investor_payouts: a payout''s line, amounts and TDS never change; held, paid or cancelled is final' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status::text = 'TO_PAY' AND NEW.status::text IN ('PAYMENT_RECORDED', 'CANCELLED'))
    OR (OLD.status::text = 'PAYMENT_RECORDED' AND NEW.status::text IN ('PAID', 'TO_PAY'))) THEN
    RAISE EXCEPTION 'investor_payouts: % → % is not allowed', OLD.status, NEW.status USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status::text = 'PAYMENT_RECORDED' AND OLD.status::text = 'TO_PAY' THEN
    SELECT r.status::text INTO run_status FROM investor_payout_runs r WHERE r.id = NEW.run_id;
    IF run_status IS DISTINCT FROM 'APPROVED' THEN
      RAISE EXCEPTION 'investor_payouts: not paid before the run is approved' USING ERRCODE = 'P0001';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM investor_bank_accounts a WHERE a.id = NEW.bank_account_id AND a.investor_id = NEW.investor_id
                    AND a.verified_by IS NOT NULL AND a.retired_at IS NULL) THEN
      RAISE EXCEPTION 'investor_payouts: paid only into the investor''s verified, current account' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER investor_payouts_guard BEFORE INSERT OR UPDATE OR DELETE ON investor_payouts FOR EACH ROW EXECUTE FUNCTION investor_payouts_guard();
--> statement-breakpoint
CREATE TRIGGER investor_payouts_no_truncate BEFORE TRUNCATE ON investor_payouts FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
