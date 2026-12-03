CREATE TYPE "public"."investment_line_status" AS ENUM('DUE', 'IN_RUN', 'PAID', 'HELD', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."investment_money_mode" AS ENUM('BANK', 'CASH');--> statement-breakpoint
CREATE TYPE "public"."investment_status" AS ENUM('RECORDED', 'AWAITING_APPROVAL', 'CONFIRMED', 'MATURED', 'CLOSED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."investor_account_proof" AS ENUM('CANCELLED_CHEQUE', 'BANK_STATEMENT', 'TEST_TRANSFER');--> statement-breakpoint
CREATE TYPE "public"."investor_form" AS ENUM('INDIVIDUAL', 'HUF', 'FIRM', 'COMPANY', 'TRUST', 'NON_RESIDENT');--> statement-breakpoint
CREATE TYPE "public"."investor_hold_kind" AS ENUM('DEATH', 'KYC_EXPIRED', 'BANK_UNVERIFIED', 'DISPUTE', 'ATTACHMENT', 'OTHER');--> statement-breakpoint
CREATE TYPE "public"."investor_pan_status" AS ENUM('VALID', 'NONE', 'INOPERATIVE');--> statement-breakpoint
CREATE TYPE "public"."investor_relation" AS ENUM('MD_PARTNER_DIRECTOR', 'RELATIVE', 'MEMBER_SHAREHOLDER', 'OTHER_PERSON');--> statement-breakpoint
CREATE TYPE "public"."investor_status" AS ENUM('ACTIVE', 'DECEASED', 'CLOSED');--> statement-breakpoint
CREATE TYPE "public"."payout_frequency" AS ENUM('MONTHLY', 'QUARTERLY', 'HALF_YEARLY', 'YEARLY', 'AT_MATURITY');--> statement-breakpoint
ALTER TYPE "public"."account_kind" ADD VALUE 'INVESTOR_DEPOSIT';--> statement-breakpoint
ALTER TYPE "public"."account_kind" ADD VALUE 'TDS_PAYABLE';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'INVESTMENT_RECEIPT';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'INVESTMENT_CANCEL';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'INVESTOR_INTEREST';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'INVESTOR_PAYOUT';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'INVESTMENT_REPAYMENT';--> statement-breakpoint
CREATE TABLE "investment_schedule_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"investment_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"due_date" date NOT NULL,
	"pay_date" date NOT NULL,
	"days" integer NOT NULL,
	"interest_paise" bigint NOT NULL,
	"principal_paise" bigint NOT NULL,
	"basis" text NOT NULL,
	"status" "investment_line_status" DEFAULT 'DUE' NOT NULL,
	"tds_paise" bigint,
	"payout_run_id" uuid,
	"payout_id" uuid,
	"paid_on" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "investment_schedule_lines_seq" UNIQUE("investment_id","seq"),
	CONSTRAINT "investment_schedule_lines_amounts" CHECK ("investment_schedule_lines"."interest_paise" >= 0 AND "investment_schedule_lines"."principal_paise" >= 0 AND "investment_schedule_lines"."days" > 0 AND "investment_schedule_lines"."period_to" >= "investment_schedule_lines"."period_from" AND "investment_schedule_lines"."due_date" > "investment_schedule_lines"."period_to"),
	CONSTRAINT "investment_schedule_lines_tds" CHECK ("investment_schedule_lines"."tds_paise" IS NULL OR ("investment_schedule_lines"."tds_paise" >= 0 AND "investment_schedule_lines"."tds_paise" <= "investment_schedule_lines"."interest_paise"))
);
--> statement-breakpoint
CREATE TABLE "investments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ref" text NOT NULL,
	"investor_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"amount_paise" bigint NOT NULL,
	"rate_bps_per_year" integer NOT NULL,
	"card_rate_bps" integer,
	"tenure_months" integer NOT NULL,
	"frequency" "payout_frequency" NOT NULL,
	"terms" jsonb NOT NULL,
	"mode" "investment_money_mode" NOT NULL,
	"into_account_id" uuid NOT NULL,
	"payment_ref" text NOT NULL,
	"claimed_date" date NOT NULL,
	"receipt_date" date NOT NULL,
	"payout_account_id" uuid,
	"status" "investment_status" DEFAULT 'RECORDED' NOT NULL,
	"approval_request_id" uuid,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"money_date" date,
	"start_date" date,
	"maturity_date" date,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone,
	"receipt_transaction_id" uuid,
	"cancelled_by" uuid,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"renews_investment_id" uuid,
	"opening" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "investments_ref_unique" UNIQUE("ref"),
	CONSTRAINT "investments_ref" CHECK ("investments"."ref" ~ '^INVT[0-9]{5,}$'),
	CONSTRAINT "investments_amount" CHECK ("investments"."amount_paise" > 0),
	CONSTRAINT "investments_rate" CHECK ("investments"."rate_bps_per_year" BETWEEN 1 AND 10000 AND ("investments"."card_rate_bps" IS NULL OR "investments"."card_rate_bps" BETWEEN 1 AND 10000)),
	CONSTRAINT "investments_tenure" CHECK ("investments"."tenure_months" BETWEEN 1 AND 240),
	CONSTRAINT "investments_payment_ref" CHECK (length(trim("investments"."payment_ref")) BETWEEN 3 AND 60),
	CONSTRAINT "investments_two_person" CHECK ("investments"."confirmed_by" IS NULL OR "investments"."confirmed_by" <> "investments"."recorded_by"),
	CONSTRAINT "investments_confirmed" CHECK (("investments"."confirmed_by" IS NULL) = ("investments"."confirmed_at" IS NULL)
      AND ("investments"."confirmed_by" IS NULL) = ("investments"."money_date" IS NULL) AND ("investments"."money_date" IS NULL) = ("investments"."start_date" IS NULL)
      AND ("investments"."start_date" IS NULL) = ("investments"."maturity_date" IS NULL) AND ("investments"."maturity_date" IS NULL OR "investments"."maturity_date" > "investments"."start_date")
      AND ("investments"."status" NOT IN ('CONFIRMED', 'MATURED', 'CLOSED') OR "investments"."confirmed_by" IS NOT NULL)),
	CONSTRAINT "investments_receipt_posted" CHECK ("investments"."opening" OR ("investments"."confirmed_by" IS NULL) = ("investments"."receipt_transaction_id" IS NULL)),
	CONSTRAINT "investments_cancelled" CHECK (("investments"."cancelled_by" IS NULL) = ("investments"."cancelled_at" IS NULL) AND ("investments"."cancelled_by" IS NULL) = ("investments"."status" <> 'CANCELLED')
      AND ("investments"."cancelled_by" IS NULL OR length(trim(coalesce("investments"."cancel_reason", ''))) >= 3))
);
--> statement-breakpoint
CREATE TABLE "investor_bank_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"investor_id" uuid NOT NULL,
	"holder_name" text NOT NULL,
	"ciphertext" text NOT NULL,
	"lookup_hash" text NOT NULL,
	"last4" text NOT NULL,
	"ifsc" text NOT NULL,
	"bank_name" text NOT NULL,
	"proof_kind" "investor_account_proof" NOT NULL,
	"proof_file_key" text NOT NULL,
	"added_by" uuid NOT NULL,
	"verified_by" uuid,
	"verified_at" timestamp with time zone,
	"retired_by" uuid,
	"retired_at" timestamp with time zone,
	"retire_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "investor_bank_accounts_v2" CHECK ("investor_bank_accounts"."ciphertext" LIKE 'v2.%'),
	CONSTRAINT "investor_bank_accounts_hash" CHECK ("investor_bank_accounts"."lookup_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "investor_bank_accounts_last4" CHECK ("investor_bank_accounts"."last4" ~ '^[0-9A-Z]{4}$'),
	CONSTRAINT "investor_bank_accounts_ifsc" CHECK ("investor_bank_accounts"."ifsc" ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
	CONSTRAINT "investor_bank_accounts_holder" CHECK (length(trim("investor_bank_accounts"."holder_name")) BETWEEN 1 AND 120),
	CONSTRAINT "investor_bank_accounts_proof" CHECK (proof_file_key ~ '^investors/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$'),
	CONSTRAINT "investor_bank_accounts_two_person" CHECK ("investor_bank_accounts"."verified_by" IS NULL OR "investor_bank_accounts"."verified_by" <> "investor_bank_accounts"."added_by"),
	CONSTRAINT "investor_bank_accounts_verified" CHECK (("investor_bank_accounts"."verified_by" IS NULL) = ("investor_bank_accounts"."verified_at" IS NULL)),
	CONSTRAINT "investor_bank_accounts_retired" CHECK (("investor_bank_accounts"."retired_by" IS NULL) = ("investor_bank_accounts"."retired_at" IS NULL) AND ("investor_bank_accounts"."retired_by" IS NULL OR length(trim(coalesce("investor_bank_accounts"."retire_reason", ''))) >= 3))
);
--> statement-breakpoint
CREATE TABLE "investor_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"investor_id" uuid NOT NULL,
	"kind" "investor_hold_kind" NOT NULL,
	"note" text NOT NULL,
	"placed_by" uuid NOT NULL,
	"placed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cleared_by" uuid,
	"cleared_at" timestamp with time zone,
	"clear_note" text,
	CONSTRAINT "investor_holds_note" CHECK (length(trim("investor_holds"."note")) BETWEEN 3 AND 1000),
	CONSTRAINT "investor_holds_cleared" CHECK (("investor_holds"."cleared_by" IS NULL) = ("investor_holds"."cleared_at" IS NULL) AND ("investor_holds"."cleared_by" IS NULL OR length(trim(coalesce("investor_holds"."clear_note", ''))) >= 3)),
	CONSTRAINT "investor_holds_two_person" CHECK ("investor_holds"."cleared_by" IS NULL OR "investor_holds"."cleared_by" <> "investor_holds"."placed_by")
);
--> statement-breakpoint
CREATE TABLE "investors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ref" text NOT NULL,
	"full_name" text NOT NULL,
	"phone" text NOT NULL,
	"email" text,
	"branch_id" uuid NOT NULL,
	"relation" "investor_relation" NOT NULL,
	"form" "investor_form" NOT NULL,
	"date_of_birth" date,
	"pan_ciphertext" text,
	"pan_hash" text,
	"pan_last4" text,
	"nominee_name" text,
	"nominee_relation" text,
	"nominee_phone" text,
	"kyc_file_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"kyc_verified_by" uuid,
	"kyc_verified_at" timestamp with time zone,
	"whatsapp_consent_at" timestamp with time zone,
	"whatsapp_consent_by" uuid,
	"agent" jsonb,
	"pan_status" "investor_pan_status" DEFAULT 'NONE' NOT NULL,
	"tds_rate_bps" integer,
	"form15_fy" date,
	"form15_file_key" text,
	"lower_cert_rate_bps" integer,
	"lower_cert_from" date,
	"lower_cert_to" date,
	"tds_set_by" uuid,
	"tds_set_at" timestamp with time zone,
	"status" "investor_status" DEFAULT 'ACTIVE' NOT NULL,
	"died_on" date,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "investors_ref_unique" UNIQUE("ref"),
	CONSTRAINT "investors_ref" CHECK ("investors"."ref" ~ '^INV[0-9]{4,}$'),
	CONSTRAINT "investors_name" CHECK (length(trim("investors"."full_name")) BETWEEN 2 AND 120),
	CONSTRAINT "investors_phone" CHECK ("investors"."phone" ~ '^[6-9][0-9]{9}$'),
	CONSTRAINT "investors_email" CHECK ("investors"."email" IS NULL OR "investors"."email" ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
	CONSTRAINT "investors_pan" CHECK (("investors"."pan_ciphertext" IS NULL) = ("investors"."pan_hash" IS NULL) AND ("investors"."pan_hash" IS NULL) = ("investors"."pan_last4" IS NULL)
      AND ("investors"."pan_ciphertext" IS NULL OR "investors"."pan_ciphertext" LIKE 'v2.%') AND ("investors"."pan_last4" IS NULL OR "investors"."pan_last4" ~ '^[0-9]{3}[A-Z]$')
      AND ("investors"."pan_status" = 'NONE' OR "investors"."pan_hash" IS NOT NULL)),
	CONSTRAINT "investors_kyc_keys" CHECK (array_length(kyc_file_keys, 1) IS NULL OR array_to_string(kyc_file_keys, '|') ~ '^investors/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp|pdf)(\|investors/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp|pdf))*$'),
	CONSTRAINT "investors_form15_key" CHECK (form15_file_key IS NULL OR form15_file_key ~ '^investors/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$'),
	CONSTRAINT "investors_kyc_two_person" CHECK ("investors"."kyc_verified_by" IS NULL OR "investors"."kyc_verified_by" <> "investors"."created_by"),
	CONSTRAINT "investors_kyc_verified" CHECK (("investors"."kyc_verified_by" IS NULL) = ("investors"."kyc_verified_at" IS NULL)),
	CONSTRAINT "investors_consent" CHECK (("investors"."whatsapp_consent_at" IS NULL) = ("investors"."whatsapp_consent_by" IS NULL)),
	CONSTRAINT "investors_tds_rate" CHECK ("investors"."tds_rate_bps" IS NULL OR "investors"."tds_rate_bps" BETWEEN 0 AND 10000),
	CONSTRAINT "investors_lower_cert" CHECK (("investors"."lower_cert_rate_bps" IS NULL) = ("investors"."lower_cert_from" IS NULL) AND ("investors"."lower_cert_from" IS NULL) = ("investors"."lower_cert_to" IS NULL)
      AND ("investors"."lower_cert_rate_bps" IS NULL OR ("investors"."lower_cert_rate_bps" BETWEEN 0 AND 10000 AND "investors"."lower_cert_to" >= "investors"."lower_cert_from"))),
	CONSTRAINT "investors_form15_fy" CHECK ("investors"."form15_fy" IS NULL OR (extract(month from "investors"."form15_fy") = 4 AND extract(day from "investors"."form15_fy") = 1)),
	CONSTRAINT "investors_tds_set" CHECK (("investors"."tds_set_by" IS NULL) = ("investors"."tds_set_at" IS NULL)),
	CONSTRAINT "investors_death" CHECK (("investors"."status" = 'DECEASED') = ("investors"."died_on" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "ledger_accounts" DROP CONSTRAINT "ledger_accounts_kind_type";--> statement-breakpoint
ALTER TABLE "investment_schedule_lines" ADD CONSTRAINT "investment_schedule_lines_investment_id_investments_id_fk" FOREIGN KEY ("investment_id") REFERENCES "public"."investments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investments" ADD CONSTRAINT "investments_investor_id_investors_id_fk" FOREIGN KEY ("investor_id") REFERENCES "public"."investors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investments" ADD CONSTRAINT "investments_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investments" ADD CONSTRAINT "investments_into_account_id_ledger_accounts_id_fk" FOREIGN KEY ("into_account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investments" ADD CONSTRAINT "investments_payout_account_id_investor_bank_accounts_id_fk" FOREIGN KEY ("payout_account_id") REFERENCES "public"."investor_bank_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investments" ADD CONSTRAINT "investments_approval_request_id_requests_id_fk" FOREIGN KEY ("approval_request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investments" ADD CONSTRAINT "investments_recorded_by_staff_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investments" ADD CONSTRAINT "investments_confirmed_by_staff_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investments" ADD CONSTRAINT "investments_receipt_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("receipt_transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investments" ADD CONSTRAINT "investments_cancelled_by_staff_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_bank_accounts" ADD CONSTRAINT "investor_bank_accounts_investor_id_investors_id_fk" FOREIGN KEY ("investor_id") REFERENCES "public"."investors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_bank_accounts" ADD CONSTRAINT "investor_bank_accounts_added_by_staff_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_bank_accounts" ADD CONSTRAINT "investor_bank_accounts_verified_by_staff_id_fk" FOREIGN KEY ("verified_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_bank_accounts" ADD CONSTRAINT "investor_bank_accounts_retired_by_staff_id_fk" FOREIGN KEY ("retired_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_holds" ADD CONSTRAINT "investor_holds_investor_id_investors_id_fk" FOREIGN KEY ("investor_id") REFERENCES "public"."investors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_holds" ADD CONSTRAINT "investor_holds_placed_by_staff_id_fk" FOREIGN KEY ("placed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investor_holds" ADD CONSTRAINT "investor_holds_cleared_by_staff_id_fk" FOREIGN KEY ("cleared_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investors" ADD CONSTRAINT "investors_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investors" ADD CONSTRAINT "investors_kyc_verified_by_staff_id_fk" FOREIGN KEY ("kyc_verified_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investors" ADD CONSTRAINT "investors_whatsapp_consent_by_staff_id_fk" FOREIGN KEY ("whatsapp_consent_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investors" ADD CONSTRAINT "investors_tds_set_by_staff_id_fk" FOREIGN KEY ("tds_set_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investors" ADD CONSTRAINT "investors_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "investment_schedule_lines_pay_idx" ON "investment_schedule_lines" USING btree ("pay_date","status");--> statement-breakpoint
CREATE INDEX "investments_investor_idx" ON "investments" USING btree ("investor_id");--> statement-breakpoint
CREATE INDEX "investments_status_idx" ON "investments" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "investor_bank_accounts_live" ON "investor_bank_accounts" USING btree ("investor_id","lookup_hash") WHERE "investor_bank_accounts"."retired_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "investor_bank_accounts_one_verified" ON "investor_bank_accounts" USING btree ("investor_id") WHERE "investor_bank_accounts"."retired_at" IS NULL AND "investor_bank_accounts"."verified_at" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "investor_holds_open_kind" ON "investor_holds" USING btree ("investor_id","kind") WHERE "investor_holds"."cleared_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "investors_pan_once" ON "investors" USING btree ("pan_hash") WHERE "investors"."pan_hash" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_kind_type" CHECK ("ledger_accounts"."kind"::text = 'OTHER'
      OR ("ledger_accounts"."kind"::text IN ('CASH', 'BANK', 'LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE', 'STOCK_GOLD', 'PENAL_RECEIVABLE', 'FEE_RECEIVABLE', 'TAKEOVER_RECEIVABLE') AND "ledger_accounts"."type"::text = 'ASSET')
      OR ("ledger_accounts"."kind"::text IN ('IPM', 'SUSPENSE') AND "ledger_accounts"."type"::text IN ('ASSET', 'LIABILITY'))
      OR ("ledger_accounts"."kind"::text IN ('INTEREST_INCOME', 'PENAL_INCOME', 'FEE_INCOME', 'INTEREST_WAIVED') AND "ledger_accounts"."type"::text = 'INCOME')
      OR ("ledger_accounts"."kind"::text IN ('CUSTOMER_PAYABLE', 'GST_PAYABLE', 'PLEDGE_LOAN', 'INTEREST_PAYABLE', 'INVESTOR_DEPOSIT', 'TDS_PAYABLE') AND "ledger_accounts"."type"::text = 'LIABILITY')
      OR ("ledger_accounts"."kind"::text = 'INTEREST_EXPENSE' AND "ledger_accounts"."type"::text = 'EXPENSE')
      OR ("ledger_accounts"."kind"::text = 'ROUNDING' AND "ledger_accounts"."type"::text IN ('INCOME', 'EXPENSE')));--> statement-breakpoint
INSERT INTO request_types (code) VALUES ('INVESTMENT_IN');
--> statement-breakpoint
-- Placeholder chain: one MD (≠ the recorder). The service raises it only when investments.approvalLimits asks for an MD or the rate is off the card.
INSERT INTO approval_chain_versions (request_type, version, definition, note) VALUES
  ('INVESTMENT_IN', 1, '{"schemaVersion":1,"steps":[{"code":"MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","differentFrom":["RAISER"]}]}'::jsonb,
   'Placeholder chain (Stage 7 · D, 4 Dec 2026): one MD approves accepting the investment (raised only when investments.approvalLimits or a rate off the card asks for it). An MD may change it.');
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
  ELSIF NEW.subject_type::text <> 'CUSTOMER' THEN
    RAISE EXCEPTION 'requests: this kind of request is about a customer' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- investors: never deleted; the ref, who entered and when never change; KYC verified by someone else (CHECK).
CREATE FUNCTION investors_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'investors: never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.ref, NEW.created_by, NEW.created_at) IS DISTINCT FROM (OLD.ref, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'investors: the ref and who entered the investor never change' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status::text = 'DECEASED' AND NEW.status::text <> 'DECEASED' THEN
    RAISE EXCEPTION 'investors: a death once recorded is not undone' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER investors_guard BEFORE UPDATE OR DELETE ON investors FOR EACH ROW EXECUTE FUNCTION investors_guard();
--> statement-breakpoint
CREATE TRIGGER investors_no_truncate BEFORE TRUNCATE ON investors FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
--> statement-breakpoint
-- investor_holds: never deleted; what was placed never changes; cleared once (by someone else — CHECK), now.
CREATE FUNCTION investor_holds_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'investor_holds: never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.cleared_at IS NOT NULL THEN RAISE EXCEPTION 'investor_holds: a hold starts open' USING ERRCODE = 'P0001'; END IF;
    RETURN NEW;
  END IF;
  IF (NEW.investor_id, NEW.kind, NEW.note, NEW.placed_by, NEW.placed_at) IS DISTINCT FROM (OLD.investor_id, OLD.kind, OLD.note, OLD.placed_by, OLD.placed_at)
     OR OLD.cleared_at IS NOT NULL OR NEW.cleared_at IS NULL OR NEW.cleared_at <> now() THEN
    RAISE EXCEPTION 'investor_holds: a hold is only cleared, once' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER investor_holds_guard BEFORE INSERT OR UPDATE OR DELETE ON investor_holds FOR EACH ROW EXECUTE FUNCTION investor_holds_guard();
--> statement-breakpoint
CREATE TRIGGER investor_holds_no_truncate BEFORE TRUNCATE ON investor_holds FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
--> statement-breakpoint
-- investor_bank_accounts: never deleted; the account itself never changes; verified once, retired once.
CREATE FUNCTION investor_bank_accounts_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'investor_bank_accounts: never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.verified_at IS NOT NULL OR NEW.retired_at IS NOT NULL THEN RAISE EXCEPTION 'investor_bank_accounts: an account starts unverified' USING ERRCODE = 'P0001'; END IF;
    RETURN NEW;
  END IF;
  IF (NEW.investor_id, NEW.holder_name, NEW.ciphertext, NEW.lookup_hash, NEW.last4, NEW.ifsc, NEW.bank_name, NEW.proof_kind, NEW.proof_file_key, NEW.added_by, NEW.created_at)
     IS DISTINCT FROM (OLD.investor_id, OLD.holder_name, OLD.ciphertext, OLD.lookup_hash, OLD.last4, OLD.ifsc, OLD.bank_name, OLD.proof_kind, OLD.proof_file_key, OLD.added_by, OLD.created_at)
     OR (OLD.verified_at IS NOT NULL AND (NEW.verified_by, NEW.verified_at) IS DISTINCT FROM (OLD.verified_by, OLD.verified_at))
     OR (OLD.retired_at IS NOT NULL AND (NEW.retired_by, NEW.retired_at, NEW.retire_reason) IS DISTINCT FROM (OLD.retired_by, OLD.retired_at, OLD.retire_reason)) THEN
    RAISE EXCEPTION 'investor_bank_accounts: an account is only verified once and retired once' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER investor_bank_accounts_guard BEFORE INSERT OR UPDATE OR DELETE ON investor_bank_accounts FOR EACH ROW EXECUTE FUNCTION investor_bank_accounts_guard();
--> statement-breakpoint
CREATE TRIGGER investor_bank_accounts_no_truncate BEFORE TRUNCATE ON investor_bank_accounts FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
--> statement-breakpoint
-- investments: never deleted; recorded by one person and confirmed by another (CHECK); what was recorded never changes;
-- an investment waiting on its INVESTMENT_IN request is confirmed only once that request is completed; once confirmed,
-- the terms, dates and receipt never change; the status moves only forward.
CREATE FUNCTION investments_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'investments: never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text <> 'RECORDED' AND NOT (NEW.opening AND NEW.status::text = 'CONFIRMED') THEN
      RAISE EXCEPTION 'investments: an investment starts recorded' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.ref, NEW.investor_id, NEW.branch_id, NEW.amount_paise, NEW.rate_bps_per_year, NEW.card_rate_bps, NEW.tenure_months, NEW.frequency, NEW.terms,
      NEW.mode, NEW.into_account_id, NEW.payment_ref, NEW.claimed_date, NEW.receipt_date, NEW.recorded_by, NEW.recorded_at, NEW.opening, NEW.renews_investment_id)
     IS DISTINCT FROM (OLD.ref, OLD.investor_id, OLD.branch_id, OLD.amount_paise, OLD.rate_bps_per_year, OLD.card_rate_bps, OLD.tenure_months, OLD.frequency, OLD.terms,
      OLD.mode, OLD.into_account_id, OLD.payment_ref, OLD.claimed_date, OLD.receipt_date, OLD.recorded_by, OLD.recorded_at, OLD.opening, OLD.renews_investment_id) THEN
    RAISE EXCEPTION 'investments: what was recorded never changes (a correction is a cancel and a new investment)' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.confirmed_at IS NOT NULL AND (NEW.confirmed_by, NEW.confirmed_at, NEW.money_date, NEW.start_date, NEW.maturity_date, NEW.receipt_transaction_id)
     IS DISTINCT FROM (OLD.confirmed_by, OLD.confirmed_at, OLD.money_date, OLD.start_date, OLD.maturity_date, OLD.receipt_transaction_id) THEN
    RAISE EXCEPTION 'investments: a confirmed investment''s terms are frozen' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.approval_request_id IS NOT NULL AND NEW.approval_request_id IS DISTINCT FROM OLD.approval_request_id THEN
    RAISE EXCEPTION 'investments: the approval request never changes' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.confirmed_at IS NULL AND NEW.confirmed_at IS NOT NULL AND NEW.approval_request_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM requests r WHERE r.id = NEW.approval_request_id AND r.status::text = 'COMPLETED') THEN
    RAISE EXCEPTION 'investments: not confirmed before an MD approves it' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status::text = 'RECORDED' AND NEW.status::text IN ('AWAITING_APPROVAL', 'CONFIRMED', 'CANCELLED'))
    OR (OLD.status::text = 'AWAITING_APPROVAL' AND NEW.status::text IN ('CONFIRMED', 'CANCELLED'))
    OR (OLD.status::text = 'CONFIRMED' AND NEW.status::text IN ('MATURED', 'CLOSED', 'CANCELLED'))
    OR (OLD.status::text = 'MATURED' AND NEW.status::text = 'CLOSED')) THEN
    RAISE EXCEPTION 'investments: % → % is not allowed', OLD.status, NEW.status USING ERRCODE = 'P0001';
  END IF;
  IF OLD.cancelled_at IS NOT NULL AND (NEW.cancelled_by, NEW.cancelled_at, NEW.cancel_reason) IS DISTINCT FROM (OLD.cancelled_by, OLD.cancelled_at, OLD.cancel_reason) THEN
    RAISE EXCEPTION 'investments: cancelled once' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER investments_guard BEFORE INSERT OR UPDATE OR DELETE ON investments FOR EACH ROW EXECUTE FUNCTION investments_guard();
