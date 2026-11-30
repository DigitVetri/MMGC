CREATE TYPE "public"."auth_attempt_kind" AS ENUM('PIN', 'TOTP', 'PASSKEY_START', 'PASSKEY');--> statement-breakpoint
CREATE TYPE "public"."import_batch_status" AS ENUM('DRAFT', 'MAPPED', 'CHECKED', 'ACCEPTED', 'COMMITTED', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."import_issue_severity" AS ENUM('BLOCKER', 'WARNING', 'INFO');--> statement-breakpoint
CREATE TYPE "public"."import_row_kind" AS ENUM('DATA', 'SUBTOTAL', 'IGNORED');--> statement-breakpoint
CREATE TYPE "public"."aadhaar_qr_status" AS ENUM('NOT_SCANNED', 'VERIFIED', 'UNVERIFIED');--> statement-breakpoint
CREATE TYPE "public"."complaint_category" AS ENUM('SERVICE', 'INTEREST', 'GOLD', 'DOCUMENTS', 'STAFF', 'PAYMENT', 'OTHER');--> statement-breakpoint
CREATE TYPE "public"."complaint_status" AS ENUM('OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED');--> statement-breakpoint
CREATE TYPE "public"."customer_event_kind" AS ENUM('REGISTERED', 'EDITED', 'PHONE_ADDED', 'PHONE_CHANGED', 'KYC_STORED', 'KYC_REVEALED', 'DUPLICATE_OVERRIDDEN', 'DOCUMENT_UPLOADED', 'DOCUMENT_VERIFIED', 'DOCUMENT_REJECTED', 'CHECKLIST_MARKED', 'NOTE_ADDED', 'NOMINEE_CHANGED', 'REFERRAL_LINKED', 'COMPLAINT_OPENED', 'COMPLAINT_UPDATED', 'AUDIT_PACK_DOWNLOADED', 'IMPORTED');--> statement-breakpoint
CREATE TYPE "public"."customer_language" AS ENUM('ta', 'en');--> statement-breakpoint
CREATE TYPE "public"."customer_source" AS ENUM('NATIVE', 'IMPORT');--> statement-breakpoint
CREATE TYPE "public"."gender" AS ENUM('MALE', 'FEMALE', 'OTHER');--> statement-breakpoint
CREATE TYPE "public"."kyc_kind" AS ENUM('AADHAAR', 'PAN', 'BANK_ACCOUNT');--> statement-breakpoint
CREATE TYPE "public"."mobile_match" AS ENUM('UNCHECKED', 'MATCH', 'NO_MATCH', 'NOT_IN_QR');--> statement-breakpoint
CREATE TYPE "public"."referral_partner_type" AS ENUM('JEWELLER', 'AGENT', 'OTHER');--> statement-breakpoint
CREATE TYPE "public"."loan_event_kind" AS ENUM('OPENING_BALANCE', 'DISBURSAL', 'INTEREST_CHARGE', 'PAYMENT', 'TOP_UP', 'PART_RELEASE', 'RENEWAL', 'PENAL_CHARGE', 'WAIVER', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'CLOSURE');--> statement-breakpoint
CREATE TYPE "public"."loan_source" AS ENUM('NATIVE', 'IMPORT');--> statement-breakpoint
CREATE TYPE "public"."loan_status" AS ENUM('OPEN', 'REVIEW', 'CLOSED');--> statement-breakpoint
CREATE TYPE "public"."checklist_status" AS ENUM('NOT_MARKED', 'WITH_US', 'WITH_CUSTOMER');--> statement-breakpoint
CREATE TYPE "public"."document_category" AS ENUM('IDENTITY', 'ADDRESS', 'FINANCIAL', 'LOAN_AGREEMENT', 'GOLD', 'TAKEOVER', 'PLEDGE', 'PAYMENT');--> statement-breakpoint
CREATE TYPE "public"."document_source" AS ENUM('MANUAL', 'QR', 'AI');--> statement-breakpoint
CREATE TYPE "public"."document_type" AS ENUM('AADHAAR', 'PAN', 'PASSBOOK', 'CHEQUE', 'PHOTO', 'VOTER_ID', 'DRIVING_LICENCE', 'PASSPORT', 'OTHER');--> statement-breakpoint
CREATE TYPE "public"."verification_status" AS ENUM('PENDING', 'VERIFIED', 'REJECTED');--> statement-breakpoint
CREATE TYPE "public"."ai_outcome" AS ENUM('OK', 'ERROR', 'TIMEOUT', 'INVALID_OUTPUT');--> statement-breakpoint
CREATE TYPE "public"."ai_purpose" AS ENUM('DOCUMENT_EXTRACT', 'COLUMN_MAPPING', 'ISSUE_EXPLAIN');--> statement-breakpoint
CREATE TABLE "auth_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "auth_attempt_kind" NOT NULL,
	"ip" text,
	"staff_id" uuid,
	"ok" boolean NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "system_job_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"ok" boolean,
	"info" jsonb
);
--> statement-breakpoint
CREATE TABLE "import_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"file_name" text NOT NULL,
	"file_sha256" text NOT NULL,
	"s3_key" text NOT NULL,
	"mime" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"status" "import_batch_status" DEFAULT 'DRAFT' NOT NULL,
	"sheets" jsonb,
	"mapping" jsonb,
	"mapping_template_id" uuid,
	"totals" jsonb,
	"committed_totals" jsonb,
	"uploaded_by" uuid NOT NULL,
	"uploaded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checked_at" timestamp with time zone,
	"accepted_by" uuid,
	"accepted_at" timestamp with time zone,
	"committed_at" timestamp with time zone,
	"failure" text,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "import_batches_file_sha256_unique" UNIQUE("file_sha256"),
	CONSTRAINT "import_batches_sha256" CHECK ("import_batches"."file_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "import_batches_size" CHECK ("import_batches"."size_bytes" > 0 AND "import_batches"."size_bytes" <= 20971520),
	CONSTRAINT "import_batches_accepted" CHECK ("import_batches"."status" NOT IN ('ACCEPTED', 'COMMITTED') OR ("import_batches"."accepted_by" IS NOT NULL AND "import_batches"."accepted_at" IS NOT NULL)),
	CONSTRAINT "import_batches_committed" CHECK (("import_batches"."status" = 'COMMITTED') = ("import_batches"."committed_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "import_issues" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL,
	"row_id" uuid,
	"severity" "import_issue_severity" NOT NULL,
	"code" text NOT NULL,
	"sheet" text,
	"row_number" integer,
	"column" text,
	"message" text NOT NULL,
	"suggestion" jsonb,
	"resolution" jsonb,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "import_issues_resolved" CHECK (("import_issues"."resolution" IS NULL) = ("import_issues"."resolved_by" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "import_mapping_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"headers_signature" text NOT NULL,
	"mapping" jsonb NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "import_mapping_templates_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "import_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL,
	"sheet" text NOT NULL,
	"row_number" integer NOT NULL,
	"kind" "import_row_kind" DEFAULT 'DATA' NOT NULL,
	"raw" jsonb NOT NULL,
	"normalised" jsonb,
	"cid" text,
	"sub_head" text,
	CONSTRAINT "import_rows_row_number" CHECK ("import_rows"."row_number" >= 1)
);
--> statement-breakpoint
CREATE TABLE "staff_aliases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"alias" text NOT NULL,
	"alias_normalised" text NOT NULL,
	"staff_id" uuid NOT NULL,
	"import_batch_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_aliases_alias_normalised_unique" UNIQUE("alias_normalised"),
	CONSTRAINT "staff_aliases_not_empty" CHECK (length("staff_aliases"."alias_normalised") > 0)
);
--> statement-breakpoint
CREATE TABLE "complaints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"category" "complaint_category" NOT NULL,
	"description" text NOT NULL,
	"owner_staff_id" uuid,
	"due_date" date NOT NULL,
	"status" "complaint_status" DEFAULT 'OPEN' NOT NULL,
	"resolution" text,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "complaints_description" CHECK (length(trim("complaints"."description")) > 0),
	CONSTRAINT "complaints_resolution" CHECK ("complaints"."status" IN ('OPEN', 'IN_PROGRESS') OR ("complaints"."resolution" IS NOT NULL AND "complaints"."resolved_by" IS NOT NULL AND "complaints"."resolved_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "counters" (
	"name" text PRIMARY KEY NOT NULL,
	"next_value" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "counters_positive" CHECK ("counters"."next_value" >= 1)
);
--> statement-breakpoint
CREATE TABLE "customer_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"kind" "customer_event_kind" NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_staff_id" uuid,
	"entity_type" text,
	"entity_id" text,
	"summary" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "customer_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"body" text NOT NULL,
	"pinned" boolean DEFAULT false NOT NULL,
	"author_staff_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_notes_body" CHECK (length(trim("customer_notes"."body")) BETWEEN 1 AND 4000)
);
--> statement-breakpoint
CREATE TABLE "customer_phones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"phone" text NOT NULL,
	"phone_hash" text NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"whatsapp" boolean DEFAULT false NOT NULL,
	"aadhaar_match" "mobile_match" DEFAULT 'UNCHECKED' NOT NULL,
	"label" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_phones_customer_phone" UNIQUE("customer_id","phone"),
	CONSTRAINT "customer_phones_format" CHECK (phone ~ '^[6-9][0-9]{9}$')
);
--> statement-breakpoint
CREATE TABLE "customers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cid" text NOT NULL,
	"legacy_sno" text,
	"branch_id" uuid NOT NULL,
	"full_name" text NOT NULL,
	"name_normalised" text NOT NULL,
	"nickname" text,
	"aadhaar_name" text,
	"care_of" text,
	"dob" date,
	"gender" "gender",
	"address" text DEFAULT '' NOT NULL,
	"pincode" text,
	"aadhaar_last4" text,
	"aadhaar_qr_status" "aadhaar_qr_status" DEFAULT 'NOT_SCANNED' NOT NULL,
	"aadhaar_qr_scanned_at" timestamp with time zone,
	"preferred_language" "customer_language" DEFAULT 'ta' NOT NULL,
	"referral_partner_id" uuid,
	"risk_flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"duplicate_override_reason" text,
	"source" "customer_source" DEFAULT 'NATIVE' NOT NULL,
	"import_batch_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "customers_cid_unique" UNIQUE("cid"),
	CONSTRAINT "customers_cid_format" CHECK ("customers"."cid" ~ '^CID[0-9]{4,}$'),
	CONSTRAINT "customers_aadhaar_last4" CHECK ("customers"."aadhaar_last4" IS NULL OR "customers"."aadhaar_last4" ~ '^[0-9]{4}$'),
	CONSTRAINT "customers_pincode" CHECK ("customers"."pincode" IS NULL OR "customers"."pincode" ~ '^[1-9][0-9]{5}$'),
	CONSTRAINT "customers_name" CHECK (length(trim("customers"."full_name")) > 0),
	CONSTRAINT "customers_import_source" CHECK (("customers"."source" = 'IMPORT') = ("customers"."import_batch_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "kyc_secrets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"kind" "kyc_kind" NOT NULL,
	"ciphertext" text NOT NULL,
	"last4" text NOT NULL,
	"lookup_hash" text NOT NULL,
	"ifsc" text,
	"bank_name" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"superseded_at" timestamp with time zone,
	CONSTRAINT "kyc_secrets_v2" CHECK ("kyc_secrets"."ciphertext" LIKE 'v2.%'),
	CONSTRAINT "kyc_secrets_last4" CHECK (("kyc_secrets"."kind" = 'PAN' AND "kyc_secrets"."last4" ~ '^[0-9]{3}[A-Z]$') OR ("kyc_secrets"."kind" <> 'PAN' AND "kyc_secrets"."last4" ~ '^[0-9]{4}$')),
	CONSTRAINT "kyc_secrets_ifsc" CHECK ("kyc_secrets"."ifsc" IS NULL OR ("kyc_secrets"."kind" = 'BANK_ACCOUNT' AND "kyc_secrets"."ifsc" ~ '^[A-Z]{4}0[A-Z0-9]{6}$')),
	CONSTRAINT "kyc_secrets_hash" CHECK ("kyc_secrets"."lookup_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "nominees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"name" text NOT NULL,
	"relation" text NOT NULL,
	"phone" text,
	"dob" date,
	"address" text DEFAULT '' NOT NULL,
	"share_bps" integer DEFAULT 10000 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "nominees_share" CHECK ("nominees"."share_bps" BETWEEN 1 AND 10000),
	CONSTRAINT "nominees_phone" CHECK (phone IS NULL OR phone ~ '^[6-9][0-9]{9}$')
);
--> statement-breakpoint
CREATE TABLE "note_mentions" (
	"note_id" uuid NOT NULL,
	"staff_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "note_mentions_note_id_staff_id_pk" PRIMARY KEY("note_id","staff_id")
);
--> statement-breakpoint
CREATE TABLE "referral_partners" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"phone" text,
	"type" "referral_partner_type" NOT NULL,
	"commission_rule" jsonb,
	"notes" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "referral_partners_phone" CHECK (phone IS NULL OR phone ~ '^[6-9][0-9]{9}$'),
	CONSTRAINT "referral_partners_name" CHECK (length(trim("referral_partners"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "loan_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"loan_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"kind" "loan_event_kind" NOT NULL,
	"event_date" date NOT NULL,
	"principal_paise" bigint DEFAULT 0 NOT NULL,
	"interest_paise" bigint DEFAULT 0 NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"import_batch_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loan_events_loan_seq" UNIQUE("loan_id","seq"),
	CONSTRAINT "loan_events_seq" CHECK ("loan_events"."seq" >= 1),
	CONSTRAINT "loan_events_opening_non_negative" CHECK ("loan_events"."kind" <> 'OPENING_BALANCE' OR ("loan_events"."principal_paise" >= 0 AND "loan_events"."interest_paise" >= 0))
);
--> statement-breakpoint
CREATE TABLE "loans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"concern_id" uuid NOT NULL,
	"type" "loan_type" NOT NULL,
	"sub_head" text NOT NULL,
	"legacy_sno" text,
	"status" "loan_status" DEFAULT 'OPEN' NOT NULL,
	"principal_paise" bigint NOT NULL,
	"roi_bps_per_month" integer,
	"loan_date" date,
	"bill_date" date,
	"vehicle_no" text,
	"vehicle_name" text,
	"follow_by_staff_id" uuid,
	"support_staff_id" uuid,
	"source" "loan_source" NOT NULL,
	"scheme_id" uuid,
	"scheme_version" integer,
	"legacy_terms" jsonb,
	"import_batch_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loans_concern_sub_head" UNIQUE("concern_id","sub_head"),
	CONSTRAINT "loans_principal" CHECK ("loans"."principal_paise" >= 0),
	CONSTRAINT "loans_roi" CHECK ("loans"."roi_bps_per_month" IS NULL OR "loans"."roi_bps_per_month" >= 0),
	CONSTRAINT "loans_sub_head" CHECK (length(trim("loans"."sub_head")) > 0),
	CONSTRAINT "loans_scheme_pair" CHECK (("loans"."scheme_id" IS NULL) = ("loans"."scheme_version" IS NULL)),
	CONSTRAINT "loans_import_source" CHECK (("loans"."source" = 'IMPORT') = ("loans"."import_batch_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "customer_checklist_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"request_type" text NOT NULL,
	"item_code" text NOT NULL,
	"loan_id" uuid,
	"status" "checklist_status" DEFAULT 'NOT_MARKED' NOT NULL,
	"note" text,
	"marked_by" uuid,
	"marked_at" timestamp with time zone,
	CONSTRAINT "customer_checklist_items_key" UNIQUE NULLS NOT DISTINCT("customer_id","request_type","item_code","loan_id"),
	CONSTRAINT "customer_checklist_items_marked" CHECK ("customer_checklist_items"."status" = 'NOT_MARKED' OR ("customer_checklist_items"."marked_by" IS NOT NULL AND "customer_checklist_items"."marked_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"loan_id" uuid,
	"type" "document_type" NOT NULL,
	"category" "document_category" NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"supersedes_id" uuid,
	"superseded_at" timestamp with time zone,
	"s3_key" text NOT NULL,
	"sha256" text NOT NULL,
	"mime" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"original_name" text,
	"extracted" jsonb,
	"confidence" jsonb,
	"source" "document_source" DEFAULT 'MANUAL' NOT NULL,
	"fields_confirmed_by" uuid,
	"fields_confirmed_at" timestamp with time zone,
	"verification_status" "verification_status" DEFAULT 'PENDING' NOT NULL,
	"verified_by" uuid,
	"verified_at" timestamp with time zone,
	"rejection_reason" text,
	"expiry_date" date,
	"expiry_alerted_at" timestamp with time zone,
	"uploaded_by" uuid NOT NULL,
	"uploaded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "documents_s3_key_unique" UNIQUE("s3_key"),
	CONSTRAINT "documents_sha256" CHECK ("documents"."sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "documents_size" CHECK ("documents"."size_bytes" > 0),
	CONSTRAINT "documents_version" CHECK ("documents"."version" >= 1 AND ("documents"."version" = 1) = ("documents"."supersedes_id" IS NULL)),
	CONSTRAINT "documents_verified" CHECK (("documents"."verification_status" = 'PENDING') = ("documents"."verified_by" IS NULL AND "documents"."verified_at" IS NULL)),
	CONSTRAINT "documents_rejected_reason" CHECK (("documents"."verification_status" = 'REJECTED') = ("documents"."rejection_reason" IS NOT NULL)),
	CONSTRAINT "documents_confirmed" CHECK (("documents"."fields_confirmed_by" IS NULL) = ("documents"."fields_confirmed_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "action_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"assignee_staff_id" uuid,
	"assignee_role" "staff_role",
	"branch_id" uuid,
	"entity_type" text,
	"entity_id" text,
	"href" text,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"dedupe_key" text,
	"due_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"done_at" timestamp with time zone,
	"done_by" uuid,
	CONSTRAINT "action_items_assignee" CHECK ("action_items"."assignee_staff_id" IS NOT NULL OR "action_items"."assignee_role" IS NOT NULL),
	CONSTRAINT "action_items_kind" CHECK ("action_items"."kind" ~ '^[a-z0-9]+\.[A-Za-z0-9_.]+$'),
	CONSTRAINT "action_items_href" CHECK ("action_items"."href" IS NULL OR ("action_items"."href" LIKE '/%' AND "action_items"."href" NOT LIKE '//%'))
);
--> statement-breakpoint
CREATE TABLE "ai_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"purpose" "ai_purpose" NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"tokens_in" integer DEFAULT 0 NOT NULL,
	"tokens_out" integer DEFAULT 0 NOT NULL,
	"outcome" "ai_outcome" NOT NULL,
	"latency_ms" integer NOT NULL,
	"error_code" text,
	"actor_staff_id" uuid,
	"entity_type" text,
	"entity_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_calls_counts" CHECK ("ai_calls"."tokens_in" >= 0 AND "ai_calls"."tokens_out" >= 0 AND "ai_calls"."latency_ms" >= 0)
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"staff_id" uuid NOT NULL,
	"key" text NOT NULL,
	"action" text NOT NULL,
	"result" jsonb,
	"result_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "idempotency_keys_staff_id_key_pk" PRIMARY KEY("staff_id","key"),
	CONSTRAINT "idempotency_keys_key" CHECK ("idempotency_keys"."key" ~ '^[A-Za-z0-9_-]{16,64}$'),
	CONSTRAINT "idempotency_keys_completed" CHECK (("idempotency_keys"."completed_at" IS NULL) = ("idempotency_keys"."result_hash" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "lock_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "staff" ADD COLUMN "last_locked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "auth_attempts" ADD CONSTRAINT "auth_attempts_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_mapping_template_id_import_mapping_templates_id_fk" FOREIGN KEY ("mapping_template_id") REFERENCES "public"."import_mapping_templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_uploaded_by_staff_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_accepted_by_staff_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_issues" ADD CONSTRAINT "import_issues_batch_id_import_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."import_batches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_issues" ADD CONSTRAINT "import_issues_row_id_import_rows_id_fk" FOREIGN KEY ("row_id") REFERENCES "public"."import_rows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_issues" ADD CONSTRAINT "import_issues_resolved_by_staff_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_mapping_templates" ADD CONSTRAINT "import_mapping_templates_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_batch_id_import_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."import_batches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_aliases" ADD CONSTRAINT "staff_aliases_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_aliases" ADD CONSTRAINT "staff_aliases_import_batch_id_import_batches_id_fk" FOREIGN KEY ("import_batch_id") REFERENCES "public"."import_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_aliases" ADD CONSTRAINT "staff_aliases_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "complaints" ADD CONSTRAINT "complaints_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "complaints" ADD CONSTRAINT "complaints_owner_staff_id_staff_id_fk" FOREIGN KEY ("owner_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "complaints" ADD CONSTRAINT "complaints_resolved_by_staff_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "complaints" ADD CONSTRAINT "complaints_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_events" ADD CONSTRAINT "customer_events_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_events" ADD CONSTRAINT "customer_events_actor_staff_id_staff_id_fk" FOREIGN KEY ("actor_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_notes" ADD CONSTRAINT "customer_notes_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_notes" ADD CONSTRAINT "customer_notes_author_staff_id_staff_id_fk" FOREIGN KEY ("author_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_phones" ADD CONSTRAINT "customer_phones_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_phones" ADD CONSTRAINT "customer_phones_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_referral_partner_id_referral_partners_id_fk" FOREIGN KEY ("referral_partner_id") REFERENCES "public"."referral_partners"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_import_batch_id_import_batches_id_fk" FOREIGN KEY ("import_batch_id") REFERENCES "public"."import_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kyc_secrets" ADD CONSTRAINT "kyc_secrets_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kyc_secrets" ADD CONSTRAINT "kyc_secrets_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nominees" ADD CONSTRAINT "nominees_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nominees" ADD CONSTRAINT "nominees_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "note_mentions" ADD CONSTRAINT "note_mentions_note_id_customer_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."customer_notes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "note_mentions" ADD CONSTRAINT "note_mentions_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_partners" ADD CONSTRAINT "referral_partners_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_events" ADD CONSTRAINT "loan_events_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_events" ADD CONSTRAINT "loan_events_import_batch_id_import_batches_id_fk" FOREIGN KEY ("import_batch_id") REFERENCES "public"."import_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_events" ADD CONSTRAINT "loan_events_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_concern_id_concerns_id_fk" FOREIGN KEY ("concern_id") REFERENCES "public"."concerns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_follow_by_staff_id_staff_id_fk" FOREIGN KEY ("follow_by_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_support_staff_id_staff_id_fk" FOREIGN KEY ("support_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_scheme_id_schemes_id_fk" FOREIGN KEY ("scheme_id") REFERENCES "public"."schemes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_import_batch_id_import_batches_id_fk" FOREIGN KEY ("import_batch_id") REFERENCES "public"."import_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_scheme_version_fk" FOREIGN KEY ("scheme_id","scheme_version") REFERENCES "public"."scheme_versions"("scheme_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_checklist_items" ADD CONSTRAINT "customer_checklist_items_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_checklist_items" ADD CONSTRAINT "customer_checklist_items_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_checklist_items" ADD CONSTRAINT "customer_checklist_items_marked_by_staff_id_fk" FOREIGN KEY ("marked_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_supersedes_id_documents_id_fk" FOREIGN KEY ("supersedes_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_fields_confirmed_by_staff_id_fk" FOREIGN KEY ("fields_confirmed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_verified_by_staff_id_fk" FOREIGN KEY ("verified_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_uploaded_by_staff_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "action_items" ADD CONSTRAINT "action_items_assignee_staff_id_staff_id_fk" FOREIGN KEY ("assignee_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "action_items" ADD CONSTRAINT "action_items_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "action_items" ADD CONSTRAINT "action_items_done_by_staff_id_fk" FOREIGN KEY ("done_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_calls" ADD CONSTRAINT "ai_calls_actor_staff_id_staff_id_fk" FOREIGN KEY ("actor_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "auth_attempts_ip_idx" ON "auth_attempts" USING btree ("ip","kind","at");--> statement-breakpoint
CREATE INDEX "auth_attempts_at_idx" ON "auth_attempts" USING btree ("at");--> statement-breakpoint
CREATE INDEX "system_job_runs_job_idx" ON "system_job_runs" USING btree ("job","started_at");--> statement-breakpoint
CREATE INDEX "import_issues_batch_idx" ON "import_issues" USING btree ("batch_id","severity");--> statement-breakpoint
CREATE UNIQUE INDEX "import_rows_position_idx" ON "import_rows" USING btree ("batch_id","sheet","row_number");--> statement-breakpoint
CREATE INDEX "complaints_customer_idx" ON "complaints" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "complaints_open_due_idx" ON "complaints" USING btree ("due_date") WHERE "complaints"."status" IN ('OPEN', 'IN_PROGRESS');--> statement-breakpoint
CREATE INDEX "customer_events_customer_idx" ON "customer_events" USING btree ("customer_id","at");--> statement-breakpoint
CREATE INDEX "customer_notes_customer_idx" ON "customer_notes" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_phones_one_primary" ON "customer_phones" USING btree ("customer_id") WHERE "customer_phones"."is_primary";--> statement-breakpoint
CREATE INDEX "customer_phones_hash_idx" ON "customer_phones" USING btree ("phone_hash");--> statement-breakpoint
CREATE INDEX "customers_branch_idx" ON "customers" USING btree ("branch_id");--> statement-breakpoint
CREATE INDEX "customers_name_idx" ON "customers" USING btree ("name_normalised");--> statement-breakpoint
CREATE INDEX "customers_dob_idx" ON "customers" USING btree ("dob");--> statement-breakpoint
CREATE INDEX "customers_last4_dob_idx" ON "customers" USING btree ("aadhaar_last4","dob");--> statement-breakpoint
CREATE UNIQUE INDEX "kyc_secrets_one_current" ON "kyc_secrets" USING btree ("customer_id","kind") WHERE "kyc_secrets"."superseded_at" IS NULL AND "kyc_secrets"."kind" <> 'BANK_ACCOUNT';--> statement-breakpoint
CREATE INDEX "kyc_secrets_lookup_idx" ON "kyc_secrets" USING btree ("kind","lookup_hash");--> statement-breakpoint
CREATE INDEX "kyc_secrets_customer_idx" ON "kyc_secrets" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "nominees_customer_idx" ON "nominees" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "note_mentions_staff_idx" ON "note_mentions" USING btree ("staff_id");--> statement-breakpoint
CREATE UNIQUE INDEX "loan_events_one_opening" ON "loan_events" USING btree ("loan_id") WHERE "loan_events"."kind" = 'OPENING_BALANCE';--> statement-breakpoint
CREATE INDEX "loans_customer_idx" ON "loans" USING btree ("customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "documents_one_current" ON "documents" USING btree ("customer_id","type") WHERE "documents"."superseded_at" IS NULL AND "documents"."loan_id" IS NULL AND "documents"."type" <> 'OTHER';--> statement-breakpoint
CREATE INDEX "documents_customer_idx" ON "documents" USING btree ("customer_id","type");--> statement-breakpoint
CREATE INDEX "documents_expiry_idx" ON "documents" USING btree ("expiry_date") WHERE "documents"."expiry_date" IS NOT NULL AND "documents"."superseded_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "action_items_open_dedupe" ON "action_items" USING btree ("dedupe_key") WHERE "action_items"."done_at" IS NULL AND "action_items"."dedupe_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "action_items_staff_open_idx" ON "action_items" USING btree ("assignee_staff_id") WHERE "action_items"."done_at" IS NULL;--> statement-breakpoint
CREATE INDEX "action_items_role_open_idx" ON "action_items" USING btree ("assignee_role") WHERE "action_items"."done_at" IS NULL;--> statement-breakpoint
CREATE INDEX "ai_calls_created_idx" ON "ai_calls" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "idempotency_keys_created_idx" ON "idempotency_keys" USING btree ("created_at");--> statement-breakpoint
-- ===== Stage 2 hand-written guards (append-only tables, vault immutability, counters, app role) =====
CREATE TRIGGER customer_events_no_change BEFORE UPDATE OR DELETE ON customer_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER customer_events_no_truncate BEFORE TRUNCATE ON customer_events FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER loan_events_no_change BEFORE UPDATE OR DELETE ON loan_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER loan_events_no_truncate BEFORE TRUNCATE ON loan_events FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER ai_calls_no_change BEFORE UPDATE OR DELETE ON ai_calls FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER ai_calls_no_truncate BEFORE TRUNCATE ON ai_calls FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER customers_no_truncate BEFORE TRUNCATE ON customers FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER loans_no_truncate BEFORE TRUNCATE ON loans FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER documents_no_truncate BEFORE TRUNCATE ON documents FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER kyc_secrets_no_truncate BEFORE TRUNCATE ON kyc_secrets FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
-- The vault keeps history: a value is never edited or deleted; it can only be superseded once.
CREATE FUNCTION kyc_secrets_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'kyc_secrets: a vault entry cannot be deleted' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.customer_id IS DISTINCT FROM OLD.customer_id OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.ciphertext IS DISTINCT FROM OLD.ciphertext OR NEW.last4 IS DISTINCT FROM OLD.last4
     OR NEW.lookup_hash IS DISTINCT FROM OLD.lookup_hash OR NEW.ifsc IS DISTINCT FROM OLD.ifsc
     OR NEW.bank_name IS DISTINCT FROM OLD.bank_name OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'kyc_secrets: a vault entry cannot be changed; store a new one' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.superseded_at IS NOT NULL THEN
    RAISE EXCEPTION 'kyc_secrets: this vault entry was already replaced' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER kyc_secrets_guard BEFORE UPDATE OR DELETE ON kyc_secrets FOR EACH ROW EXECUTE FUNCTION kyc_secrets_guard();
--> statement-breakpoint
INSERT INTO counters (name, next_value) VALUES ('customer.cid', 1);
--> statement-breakpoint
-- D10: a non-owner role for the app. It gets data access but cannot ALTER/DISABLE triggers or TRUNCATE.
-- Ops creates a LOGIN user and grants it this role (GRANT mmgc_app TO mmgc_web). Skipped quietly when the
-- migrating user may not create roles.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mmgc_app') THEN
    CREATE ROLE mmgc_app NOLOGIN;
  END IF;
  GRANT USAGE ON SCHEMA public TO mmgc_app;
  GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO mmgc_app;
  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO mmgc_app;
  GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO mmgc_app;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO mmgc_app;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO mmgc_app;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO mmgc_app;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'mmgc_app role not created (insufficient privilege); create it manually for production';
END
$$;
