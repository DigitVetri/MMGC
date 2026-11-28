CREATE TYPE "public"."appraisal_status" AS ENUM('DRAFT', 'COMPLETED', 'USED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."gold_lot_location" AS ENUM('COUNTER', 'LOCKER', 'STAFF', 'INSTITUTION', 'CUSTOMER');--> statement-breakpoint
CREATE TYPE "public"."gold_lot_owner_kind" AS ENUM('LOAN', 'STOCK', 'PLEDGE');--> statement-breakpoint
CREATE TYPE "public"."gold_lot_status" AS ENUM('UNDER_LOAN', 'IN_TRANSIT', 'PLEDGED_OUT', 'FOR_SALE', 'RELEASED');--> statement-breakpoint
CREATE TYPE "public"."purity_test_method" AS ENUM('TOUCHSTONE', 'XRF', 'ACID', 'OTHER');--> statement-breakpoint
CREATE TYPE "public"."template_kind" AS ENUM('LOAN_AGREEMENT', 'APPRAISAL_SLIP', 'PAYOUT_RECEIPT');--> statement-breakpoint
CREATE TYPE "public"."request_action" AS ENUM('SUBMITTED', 'APPROVED', 'RETURNED', 'REJECTED', 'RESUBMITTED', 'REASSIGNED', 'ESCALATED', 'STEP_SKIPPED', 'POLICY_APPROVED', 'CANCELLED', 'COMPLETED');--> statement-breakpoint
CREATE TYPE "public"."request_status" AS ENUM('PENDING', 'RETURNED', 'COMPLETED', 'REJECTED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."step_decision" AS ENUM('APPROVED', 'RETURNED', 'REJECTED');--> statement-breakpoint
CREATE TYPE "public"."step_kind" AS ENUM('CHECK', 'APPROVE', 'PAYOUT_PREPARE', 'PAYOUT_CHECK');--> statement-breakpoint
CREATE TYPE "public"."account_kind" AS ENUM('CASH', 'BANK', 'IPM', 'LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE', 'INTEREST_INCOME', 'PENAL_INCOME', 'SUSPENSE', 'OTHER');--> statement-breakpoint
CREATE TYPE "public"."account_type" AS ENUM('ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE');--> statement-breakpoint
CREATE TYPE "public"."ledger_side" AS ENUM('DR', 'CR');--> statement-breakpoint
CREATE TYPE "public"."ledger_txn_kind" AS ENUM('DISBURSAL', 'PAYMENT', 'REVERSAL', 'ADJUSTMENT', 'OPENING');--> statement-breakpoint
CREATE TYPE "public"."payout_mode" AS ENUM('CASH', 'BANK', 'UPI');--> statement-breakpoint
CREATE TYPE "public"."payout_status" AS ENUM('PREPARED', 'PAID', 'CANCELLED');--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'APPRAISAL_COMPLETED';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'REQUEST_RAISED';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'REQUEST_DECIDED';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'LOAN_BOOKED';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'LOAN_DOCUMENT_GENERATED';--> statement-breakpoint
ALTER TYPE "public"."document_type" ADD VALUE 'LOAN_AGREEMENT';--> statement-breakpoint
ALTER TYPE "public"."document_type" ADD VALUE 'APPRAISAL_SLIP';--> statement-breakpoint
ALTER TYPE "public"."document_type" ADD VALUE 'PAYOUT_RECEIPT';--> statement-breakpoint
ALTER TYPE "public"."document_type" ADD VALUE 'PAYMENT_PROOF';--> statement-breakpoint
CREATE TABLE "loan_gold_rates" (
	"loan_id" uuid NOT NULL,
	"purity" integer NOT NULL,
	"gold_rate_id" uuid NOT NULL,
	CONSTRAINT "loan_gold_rates_loan_id_purity_pk" PRIMARY KEY("loan_id","purity")
);
--> statement-breakpoint
CREATE TABLE "appraisal_gold_rates" (
	"appraisal_id" uuid NOT NULL,
	"purity" integer NOT NULL,
	"gold_rate_id" uuid NOT NULL,
	CONSTRAINT "appraisal_gold_rates_appraisal_id_purity_pk" PRIMARY KEY("appraisal_id","purity")
);
--> statement-breakpoint
CREATE TABLE "appraisals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"status" "appraisal_status" DEFAULT 'DRAFT' NOT NULL,
	"appraiser_staff_id" uuid NOT NULL,
	"rate_date" date,
	"valuation" jsonb,
	"eligibility" jsonb,
	"total_net_mg" integer,
	"metal_value_paise" bigint,
	"completed_at" timestamp with time zone,
	"cancel_reason" text,
	"notes" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "appraisals_completed" CHECK ("appraisals"."status" NOT IN ('COMPLETED', 'USED') OR ("appraisals"."completed_at" IS NOT NULL AND "appraisals"."rate_date" IS NOT NULL
      AND "appraisals"."valuation" IS NOT NULL AND "appraisals"."eligibility" IS NOT NULL AND "appraisals"."total_net_mg" IS NOT NULL AND "appraisals"."metal_value_paise" IS NOT NULL)),
	CONSTRAINT "appraisals_draft" CHECK ("appraisals"."status" <> 'DRAFT' OR "appraisals"."completed_at" IS NULL),
	CONSTRAINT "appraisals_cancelled" CHECK (("appraisals"."status" = 'CANCELLED') = ("appraisals"."cancel_reason" IS NOT NULL)),
	CONSTRAINT "appraisals_values" CHECK (("appraisals"."total_net_mg" IS NULL OR "appraisals"."total_net_mg" >= 0) AND ("appraisals"."metal_value_paise" IS NULL OR "appraisals"."metal_value_paise" >= 0))
);
--> statement-breakpoint
CREATE TABLE "gold_lots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lot_no" text NOT NULL,
	"owner_kind" "gold_lot_owner_kind" NOT NULL,
	"customer_id" uuid,
	"branch_id" uuid NOT NULL,
	"status" "gold_lot_status" DEFAULT 'UNDER_LOAN' NOT NULL,
	"reference_gross_mg" integer NOT NULL,
	"reference_net_mg" integer NOT NULL,
	"reference_photo_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"location" "gold_lot_location" DEFAULT 'COUNTER' NOT NULL,
	"location_ref" text,
	"holder_staff_id" uuid,
	"frozen" boolean DEFAULT false NOT NULL,
	"frozen_reason" text,
	"frozen_at" timestamp with time zone,
	"frozen_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gold_lots_lot_no_unique" UNIQUE("lot_no"),
	CONSTRAINT "gold_lots_lot_no" CHECK ("gold_lots"."lot_no" ~ '^LOT[0-9]{6,}$'),
	CONSTRAINT "gold_lots_weights" CHECK ("gold_lots"."reference_net_mg" > 0 AND "gold_lots"."reference_net_mg" <= "gold_lots"."reference_gross_mg"),
	CONSTRAINT "gold_lots_frozen" CHECK ("gold_lots"."frozen" = ("gold_lots"."frozen_reason" IS NOT NULL AND "gold_lots"."frozen_at" IS NOT NULL)),
	CONSTRAINT "gold_lots_frozen_reason" CHECK ("gold_lots"."frozen_reason" IS NULL OR length(trim("gold_lots"."frozen_reason")) > 0),
	CONSTRAINT "gold_lots_loan_customer" CHECK ("gold_lots"."owner_kind" <> 'LOAN' OR "gold_lots"."customer_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "jewels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"appraisal_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"gold_lot_id" uuid,
	"description" text NOT NULL,
	"category" text NOT NULL,
	"photo_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"photo_sha256" text,
	"gross_mg" integer NOT NULL,
	"stone_mg" integer DEFAULT 0 NOT NULL,
	"net_mg" integer NOT NULL,
	"declared_purity_ppt" integer,
	"tested_purity_ppt" integer NOT NULL,
	"purity_ppt" integer NOT NULL,
	"test_method" "purity_test_method" NOT NULL,
	"purity_override_reason" text,
	"huid" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "jewels_appraisal_line" UNIQUE("appraisal_id","line_no"),
	CONSTRAINT "jewels_line" CHECK ("jewels"."line_no" >= 1),
	CONSTRAINT "jewels_weights" CHECK ("jewels"."gross_mg" > 0 AND "jewels"."stone_mg" >= 0 AND "jewels"."stone_mg" < "jewels"."gross_mg" AND "jewels"."net_mg" = "jewels"."gross_mg" - "jewels"."stone_mg"),
	CONSTRAINT "jewels_purity" CHECK ("jewels"."tested_purity_ppt" BETWEEN 1 AND 999 AND "jewels"."purity_ppt" BETWEEN 1 AND 999
      AND ("jewels"."declared_purity_ppt" IS NULL OR "jewels"."declared_purity_ppt" BETWEEN 1 AND 999)),
	CONSTRAINT "jewels_purity_override" CHECK ("jewels"."purity_ppt" = "jewels"."tested_purity_ppt"
      OR ("jewels"."purity_override_reason" IS NOT NULL AND length(trim("jewels"."purity_override_reason")) > 0)),
	CONSTRAINT "jewels_huid" CHECK ("jewels"."huid" IS NULL OR "jewels"."huid" ~ '^[A-Z0-9]{6}$'),
	CONSTRAINT "jewels_category" CHECK ("jewels"."category" ~ '^[A-Z][A-Z0-9_]{1,29}$'),
	CONSTRAINT "jewels_description" CHECK (length(trim("jewels"."description")) > 0),
	CONSTRAINT "jewels_photo_hash" CHECK (photo_sha256 IS NULL OR photo_sha256 ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "document_template_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "template_kind" NOT NULL,
	"language" "customer_language" NOT NULL,
	"version" integer NOT NULL,
	"body" text NOT NULL,
	"is_draft" boolean NOT NULL,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_template_versions_key" UNIQUE("kind","language","version"),
	CONSTRAINT "document_template_versions_version" CHECK ("document_template_versions"."version" >= 1),
	CONSTRAINT "document_template_versions_body" CHECK (length(trim("document_template_versions"."body")) > 0)
);
--> statement-breakpoint
CREATE TABLE "approval_chain_versions" (
	"request_type" text NOT NULL,
	"version" integer NOT NULL,
	"definition" jsonb NOT NULL,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_chain_versions_request_type_version_pk" PRIMARY KEY("request_type","version"),
	CONSTRAINT "approval_chain_versions_version" CHECK ("approval_chain_versions"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"round" integer NOT NULL,
	"step_code" text NOT NULL,
	"step_kind" "step_kind" NOT NULL,
	"decision" "step_decision" NOT NULL,
	"decided_by" uuid,
	"raiser_staff_id" uuid NOT NULL,
	"reason" text,
	"policy_code" text,
	"policy_version" integer,
	"evidence" jsonb,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approvals_step" UNIQUE("request_id","round","step_code"),
	CONSTRAINT "approvals_two_person" CHECK ("approvals"."decided_by" IS NULL OR "approvals"."decided_by" <> "approvals"."raiser_staff_id"),
	CONSTRAINT "approvals_person_or_policy" CHECK (("approvals"."decided_by" IS NULL) = ("approvals"."policy_version" IS NOT NULL)),
	CONSTRAINT "approvals_policy" CHECK ("approvals"."policy_version" IS NULL OR ("approvals"."decision" = 'APPROVED' AND "approvals"."policy_code" IS NOT NULL AND "approvals"."evidence" IS NOT NULL)),
	CONSTRAINT "approvals_reason" CHECK ("approvals"."decision" = 'APPROVED' OR length(trim(coalesce("approvals"."reason", ''))) > 0)
);
--> statement-breakpoint
CREATE TABLE "request_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"action" "request_action" NOT NULL,
	"actor_staff_id" uuid,
	"round" integer NOT NULL,
	"from_step" text,
	"to_step" text,
	"from_status" "request_status",
	"to_status" "request_status",
	"reason" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "request_history_seq" UNIQUE("request_id","seq"),
	CONSTRAINT "request_history_seq_positive" CHECK ("request_history"."seq" >= 1),
	CONSTRAINT "request_history_reason" CHECK ("request_history"."action" NOT IN ('RETURNED', 'REJECTED', 'REASSIGNED', 'CANCELLED') OR length(trim(coalesce("request_history"."reason", ''))) > 0)
);
--> statement-breakpoint
CREATE TABLE "request_types" (
	"code" text PRIMARY KEY NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "request_types_code" CHECK ("request_types"."code" ~ '^[A-Z][A-Z0-9_]{1,39}$')
);
--> statement-breakpoint
CREATE TABLE "requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ref" text NOT NULL,
	"type" text NOT NULL,
	"chain_version" integer NOT NULL,
	"customer_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"status" "request_status" DEFAULT 'PENDING' NOT NULL,
	"round" integer DEFAULT 1 NOT NULL,
	"current_step" text,
	"assignee_role" "staff_role",
	"assignee_staff_id" uuid,
	"amount_paise" bigint,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"appraisal_id" uuid,
	"loan_id" uuid,
	"raised_by" uuid NOT NULL,
	"raised_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sla_due_at" timestamp with time zone,
	"escalation_level" integer DEFAULT 0 NOT NULL,
	"escalated_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "requests_ref_unique" UNIQUE("ref"),
	CONSTRAINT "requests_ref" CHECK ("requests"."ref" ~ '^REQ[0-9]{6,}$'),
	CONSTRAINT "requests_round" CHECK ("requests"."round" >= 1),
	CONSTRAINT "requests_pending_step" CHECK (("requests"."status" = 'PENDING') = ("requests"."current_step" IS NOT NULL)),
	CONSTRAINT "requests_pending_assignee" CHECK ("requests"."status" <> 'PENDING' OR "requests"."assignee_role" IS NOT NULL OR "requests"."assignee_staff_id" IS NOT NULL),
	CONSTRAINT "requests_closed" CHECK (("requests"."status" IN ('COMPLETED', 'REJECTED', 'CANCELLED')) = ("requests"."closed_at" IS NOT NULL)),
	CONSTRAINT "requests_amount" CHECK ("requests"."amount_paise" IS NULL OR "requests"."amount_paise" > 0),
	CONSTRAINT "requests_escalation" CHECK ("requests"."escalation_level" BETWEEN 0 AND 3)
);
--> statement-breakpoint
CREATE TABLE "ledger_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"type" "account_type" NOT NULL,
	"kind" "account_kind" NOT NULL,
	"concern_id" uuid,
	"branch_id" uuid,
	"loan_type" "loan_type",
	"bank_name" text,
	"bank_account_last4" text,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_accounts_code_unique" UNIQUE("code"),
	CONSTRAINT "ledger_accounts_code" CHECK ("ledger_accounts"."code" ~ '^[A-Z_]+(:[A-Za-z0-9_-]+)*$'),
	CONSTRAINT "ledger_accounts_name" CHECK (length(trim("ledger_accounts"."name")) > 0),
	CONSTRAINT "ledger_accounts_kind_type" CHECK ("ledger_accounts"."kind" = 'OTHER'
      OR ("ledger_accounts"."kind" IN ('CASH', 'BANK', 'IPM', 'LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE') AND "ledger_accounts"."type" = 'ASSET')
      OR ("ledger_accounts"."kind" IN ('INTEREST_INCOME', 'PENAL_INCOME') AND "ledger_accounts"."type" = 'INCOME')
      OR ("ledger_accounts"."kind" = 'SUSPENSE' AND "ledger_accounts"."type" = 'LIABILITY')),
	CONSTRAINT "ledger_accounts_cash_branch" CHECK ("ledger_accounts"."kind" <> 'CASH' OR "ledger_accounts"."branch_id" IS NOT NULL),
	CONSTRAINT "ledger_accounts_loan_dims" CHECK ("ledger_accounts"."kind" NOT IN ('LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE', 'INTEREST_INCOME', 'PENAL_INCOME')
      OR ("ledger_accounts"."concern_id" IS NOT NULL AND "ledger_accounts"."loan_type" IS NOT NULL)),
	CONSTRAINT "ledger_accounts_bank_last4" CHECK ("ledger_accounts"."bank_account_last4" IS NULL OR "ledger_accounts"."bank_account_last4" ~ '^[0-9]{4}$')
);
--> statement-breakpoint
CREATE TABLE "ledger_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"transaction_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"account_id" uuid NOT NULL,
	"side" "ledger_side" NOT NULL,
	"amount_paise" bigint NOT NULL,
	"loan_id" uuid,
	"memo" text,
	CONSTRAINT "ledger_entries_line" UNIQUE("transaction_id","line_no"),
	CONSTRAINT "ledger_entries_amount" CHECK ("ledger_entries"."amount_paise" > 0),
	CONSTRAINT "ledger_entries_line_positive" CHECK ("ledger_entries"."line_no" >= 1)
);
--> statement-breakpoint
CREATE TABLE "ledger_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"txn_no" bigserial NOT NULL,
	"kind" "ledger_txn_kind" NOT NULL,
	"business_date" date NOT NULL,
	"narration" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"concern_id" uuid,
	"loan_id" uuid,
	"source_type" text,
	"source_id" text,
	"reverses_id" uuid,
	"reason" text,
	"posted_by" uuid,
	"posted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_transactions_txn_no_unique" UNIQUE("txn_no"),
	CONSTRAINT "ledger_transactions_reverses_id_unique" UNIQUE("reverses_id"),
	CONSTRAINT "ledger_transactions_reversal" CHECK (("ledger_transactions"."kind" = 'REVERSAL') = ("ledger_transactions"."reverses_id" IS NOT NULL)),
	CONSTRAINT "ledger_transactions_reversal_reason" CHECK ("ledger_transactions"."kind" <> 'REVERSAL' OR length(trim(coalesce("ledger_transactions"."reason", ''))) > 0),
	CONSTRAINT "ledger_transactions_source" CHECK (("ledger_transactions"."source_type" IS NULL) = ("ledger_transactions"."source_id" IS NULL)),
	CONSTRAINT "ledger_transactions_narration" CHECK (length(trim("ledger_transactions"."narration")) > 0)
);
--> statement-breakpoint
CREATE TABLE "payouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"loan_id" uuid,
	"amount_paise" bigint NOT NULL,
	"mode" "payout_mode" NOT NULL,
	"reference" text,
	"proof_document_id" uuid,
	"source_account_id" uuid NOT NULL,
	"beneficiary_kyc_secret_id" uuid,
	"status" "payout_status" DEFAULT 'PREPARED' NOT NULL,
	"prepared_by" uuid NOT NULL,
	"prepared_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checked_by" uuid,
	"checked_at" timestamp with time zone,
	"cancelled_by" uuid,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"ledger_transaction_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payouts_ledger_transaction_id_unique" UNIQUE("ledger_transaction_id"),
	CONSTRAINT "payouts_amount" CHECK ("payouts"."amount_paise" > 0),
	CONSTRAINT "payouts_two_person" CHECK ("payouts"."checked_by" IS NULL OR "payouts"."checked_by" <> "payouts"."prepared_by"),
	CONSTRAINT "payouts_checked_pair" CHECK (("payouts"."checked_by" IS NULL) = ("payouts"."checked_at" IS NULL)),
	CONSTRAINT "payouts_paid" CHECK (("payouts"."status" = 'PAID') = ("payouts"."checked_by" IS NOT NULL AND "payouts"."ledger_transaction_id" IS NOT NULL AND "payouts"."loan_id" IS NOT NULL)),
	CONSTRAINT "payouts_cancelled" CHECK (("payouts"."status" = 'CANCELLED') = ("payouts"."cancelled_by" IS NOT NULL AND "payouts"."cancelled_at" IS NOT NULL
      AND length(trim(coalesce("payouts"."cancel_reason", ''))) > 0)),
	CONSTRAINT "payouts_reference" CHECK ("payouts"."mode" = 'CASH' OR length(trim(coalesce("payouts"."reference", ''))) > 0),
	CONSTRAINT "payouts_beneficiary" CHECK ("payouts"."beneficiary_kyc_secret_id" IS NULL OR "payouts"."mode" = 'BANK')
);
--> statement-breakpoint
CREATE TABLE "generated_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"kind" "template_kind" NOT NULL,
	"template_version_id" uuid,
	"is_draft" boolean NOT NULL,
	"appraisal_id" uuid,
	"payout_id" uuid,
	"data_sha256" text NOT NULL,
	"generated_by" uuid,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "generated_documents_document_id_unique" UNIQUE("document_id"),
	CONSTRAINT "generated_documents_hash" CHECK ("generated_documents"."data_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "generated_documents_agreement_template" CHECK ("generated_documents"."kind" <> 'LOAN_AGREEMENT' OR "generated_documents"."template_version_id" IS NOT NULL),
	CONSTRAINT "generated_documents_slip_appraisal" CHECK ("generated_documents"."kind" <> 'APPRAISAL_SLIP' OR "generated_documents"."appraisal_id" IS NOT NULL),
	CONSTRAINT "generated_documents_receipt_payout" CHECK ("generated_documents"."kind" <> 'PAYOUT_RECEIPT' OR "generated_documents"."payout_id" IS NOT NULL)
);
--> statement-breakpoint
DROP INDEX "documents_one_current";--> statement-breakpoint
ALTER TABLE "loans" ADD COLUMN "appraisal_id" uuid;--> statement-breakpoint
ALTER TABLE "loans" ADD COLUMN "gold_lot_id" uuid;--> statement-breakpoint
ALTER TABLE "loans" ADD COLUMN "agreement_template_id" uuid;--> statement-breakpoint
ALTER TABLE "loan_gold_rates" ADD CONSTRAINT "loan_gold_rates_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_gold_rates" ADD CONSTRAINT "loan_gold_rates_gold_rate_id_gold_rates_id_fk" FOREIGN KEY ("gold_rate_id") REFERENCES "public"."gold_rates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appraisal_gold_rates" ADD CONSTRAINT "appraisal_gold_rates_appraisal_id_appraisals_id_fk" FOREIGN KEY ("appraisal_id") REFERENCES "public"."appraisals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appraisal_gold_rates" ADD CONSTRAINT "appraisal_gold_rates_gold_rate_id_gold_rates_id_fk" FOREIGN KEY ("gold_rate_id") REFERENCES "public"."gold_rates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appraisals" ADD CONSTRAINT "appraisals_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appraisals" ADD CONSTRAINT "appraisals_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appraisals" ADD CONSTRAINT "appraisals_appraiser_staff_id_staff_id_fk" FOREIGN KEY ("appraiser_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lots" ADD CONSTRAINT "gold_lots_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lots" ADD CONSTRAINT "gold_lots_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lots" ADD CONSTRAINT "gold_lots_holder_staff_id_staff_id_fk" FOREIGN KEY ("holder_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lots" ADD CONSTRAINT "gold_lots_frozen_by_staff_id_fk" FOREIGN KEY ("frozen_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_lots" ADD CONSTRAINT "gold_lots_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jewels" ADD CONSTRAINT "jewels_appraisal_id_appraisals_id_fk" FOREIGN KEY ("appraisal_id") REFERENCES "public"."appraisals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jewels" ADD CONSTRAINT "jewels_gold_lot_id_gold_lots_id_fk" FOREIGN KEY ("gold_lot_id") REFERENCES "public"."gold_lots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jewels" ADD CONSTRAINT "jewels_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_template_versions" ADD CONSTRAINT "document_template_versions_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_chain_versions" ADD CONSTRAINT "approval_chain_versions_request_type_request_types_code_fk" FOREIGN KEY ("request_type") REFERENCES "public"."request_types"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_chain_versions" ADD CONSTRAINT "approval_chain_versions_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_request_id_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_decided_by_staff_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_raiser_staff_id_staff_id_fk" FOREIGN KEY ("raiser_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_history" ADD CONSTRAINT "request_history_request_id_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_history" ADD CONSTRAINT "request_history_actor_staff_id_staff_id_fk" FOREIGN KEY ("actor_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_type_request_types_code_fk" FOREIGN KEY ("type") REFERENCES "public"."request_types"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_assignee_staff_id_staff_id_fk" FOREIGN KEY ("assignee_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_appraisal_id_appraisals_id_fk" FOREIGN KEY ("appraisal_id") REFERENCES "public"."appraisals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_raised_by_staff_id_fk" FOREIGN KEY ("raised_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_chain_fk" FOREIGN KEY ("type","chain_version") REFERENCES "public"."approval_chain_versions"("request_type","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_concern_id_concerns_id_fk" FOREIGN KEY ("concern_id") REFERENCES "public"."concerns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_account_id_ledger_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_transactions_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_transactions_concern_id_concerns_id_fk" FOREIGN KEY ("concern_id") REFERENCES "public"."concerns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_transactions_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_transactions_reverses_id_ledger_transactions_id_fk" FOREIGN KEY ("reverses_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_transactions" ADD CONSTRAINT "ledger_transactions_posted_by_staff_id_fk" FOREIGN KEY ("posted_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_request_id_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_proof_document_id_documents_id_fk" FOREIGN KEY ("proof_document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_source_account_id_ledger_accounts_id_fk" FOREIGN KEY ("source_account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_beneficiary_kyc_secret_id_kyc_secrets_id_fk" FOREIGN KEY ("beneficiary_kyc_secret_id") REFERENCES "public"."kyc_secrets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_prepared_by_staff_id_fk" FOREIGN KEY ("prepared_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_checked_by_staff_id_fk" FOREIGN KEY ("checked_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_cancelled_by_staff_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_ledger_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("ledger_transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generated_documents" ADD CONSTRAINT "generated_documents_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generated_documents" ADD CONSTRAINT "generated_documents_template_version_id_document_template_versions_id_fk" FOREIGN KEY ("template_version_id") REFERENCES "public"."document_template_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generated_documents" ADD CONSTRAINT "generated_documents_appraisal_id_appraisals_id_fk" FOREIGN KEY ("appraisal_id") REFERENCES "public"."appraisals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generated_documents" ADD CONSTRAINT "generated_documents_payout_id_payouts_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."payouts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "generated_documents" ADD CONSTRAINT "generated_documents_generated_by_staff_id_fk" FOREIGN KEY ("generated_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "appraisals_customer_idx" ON "appraisals" USING btree ("customer_id","status");--> statement-breakpoint
CREATE INDEX "gold_lots_customer_idx" ON "gold_lots" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "gold_lots_branch_idx" ON "gold_lots" USING btree ("branch_id","status");--> statement-breakpoint
CREATE INDEX "jewels_photo_hash_idx" ON "jewels" USING btree ("photo_sha256");--> statement-breakpoint
CREATE INDEX "jewels_lot_idx" ON "jewels" USING btree ("gold_lot_id");--> statement-breakpoint
CREATE INDEX "approvals_decider_idx" ON "approvals" USING btree ("decided_by");--> statement-breakpoint
CREATE UNIQUE INDEX "requests_one_open_per_appraisal" ON "requests" USING btree ("appraisal_id") WHERE "requests"."appraisal_id" IS NOT NULL AND "requests"."status" IN ('PENDING', 'RETURNED');--> statement-breakpoint
CREATE INDEX "requests_role_pending_idx" ON "requests" USING btree ("assignee_role","branch_id") WHERE "requests"."status" = 'PENDING';--> statement-breakpoint
CREATE INDEX "requests_staff_pending_idx" ON "requests" USING btree ("assignee_staff_id") WHERE "requests"."status" = 'PENDING';--> statement-breakpoint
CREATE INDEX "requests_sla_idx" ON "requests" USING btree ("sla_due_at") WHERE "requests"."status" = 'PENDING';--> statement-breakpoint
CREATE INDEX "requests_customer_idx" ON "requests" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "ledger_entries_account_idx" ON "ledger_entries" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "ledger_entries_loan_idx" ON "ledger_entries" USING btree ("loan_id");--> statement-breakpoint
CREATE INDEX "ledger_transactions_loan_idx" ON "ledger_transactions" USING btree ("loan_id");--> statement-breakpoint
CREATE INDEX "ledger_transactions_date_idx" ON "ledger_transactions" USING btree ("business_date");--> statement-breakpoint
CREATE UNIQUE INDEX "payouts_one_live_per_request" ON "payouts" USING btree ("request_id") WHERE "payouts"."status" <> 'CANCELLED';--> statement-breakpoint
CREATE INDEX "payouts_status_idx" ON "payouts" USING btree ("status","branch_id");--> statement-breakpoint
CREATE INDEX "generated_documents_appraisal_idx" ON "generated_documents" USING btree ("appraisal_id");--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_appraisal_id_appraisals_id_fk" FOREIGN KEY ("appraisal_id") REFERENCES "public"."appraisals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_gold_lot_id_gold_lots_id_fk" FOREIGN KEY ("gold_lot_id") REFERENCES "public"."gold_lots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_agreement_template_id_document_template_versions_id_fk" FOREIGN KEY ("agreement_template_id") REFERENCES "public"."document_template_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "loans_one_open_per_lot" ON "loans" USING btree ("gold_lot_id") WHERE "loans"."gold_lot_id" IS NOT NULL AND "loans"."status" <> 'CLOSED';--> statement-breakpoint
CREATE UNIQUE INDEX "documents_one_current" ON "documents" USING btree ("customer_id","type") WHERE "documents"."superseded_at" IS NULL AND "documents"."loan_id" IS NULL
        AND "documents"."type" IN ('AADHAAR', 'PAN', 'PASSBOOK', 'CHEQUE', 'PHOTO', 'VOTER_ID', 'DRIVING_LICENCE', 'PASSPORT');--> statement-breakpoint
CREATE VIEW "public"."ledger_account_balances" AS (SELECT a.id AS account_id,
  COALESCE(SUM(e.amount_paise) FILTER (WHERE e.side = 'DR'), 0)::bigint AS debit_paise,
  COALESCE(SUM(e.amount_paise) FILTER (WHERE e.side = 'CR'), 0)::bigint AS credit_paise
  FROM ledger_accounts a LEFT JOIN ledger_entries e ON e.account_id = a.id GROUP BY a.id);