--> statement-breakpoint
CREATE TRIGGER investments_no_truncate BEFORE TRUNCATE ON investments FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
--> statement-breakpoint
-- investment_schedule_lines: never deleted; added only for a confirmed investment; the amounts and dates never change.
CREATE FUNCTION investment_schedule_lines_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'investment_schedule_lines: never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM investments i WHERE i.id = NEW.investment_id AND i.status::text = 'CONFIRMED') OR NEW.status::text <> 'DUE' THEN
      RAISE EXCEPTION 'investment_schedule_lines: lines are added, due, to a confirmed investment' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.investment_id, NEW.seq, NEW.period_from, NEW.period_to, NEW.due_date, NEW.pay_date, NEW.days, NEW.interest_paise, NEW.principal_paise, NEW.basis, NEW.created_at)
     IS DISTINCT FROM (OLD.investment_id, OLD.seq, OLD.period_from, OLD.period_to, OLD.due_date, OLD.pay_date, OLD.days, OLD.interest_paise, OLD.principal_paise, OLD.basis, OLD.created_at)
     OR OLD.status::text IN ('PAID', 'CANCELLED') THEN
    RAISE EXCEPTION 'investment_schedule_lines: a line''s amounts and dates never change; a paid or cancelled line is final' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER investment_schedule_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON investment_schedule_lines FOR EACH ROW EXECUTE FUNCTION investment_schedule_lines_guard();
--> statement-breakpoint
CREATE TRIGGER investment_schedule_lines_no_truncate BEFORE TRUNCATE ON investment_schedule_lines FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
