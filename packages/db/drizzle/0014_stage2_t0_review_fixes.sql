ALTER TYPE "public"."customer_event_kind" ADD VALUE 'DOCUMENT_SUPERSEDED';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'PHONE_REMOVED';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'DOCUMENTS_REQUESTED';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'RISK_FLAGS_CHANGED';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'COMPLAINT_RAISED';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'COMPLAINT_RESOLVED';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'CHECKLIST_UPDATED';--> statement-breakpoint
ALTER TYPE "public"."customer_event_kind" ADD VALUE 'DEDUPE_OVERRIDDEN';--> statement-breakpoint
ALTER TABLE "import_issues" DROP CONSTRAINT "import_issues_resolved";--> statement-breakpoint
ALTER TABLE "import_batches" ADD COLUMN "committed_by" uuid;--> statement-breakpoint
ALTER TABLE "import_batches" ADD COLUMN "explanations" jsonb;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "marketing_opt_in" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "marketing_opt_in_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "marketing_opt_in_source" text;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD COLUMN "payload_hash" text;--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_committed_by_staff_id_fk" FOREIGN KEY ("committed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_committed_by" CHECK (("import_batches"."committed_by" IS NULL) = ("import_batches"."committed_at" IS NULL));--> statement-breakpoint
ALTER TABLE "import_issues" ADD CONSTRAINT "import_issues_resolved" CHECK (("import_issues"."resolution" IS NULL) = ("import_issues"."resolved_by" IS NULL) AND ("import_issues"."resolved_by" IS NULL) = ("import_issues"."resolved_at" IS NULL));--> statement-breakpoint
ALTER TABLE "customer_phones" ADD CONSTRAINT "customer_phones_hash" CHECK ("customer_phones"."phone_hash" ~ '^[0-9a-f]{64}$');--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_risk_flags" CHECK (risk_flags <@ ARRAY['AADHAAR_UNVERIFIED', 'DUPLICATE_OVERRIDDEN', 'NAME_MISMATCH', 'DOCUMENT_EXPIRED', 'IMPORTED_UNCHECKED']::text[]);--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_marketing_opt_in" CHECK (NOT "customers"."marketing_opt_in" OR ("customers"."marketing_opt_in_at" IS NOT NULL AND "customers"."marketing_opt_in_source" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_payload_hash" CHECK ("idempotency_keys"."payload_hash" IS NULL OR "idempotency_keys"."payload_hash" ~ '^[0-9a-f]{64}$');--> statement-breakpoint
-- ===== T0 review: hand-written guards =====
-- The vault entry's id is part of its identity too (nothing may change except setting superseded_at once).
CREATE OR REPLACE FUNCTION kyc_secrets_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'kyc_secrets: a vault entry cannot be deleted' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.customer_id IS DISTINCT FROM OLD.customer_id OR NEW.kind IS DISTINCT FROM OLD.kind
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
-- A document row always points at the same file, content hash and customer (a new file = a new version row).
CREATE FUNCTION documents_identity_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.s3_key IS DISTINCT FROM OLD.s3_key OR NEW.sha256 IS DISTINCT FROM OLD.sha256
     OR NEW.customer_id IS DISTINCT FROM OLD.customer_id THEN
    RAISE EXCEPTION 'documents: the file, its hash and its customer cannot be changed; upload a new version' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER documents_identity_guard BEFORE UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION documents_identity_guard();
