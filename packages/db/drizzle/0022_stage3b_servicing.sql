CREATE TYPE "public"."credit_entry_source" AS ENUM('PAYMENT_EXCESS', 'ADJUSTMENT', 'REFUND', 'REVERSAL');--> statement-breakpoint
CREATE TYPE "public"."payment_mode" AS ENUM('CASH', 'UPI', 'BANK');--> statement-breakpoint
CREATE TYPE "public"."policy_status" AS ENUM('ACTIVE', 'PAUSED');--> statement-breakpoint
CREATE TYPE "public"."policy_type" AS ENUM('TOP_UP', 'RENEWAL', 'REPEAT_CUSTOMER_GOLD_LOAN', 'INTEREST_UPI_POSTING');--> statement-breakpoint
CREATE TYPE "public"."purchase_source" AS ENUM('FRESH_APPRAISAL', 'LOAN_LOT');--> statement-breakpoint
CREATE TYPE "public"."purchase_status" AS ENUM('DRAFT', 'CONSENT_UPLOADED', 'CONSENT_CONFIRMED', 'SUBMITTED', 'COMPLETED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."vehicle_event_kind" AS ENUM('RECORDED', 'DETAILS_CHANGED', 'STATUS_CHANGED', 'HYPOTHECATION_NOTED');--> statement-breakpoint
CREATE TYPE "public"."vehicle_status" AS ENUM('WITH_CUSTOMER', 'REPOSSESSED', 'PARKED');--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'PAYMENT_RECEIVED';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'PAYMENT_REVERSED';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'CREDIT_HELD';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'CREDIT_USED';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'CREDIT_REFUNDED';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'LOAN_TOPPED_UP';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'LOAN_PART_RELEASED';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'LOAN_CLOSED';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'LOAN_RENEWED';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'GOLD_SOLD';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'VEHICLE_RECORDED';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'VEHICLE_STATUS_CHANGED';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'IMPORTED_SCHEME_ASSIGNED';--> statement-breakpoint
ALTER TYPE "public"."loan_event_kind" ADD VALUE 'REVERSAL';--> statement-breakpoint
ALTER TYPE "public"."loan_event_kind" ADD VALUE 'FEE_CHARGE';--> statement-breakpoint
ALTER TYPE "public"."document_category" ADD VALUE 'VEHICLE';--> statement-breakpoint
ALTER TYPE "public"."document_type" ADD VALUE 'PAYMENT_RECEIPT';--> statement-breakpoint
ALTER TYPE "public"."document_type" ADD VALUE 'CLOSURE_SLIP';--> statement-breakpoint
ALTER TYPE "public"."document_type" ADD VALUE 'TOPUP_ADDENDUM';--> statement-breakpoint
ALTER TYPE "public"."document_type" ADD VALUE 'PART_RELEASE_SLIP';--> statement-breakpoint
ALTER TYPE "public"."document_type" ADD VALUE 'PURCHASE_CONSENT';--> statement-breakpoint
ALTER TYPE "public"."document_type" ADD VALUE 'PURCHASE_SLIP';--> statement-breakpoint
ALTER TYPE "public"."document_type" ADD VALUE 'FORECLOSURE_QUOTE';--> statement-breakpoint
ALTER TYPE "public"."document_type" ADD VALUE 'VEHICLE_RC';--> statement-breakpoint
ALTER TYPE "public"."document_type" ADD VALUE 'VEHICLE_INSURANCE';--> statement-breakpoint
ALTER TYPE "public"."template_kind" ADD VALUE 'PAYMENT_RECEIPT';--> statement-breakpoint
ALTER TYPE "public"."template_kind" ADD VALUE 'CLOSURE_SLIP';--> statement-breakpoint
ALTER TYPE "public"."template_kind" ADD VALUE 'TOPUP_ADDENDUM';--> statement-breakpoint
ALTER TYPE "public"."template_kind" ADD VALUE 'PURCHASE_CONSENT';--> statement-breakpoint
ALTER TYPE "public"."template_kind" ADD VALUE 'PURCHASE_SLIP';--> statement-breakpoint
ALTER TYPE "public"."template_kind" ADD VALUE 'PART_RELEASE_SLIP';--> statement-breakpoint
ALTER TYPE "public"."template_kind" ADD VALUE 'FORECLOSURE_QUOTE';--> statement-breakpoint
ALTER TYPE "public"."request_action" ADD VALUE 'POLICY_ROUTED';--> statement-breakpoint
ALTER TYPE "public"."account_kind" ADD VALUE 'PENAL_RECEIVABLE';--> statement-breakpoint
ALTER TYPE "public"."account_kind" ADD VALUE 'FEE_RECEIVABLE';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'REFUND';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'FEE_CHARGE';--> statement-breakpoint
CREATE TABLE "customer_credit_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"concern_id" uuid NOT NULL,
	"delta_paise" bigint NOT NULL,
	"source" "credit_entry_source" NOT NULL,
	"source_id" uuid NOT NULL,
	"loan_id" uuid,
	"ledger_transaction_id" uuid,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_credit_entries_delta" CHECK ("customer_credit_entries"."delta_paise" <> 0),
	CONSTRAINT "customer_credit_entries_sign" CHECK ("customer_credit_entries"."source" = 'REVERSAL' OR ("customer_credit_entries"."delta_paise" > 0) = ("customer_credit_entries"."source" = 'PAYMENT_EXCESS'))
);
--> statement-breakpoint
CREATE TABLE "document_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "document_type" NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"loan_id" uuid,
	"customer_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_failed_at" timestamp with time zone,
	"last_failure_ref" text,
	"done_at" timestamp with time zone,
	"document_id" uuid,
	CONSTRAINT "document_jobs_attempts" CHECK ("document_jobs"."attempts" >= 0),
	CONSTRAINT "document_jobs_source_type" CHECK ("document_jobs"."source_type" ~ '^[a-z][a-z_]{1,39}$'),
	CONSTRAINT "document_jobs_done" CHECK ("document_jobs"."done_at" IS NULL OR "document_jobs"."document_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "emi_instalments" (
	"loan_id" uuid NOT NULL,
	"schedule_version" integer NOT NULL,
	"no" integer NOT NULL,
	"due_date" date NOT NULL,
	"principal_paise" bigint NOT NULL,
	"interest_paise" bigint NOT NULL,
	"emi_paise" bigint NOT NULL,
	CONSTRAINT "emi_instalments_loan_id_schedule_version_no_pk" PRIMARY KEY("loan_id","schedule_version","no"),
	CONSTRAINT "emi_instalments_no" CHECK ("emi_instalments"."no" >= 1),
	CONSTRAINT "emi_instalments_money" CHECK ("emi_instalments"."principal_paise" >= 0 AND "emi_instalments"."interest_paise" >= 0 AND "emi_instalments"."emi_paise" > 0),
	CONSTRAINT "emi_instalments_emi" CHECK ("emi_instalments"."emi_paise" = "emi_instalments"."principal_paise" + "emi_instalments"."interest_paise")
);
--> statement-breakpoint
CREATE TABLE "emi_schedules" (
	"loan_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"principal_paise" bigint NOT NULL,
	"tenure_months" integer NOT NULL,
	"terms" jsonb NOT NULL,
	"reason" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_txid" "xid8" DEFAULT pg_current_xact_id() NOT NULL,
	CONSTRAINT "emi_schedules_loan_id_version_pk" PRIMARY KEY("loan_id","version"),
	CONSTRAINT "emi_schedules_version" CHECK ("emi_schedules"."version" >= 1),
	CONSTRAINT "emi_schedules_principal" CHECK ("emi_schedules"."principal_paise" > 0),
	CONSTRAINT "emi_schedules_tenure" CHECK ("emi_schedules"."tenure_months" BETWEEN 1 AND 360),
	CONSTRAINT "emi_schedules_reason" CHECK (length(trim("emi_schedules"."reason")) > 0)
);
--> statement-breakpoint
CREATE TABLE "gold_purchases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ref" text NOT NULL,
	"customer_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"source" "purchase_source" NOT NULL,
	"appraisal_id" uuid,
	"source_loan_id" uuid,
	"lot_id" uuid,
	"rate_date" date NOT NULL,
	"valuation" jsonb NOT NULL,
	"gold_value_paise" bigint NOT NULL,
	"deduction_lines" jsonb NOT NULL,
	"deductions_paise" bigint NOT NULL,
	"loan_settlement_paise" bigint NOT NULL,
	"net_payable_paise" bigint NOT NULL,
	"shortfall_paise" bigint NOT NULL,
	"consent_document_id" uuid,
	"consent_uploaded_by" uuid,
	"consent_uploaded_at" timestamp with time zone,
	"consent_confirmed_by" uuid,
	"consent_confirmed_at" timestamp with time zone,
	"request_id" uuid,
	"payout_id" uuid,
	"lot_change_id" uuid,
	"status" "purchase_status" DEFAULT 'DRAFT' NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelled_by" uuid,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gold_purchases_ref_unique" UNIQUE("ref"),
	CONSTRAINT "gold_purchases_request_id_unique" UNIQUE("request_id"),
	CONSTRAINT "gold_purchases_payout_id_unique" UNIQUE("payout_id"),
	CONSTRAINT "gold_purchases_lot_change_id_unique" UNIQUE("lot_change_id"),
	CONSTRAINT "gold_purchases_ref" CHECK ("gold_purchases"."ref" ~ '^PUR[0-9]{6,}$'),
	CONSTRAINT "gold_purchases_source" CHECK (("gold_purchases"."source" = 'FRESH_APPRAISAL') = ("gold_purchases"."appraisal_id" IS NOT NULL)
      AND ("gold_purchases"."source" = 'LOAN_LOT') = ("gold_purchases"."source_loan_id" IS NOT NULL AND "gold_purchases"."lot_id" IS NOT NULL)),
	CONSTRAINT "gold_purchases_money" CHECK ("gold_purchases"."gold_value_paise" > 0 AND "gold_purchases"."deductions_paise" >= 0 AND "gold_purchases"."loan_settlement_paise" >= 0
      AND "gold_purchases"."net_payable_paise" >= 0 AND "gold_purchases"."shortfall_paise" >= 0 AND ("gold_purchases"."net_payable_paise" = 0 OR "gold_purchases"."shortfall_paise" = 0)),
	CONSTRAINT "gold_purchases_adds_up" CHECK ("gold_purchases"."gold_value_paise" - "gold_purchases"."deductions_paise" - "gold_purchases"."loan_settlement_paise" = "gold_purchases"."net_payable_paise" - "gold_purchases"."shortfall_paise"),
	CONSTRAINT "gold_purchases_consent_upload" CHECK (("gold_purchases"."consent_document_id" IS NULL) = ("gold_purchases"."consent_uploaded_by" IS NULL) AND ("gold_purchases"."consent_uploaded_by" IS NULL) = ("gold_purchases"."consent_uploaded_at" IS NULL)),
	CONSTRAINT "gold_purchases_consent_confirm" CHECK (("gold_purchases"."consent_confirmed_by" IS NULL) = ("gold_purchases"."consent_confirmed_at" IS NULL)
      AND ("gold_purchases"."consent_confirmed_by" IS NULL OR "gold_purchases"."consent_document_id" IS NOT NULL)),
	CONSTRAINT "gold_purchases_two_person" CHECK ("gold_purchases"."consent_confirmed_by" IS NULL OR "gold_purchases"."consent_confirmed_by" <> "gold_purchases"."consent_uploaded_by"),
	CONSTRAINT "gold_purchases_status" CHECK (("gold_purchases"."status" IN ('DRAFT') OR "gold_purchases"."consent_document_id" IS NOT NULL)
      AND ("gold_purchases"."status" NOT IN ('CONSENT_CONFIRMED', 'SUBMITTED', 'COMPLETED') OR "gold_purchases"."consent_confirmed_by" IS NOT NULL)
      AND ("gold_purchases"."status" NOT IN ('SUBMITTED', 'COMPLETED') OR "gold_purchases"."request_id" IS NOT NULL)
      AND ("gold_purchases"."status" <> 'COMPLETED' OR ("gold_purchases"."lot_id" IS NOT NULL AND "gold_purchases"."lot_change_id" IS NOT NULL AND ("gold_purchases"."payout_id" IS NOT NULL OR "gold_purchases"."net_payable_paise" = 0)))),
	CONSTRAINT "gold_purchases_cancelled" CHECK (("gold_purchases"."status" = 'CANCELLED') = ("gold_purchases"."cancelled_by" IS NOT NULL AND "gold_purchases"."cancelled_at" IS NOT NULL
      AND length(trim(coalesce("gold_purchases"."cancel_reason", ''))) > 0))
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"receipt_no" text NOT NULL,
	"concern_id" uuid NOT NULL,
	"loan_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"mode" "payment_mode" NOT NULL,
	"reference" text,
	"proof_document_id" uuid,
	"amount_paise" bigint NOT NULL,
	"interest_paise" bigint NOT NULL,
	"penal_paise" bigint NOT NULL,
	"principal_paise" bigint NOT NULL,
	"fees_paise" bigint NOT NULL,
	"excess_paise" bigint NOT NULL,
	"excess_disposition" text,
	"received_by" uuid NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"backdate_request_id" uuid,
	"loan_event_id" uuid NOT NULL,
	"ledger_transaction_id" uuid NOT NULL,
	"recognition_transaction_id" uuid,
	"reversed_by_request_id" uuid,
	"reversed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_receipt_no_unique" UNIQUE("receipt_no"),
	CONSTRAINT "payments_loan_event_id_unique" UNIQUE("loan_event_id"),
	CONSTRAINT "payments_ledger_transaction_id_unique" UNIQUE("ledger_transaction_id"),
	CONSTRAINT "payments_recognition_transaction_id_unique" UNIQUE("recognition_transaction_id"),
	CONSTRAINT "payments_reversed_by_request_id_unique" UNIQUE("reversed_by_request_id"),
	CONSTRAINT "payments_receipt_no" CHECK ("payments"."receipt_no" ~ '^[A-Z]{2,6}-R[0-9]{6,}$'),
	CONSTRAINT "payments_amount" CHECK ("payments"."amount_paise" > 0),
	CONSTRAINT "payments_buckets" CHECK ("payments"."interest_paise" >= 0 AND "payments"."penal_paise" >= 0 AND "payments"."principal_paise" >= 0 AND "payments"."fees_paise" >= 0 AND "payments"."excess_paise" >= 0),
	CONSTRAINT "payments_split_adds_up" CHECK ("payments"."interest_paise" + "payments"."penal_paise" + "payments"."principal_paise" + "payments"."fees_paise" + "payments"."excess_paise" = "payments"."amount_paise"),
	CONSTRAINT "payments_excess" CHECK (("payments"."excess_paise" = 0) = ("payments"."excess_disposition" IS NULL)),
	CONSTRAINT "payments_excess_disposition" CHECK ("payments"."excess_disposition" IS NULL OR "payments"."excess_disposition" IN ('CREDIT', 'REFUND')),
	CONSTRAINT "payments_reference" CHECK ("payments"."mode" = 'CASH' OR length(trim(coalesce("payments"."reference", ''))) > 0),
	CONSTRAINT "payments_reference_cash" CHECK ("payments"."mode" <> 'CASH' OR "payments"."reference" IS NULL),
	CONSTRAINT "payments_reversed" CHECK (("payments"."reversed_by_request_id" IS NULL) = ("payments"."reversed_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"type" "policy_type" NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "policies_code_unique" UNIQUE("code"),
	CONSTRAINT "policies_code" CHECK ("policies"."code" ~ '^[A-Z][A-Z0-9_]{1,39}$')
);
--> statement-breakpoint
CREATE TABLE "policy_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"policy_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"status" "policy_status" NOT NULL,
	"conditions" jsonb NOT NULL,
	"reason" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "policy_versions_version" CHECK ("policy_versions"."version" >= 1),
	CONSTRAINT "policy_versions_reason" CHECK (length(trim("policy_versions"."reason")) >= 3)
);
--> statement-breakpoint
CREATE TABLE "vehicle_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"kind" "vehicle_event_kind" NOT NULL,
	"status_before" "vehicle_status",
	"status_after" "vehicle_status",
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"note" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_txid" "xid8" DEFAULT pg_current_xact_id() NOT NULL,
	CONSTRAINT "vehicle_events_status" CHECK (("vehicle_events"."kind" = 'STATUS_CHANGED') = ("vehicle_events"."status_after" IS NOT NULL AND "vehicle_events"."status_before" IS NOT NULL)),
	CONSTRAINT "vehicle_events_status_note" CHECK ("vehicle_events"."kind" <> 'STATUS_CHANGED' OR length(trim(coalesce("vehicle_events"."note", ''))) > 0)
);
--> statement-breakpoint
CREATE TABLE "vehicles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid,
	"loan_id" uuid,
	"customer_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"reg_no" text NOT NULL,
	"make" text NOT NULL,
	"model" text NOT NULL,
	"year" integer NOT NULL,
	"chassis_no" text NOT NULL,
	"engine_no" text NOT NULL,
	"hypothecation_noted" boolean NOT NULL,
	"insurance_expiry" date,
	"status" "vehicle_status" DEFAULT 'WITH_CUSTOMER' NOT NULL,
	"location" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vehicles_request_id_unique" UNIQUE("request_id"),
	CONSTRAINT "vehicles_loan_id_unique" UNIQUE("loan_id"),
	CONSTRAINT "vehicles_reg_no" CHECK ("vehicles"."reg_no" ~ '^[A-Z0-9]{6,12}$'),
	CONSTRAINT "vehicles_chassis_no" CHECK ("vehicles"."chassis_no" ~ '^[A-Z0-9]{6,25}$'),
	CONSTRAINT "vehicles_engine_no" CHECK ("vehicles"."engine_no" ~ '^[A-Z0-9]{5,25}$'),
	CONSTRAINT "vehicles_year" CHECK ("vehicles"."year" BETWEEN 1950 AND 2100),
	CONSTRAINT "vehicles_text" CHECK (length(trim("vehicles"."make")) > 0 AND length(trim("vehicles"."model")) > 0),
	CONSTRAINT "vehicles_linked" CHECK ("vehicles"."request_id" IS NOT NULL OR "vehicles"."loan_id" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "ledger_accounts" DROP CONSTRAINT "ledger_accounts_kind_type";--> statement-breakpoint
ALTER TABLE "ledger_accounts" DROP CONSTRAINT "ledger_accounts_loan_dims";--> statement-breakpoint
ALTER TABLE "loans" ADD COLUMN "renewed_from_loan_id" uuid;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "policy_route" jsonb;--> statement-breakpoint
ALTER TABLE "generated_documents" ADD COLUMN "source_type" text;--> statement-breakpoint
ALTER TABLE "generated_documents" ADD COLUMN "source_id" uuid;--> statement-breakpoint
ALTER TABLE "customer_credit_entries" ADD CONSTRAINT "customer_credit_entries_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_credit_entries" ADD CONSTRAINT "customer_credit_entries_concern_id_concerns_id_fk" FOREIGN KEY ("concern_id") REFERENCES "public"."concerns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_credit_entries" ADD CONSTRAINT "customer_credit_entries_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_credit_entries" ADD CONSTRAINT "customer_credit_entries_ledger_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("ledger_transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_credit_entries" ADD CONSTRAINT "customer_credit_entries_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_jobs" ADD CONSTRAINT "document_jobs_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_jobs" ADD CONSTRAINT "document_jobs_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_jobs" ADD CONSTRAINT "document_jobs_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emi_instalments" ADD CONSTRAINT "emi_instalments_schedule_fk" FOREIGN KEY ("loan_id","schedule_version") REFERENCES "public"."emi_schedules"("loan_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emi_schedules" ADD CONSTRAINT "emi_schedules_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "emi_schedules" ADD CONSTRAINT "emi_schedules_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_purchases" ADD CONSTRAINT "gold_purchases_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_purchases" ADD CONSTRAINT "gold_purchases_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_purchases" ADD CONSTRAINT "gold_purchases_appraisal_id_appraisals_id_fk" FOREIGN KEY ("appraisal_id") REFERENCES "public"."appraisals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_purchases" ADD CONSTRAINT "gold_purchases_source_loan_id_loans_id_fk" FOREIGN KEY ("source_loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_purchases" ADD CONSTRAINT "gold_purchases_lot_id_gold_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."gold_lots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_purchases" ADD CONSTRAINT "gold_purchases_consent_document_id_documents_id_fk" FOREIGN KEY ("consent_document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_purchases" ADD CONSTRAINT "gold_purchases_consent_uploaded_by_staff_id_fk" FOREIGN KEY ("consent_uploaded_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_purchases" ADD CONSTRAINT "gold_purchases_consent_confirmed_by_staff_id_fk" FOREIGN KEY ("consent_confirmed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_purchases" ADD CONSTRAINT "gold_purchases_request_id_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_purchases" ADD CONSTRAINT "gold_purchases_payout_id_payouts_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."payouts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_purchases" ADD CONSTRAINT "gold_purchases_lot_change_id_gold_lot_changes_id_fk" FOREIGN KEY ("lot_change_id") REFERENCES "public"."gold_lot_changes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_purchases" ADD CONSTRAINT "gold_purchases_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gold_purchases" ADD CONSTRAINT "gold_purchases_cancelled_by_staff_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_concern_id_concerns_id_fk" FOREIGN KEY ("concern_id") REFERENCES "public"."concerns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_proof_document_id_documents_id_fk" FOREIGN KEY ("proof_document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_received_by_staff_id_fk" FOREIGN KEY ("received_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_backdate_request_id_requests_id_fk" FOREIGN KEY ("backdate_request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_loan_event_id_loan_events_id_fk" FOREIGN KEY ("loan_event_id") REFERENCES "public"."loan_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_ledger_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("ledger_transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_recognition_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("recognition_transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_reversed_by_request_id_requests_id_fk" FOREIGN KEY ("reversed_by_request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policies" ADD CONSTRAINT "policies_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_versions" ADD CONSTRAINT "policy_versions_policy_id_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "policy_versions" ADD CONSTRAINT "policy_versions_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicle_events" ADD CONSTRAINT "vehicle_events_vehicle_id_vehicles_id_fk" FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicle_events" ADD CONSTRAINT "vehicle_events_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_request_id_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_credit_entries_source_once" ON "customer_credit_entries" USING btree ("source","source_id");--> statement-breakpoint
CREATE INDEX "customer_credit_entries_customer_idx" ON "customer_credit_entries" USING btree ("customer_id","concern_id");--> statement-breakpoint
CREATE UNIQUE INDEX "document_jobs_source_once" ON "document_jobs" USING btree ("kind","source_type","source_id");--> statement-breakpoint
CREATE INDEX "document_jobs_pending_idx" ON "document_jobs" USING btree ("next_attempt_at") WHERE "document_jobs"."done_at" IS NULL;--> statement-breakpoint
CREATE INDEX "emi_instalments_due_idx" ON "emi_instalments" USING btree ("due_date");--> statement-breakpoint
CREATE UNIQUE INDEX "gold_purchases_one_per_appraisal" ON "gold_purchases" USING btree ("appraisal_id") WHERE "gold_purchases"."appraisal_id" IS NOT NULL AND "gold_purchases"."status" <> 'CANCELLED';--> statement-breakpoint
CREATE UNIQUE INDEX "gold_purchases_one_per_loan" ON "gold_purchases" USING btree ("source_loan_id") WHERE "gold_purchases"."source_loan_id" IS NOT NULL AND "gold_purchases"."status" <> 'CANCELLED';--> statement-breakpoint
CREATE INDEX "gold_purchases_status_idx" ON "gold_purchases" USING btree ("branch_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_reference_once" ON "payments" USING btree (upper("reference")) WHERE "payments"."mode" <> 'CASH' AND "payments"."reversed_by_request_id" IS NULL;--> statement-breakpoint
CREATE INDEX "payments_loan_idx" ON "payments" USING btree ("loan_id","business_date");--> statement-breakpoint
CREATE INDEX "payments_branch_date_idx" ON "payments" USING btree ("branch_id","business_date");--> statement-breakpoint
CREATE UNIQUE INDEX "policy_versions_key" ON "policy_versions" USING btree ("policy_id","version");--> statement-breakpoint
CREATE INDEX "vehicle_events_vehicle_idx" ON "vehicle_events" USING btree ("vehicle_id");--> statement-breakpoint
CREATE INDEX "vehicles_reg_no_idx" ON "vehicles" USING btree ("reg_no");--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_renewed_from_loan_id_loans_id_fk" FOREIGN KEY ("renewed_from_loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "loan_events_one_reversal_per_event" ON "loan_events" USING btree (("payload"->>'reversesEventId')) WHERE "loan_events"."payload" ? 'reversesEventId';--> statement-breakpoint
CREATE UNIQUE INDEX "loans_one_renewal_per_loan" ON "loans" USING btree ("renewed_from_loan_id") WHERE "loans"."renewed_from_loan_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "requests_one_open_servicing_per_loan" ON "requests" USING btree ("loan_id") WHERE "requests"."loan_id" IS NOT NULL AND "requests"."status" IN ('PENDING', 'RETURNED') AND "requests"."type" IN ('LOAN_TOPUP', 'LOAN_PART_RELEASE', 'LOAN_RENEWAL', 'GOLD_PURCHASE');--> statement-breakpoint
CREATE UNIQUE INDEX "requests_one_open_scheme_assign_per_loan" ON "requests" USING btree ("loan_id") WHERE "requests"."loan_id" IS NOT NULL AND "requests"."status" IN ('PENDING', 'RETURNED') AND "requests"."type" = 'IMPORTED_SCHEME_ASSIGN';--> statement-breakpoint
CREATE UNIQUE INDEX "requests_one_open_reversal_per_payment" ON "requests" USING btree (("data"->>'paymentId')) WHERE "requests"."status" IN ('PENDING', 'RETURNED') AND "requests"."type" = 'PAYMENT_REVERSAL';--> statement-breakpoint
CREATE INDEX "requests_loan_idx" ON "requests" USING btree ("loan_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_transactions_one_posting_per_source" ON "ledger_transactions" USING btree ("kind","source_type","source_id") WHERE "ledger_transactions"."source_id" IS NOT NULL AND "ledger_transactions"."kind" NOT IN ('DISBURSAL', 'REVERSAL', 'ADJUSTMENT', 'OPENING_BALANCE', 'WAIVER');--> statement-breakpoint
CREATE UNIQUE INDEX "generated_documents_one_per_source" ON "generated_documents" USING btree ("kind","source_type","source_id") WHERE "generated_documents"."source_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_renewed_from_other" CHECK ("loans"."renewed_from_loan_id" IS NULL OR "loans"."renewed_from_loan_id" <> "loans"."id");--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_3b_loan" CHECK ("requests"."type" NOT IN ('LOAN_TOPUP', 'LOAN_PART_RELEASE', 'LOAN_RENEWAL', 'PAYMENT_REVERSAL', 'PAYMENT_BACKDATE', 'IMPORTED_SCHEME_ASSIGN')
      OR ("requests"."loan_id" IS NOT NULL AND "requests"."data"->>'loanId' = "requests"."loan_id"::text));--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_3b_amount" CHECK ("requests"."type" NOT IN ('LOAN_TOPUP', 'LOAN_RENEWAL', 'EMI_LOAN', 'PAYMENT_BACKDATE', 'CREDIT_ADJUSTMENT', 'CREDIT_REFUND', 'GOLD_PURCHASE')
      OR "requests"."amount_paise" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_kind_type" CHECK ("ledger_accounts"."kind"::text = 'OTHER'
      OR ("ledger_accounts"."kind"::text IN ('CASH', 'BANK', 'LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE', 'STOCK_GOLD', 'PENAL_RECEIVABLE', 'FEE_RECEIVABLE') AND "ledger_accounts"."type"::text = 'ASSET')
      OR ("ledger_accounts"."kind"::text IN ('IPM', 'SUSPENSE') AND "ledger_accounts"."type"::text IN ('ASSET', 'LIABILITY'))
      OR ("ledger_accounts"."kind"::text IN ('INTEREST_INCOME', 'PENAL_INCOME', 'FEE_INCOME') AND "ledger_accounts"."type"::text = 'INCOME')
      OR ("ledger_accounts"."kind"::text IN ('CUSTOMER_PAYABLE', 'GST_PAYABLE') AND "ledger_accounts"."type"::text = 'LIABILITY')
      OR ("ledger_accounts"."kind"::text = 'ROUNDING' AND "ledger_accounts"."type"::text IN ('INCOME', 'EXPENSE')));--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_loan_dims" CHECK ("ledger_accounts"."kind"::text NOT IN ('LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE', 'INTEREST_INCOME', 'PENAL_INCOME', 'PENAL_RECEIVABLE', 'FEE_RECEIVABLE')
      OR ("ledger_accounts"."concern_id" IS NOT NULL AND "ledger_accounts"."loan_type" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "generated_documents" ADD CONSTRAINT "generated_documents_source" CHECK (("generated_documents"."source_type" IS NULL) = ("generated_documents"."source_id" IS NULL));