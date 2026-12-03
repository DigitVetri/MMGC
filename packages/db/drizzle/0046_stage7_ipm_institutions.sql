CREATE TYPE "public"."request_subject_type" AS ENUM('CUSTOMER', 'INVESTOR', 'PLEDGE', 'IPM_MEMBER', 'INSTITUTION');--> statement-breakpoint
CREATE TYPE "public"."institution_flag" AS ENUM('NORMAL', 'PREFERRED', 'AVOID');--> statement-breakpoint
CREATE TYPE "public"."institution_status" AS ENUM('PROPOSED', 'ACTIVE', 'STOPPED');--> statement-breakpoint
CREATE TYPE "public"."institution_type" AS ENUM('BANK', 'NBFC', 'PAWN_BROKER');--> statement-breakpoint
CREATE TYPE "public"."ipm_member_status" AS ENUM('PROPOSED', 'ACTIVE', 'STOPPED');--> statement-breakpoint
CREATE TABLE "institution_branches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"institution_id" uuid NOT NULL,
	"name" text NOT NULL,
	"town" text NOT NULL,
	"contact_name" text,
	"contact_phone" text,
	"mmgc_branch_id" uuid NOT NULL,
	"custody_location_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "institution_branches_custody_location_id_unique" UNIQUE("custody_location_id"),
	CONSTRAINT "institution_branches_name" UNIQUE("institution_id","name"),
	CONSTRAINT "institution_branches_name_len" CHECK (length(trim("institution_branches"."name")) BETWEEN 2 AND 60 AND length(trim("institution_branches"."town")) BETWEEN 2 AND 60),
	CONSTRAINT "institution_branches_phone" CHECK ("institution_branches"."contact_phone" IS NULL OR "institution_branches"."contact_phone" ~ '^[0-9]{10,12}$')
);
--> statement-breakpoint
CREATE TABLE "institution_rate_cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"branch_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"terms" jsonb NOT NULL,
	"effective_from" date NOT NULL,
	"proposed_by" uuid NOT NULL,
	"proposed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"note" text,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"rejected_by" uuid,
	"rejected_at" timestamp with time zone,
	"reject_reason" text,
	CONSTRAINT "institution_rate_cards_version" UNIQUE("branch_id","version"),
	CONSTRAINT "institution_rate_cards_version_pos" CHECK ("institution_rate_cards"."version" >= 1),
	CONSTRAINT "institution_rate_cards_two_person" CHECK (("institution_rate_cards"."approved_by" IS NULL OR "institution_rate_cards"."approved_by" <> "institution_rate_cards"."proposed_by") AND ("institution_rate_cards"."rejected_by" IS NULL OR "institution_rate_cards"."rejected_by" <> "institution_rate_cards"."proposed_by")),
	CONSTRAINT "institution_rate_cards_decided" CHECK (("institution_rate_cards"."approved_by" IS NULL) = ("institution_rate_cards"."approved_at" IS NULL) AND ("institution_rate_cards"."rejected_by" IS NULL) = ("institution_rate_cards"."rejected_at" IS NULL)
      AND NOT ("institution_rate_cards"."approved_by" IS NOT NULL AND "institution_rate_cards"."rejected_by" IS NOT NULL) AND ("institution_rate_cards"."rejected_by" IS NULL OR length(trim(coalesce("institution_rate_cards"."reject_reason", ''))) >= 3))
);
--> statement-breakpoint
CREATE TABLE "institutions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" "institution_type" NOT NULL,
	"name" text NOT NULL,
	"registration_no" text,
	"status" "institution_status" DEFAULT 'PROPOSED' NOT NULL,
	"flag" "institution_flag" DEFAULT 'NORMAL' NOT NULL,
	"created_by" uuid NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"stopped_by" uuid,
	"stopped_at" timestamp with time zone,
	"stop_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "institutions_name" UNIQUE("name"),
	CONSTRAINT "institutions_name_len" CHECK (length(trim("institutions"."name")) BETWEEN 2 AND 120),
	CONSTRAINT "institutions_two_person" CHECK ("institutions"."approved_by" IS NULL OR "institutions"."approved_by" <> "institutions"."created_by"),
	CONSTRAINT "institutions_approved" CHECK (("institutions"."approved_by" IS NULL) = ("institutions"."approved_at" IS NULL) AND ("institutions"."status" = 'PROPOSED') = ("institutions"."approved_by" IS NULL)),
	CONSTRAINT "institutions_stopped" CHECK (("institutions"."status" = 'STOPPED') = ("institutions"."stopped_by" IS NOT NULL AND "institutions"."stopped_at" IS NOT NULL AND length(trim(coalesce("institutions"."stop_reason", ''))) >= 3))
);
--> statement-breakpoint
CREATE TABLE "ipm_member_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"member_id" uuid NOT NULL,
	"holder_name" text NOT NULL,
	"ciphertext" text NOT NULL,
	"lookup_hash" text NOT NULL,
	"last4" text NOT NULL,
	"ifsc" text NOT NULL,
	"bank_name" text NOT NULL,
	"proof_file_key" text NOT NULL,
	"ledger_account_id" uuid,
	"added_by" uuid NOT NULL,
	"verified_by" uuid,
	"verified_at" timestamp with time zone,
	"retired_by" uuid,
	"retired_at" timestamp with time zone,
	"retire_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ipm_member_accounts_v2" CHECK ("ipm_member_accounts"."ciphertext" LIKE 'v2.%'),
	CONSTRAINT "ipm_member_accounts_hash" CHECK ("ipm_member_accounts"."lookup_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "ipm_member_accounts_last4" CHECK ("ipm_member_accounts"."last4" ~ '^[0-9]{4}$'),
	CONSTRAINT "ipm_member_accounts_ifsc" CHECK ("ipm_member_accounts"."ifsc" ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
	CONSTRAINT "ipm_member_accounts_holder" CHECK (length(trim("ipm_member_accounts"."holder_name")) BETWEEN 1 AND 120),
	CONSTRAINT "ipm_member_accounts_proof" CHECK ("ipm_member_accounts"."proof_file_key" ~ '^ipm-members/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$'),
	CONSTRAINT "ipm_member_accounts_two_person" CHECK ("ipm_member_accounts"."verified_by" IS NULL OR "ipm_member_accounts"."verified_by" <> "ipm_member_accounts"."added_by"),
	CONSTRAINT "ipm_member_accounts_verified" CHECK (("ipm_member_accounts"."verified_by" IS NULL) = ("ipm_member_accounts"."verified_at" IS NULL) AND ("ipm_member_accounts"."verified_by" IS NULL) = ("ipm_member_accounts"."ledger_account_id" IS NULL)),
	CONSTRAINT "ipm_member_accounts_retired" CHECK (("ipm_member_accounts"."retired_by" IS NULL) = ("ipm_member_accounts"."retired_at" IS NULL) AND ("ipm_member_accounts"."retired_by" IS NULL OR length(trim(coalesce("ipm_member_accounts"."retire_reason", ''))) >= 3))
);
--> statement-breakpoint
CREATE TABLE "ipm_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ref" text NOT NULL,
	"full_name" text NOT NULL,
	"phone" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"customer_id" uuid,
	"stand_in_name" text,
	"stand_in_phone" text,
	"kyc_file_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"agreement_file_key" text,
	"kyc_verified_by" uuid,
	"kyc_verified_at" timestamp with time zone,
	"review_due_on" date,
	"status" "ipm_member_status" DEFAULT 'PROPOSED' NOT NULL,
	"outstanding_cap_paise" bigint,
	"per_institution_cap_paise" bigint,
	"fee" jsonb,
	"last_change_request_id" uuid,
	"stopped_by" uuid,
	"stopped_at" timestamp with time zone,
	"stop_reason" text,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ipm_members_ref_unique" UNIQUE("ref"),
	CONSTRAINT "ipm_members_ref" CHECK ("ipm_members"."ref" ~ '^IPM[0-9]{4,}$'),
	CONSTRAINT "ipm_members_name" CHECK (length(trim("ipm_members"."full_name")) BETWEEN 2 AND 120),
	CONSTRAINT "ipm_members_phone" CHECK ("ipm_members"."phone" ~ '^[6-9][0-9]{9}$'),
	CONSTRAINT "ipm_members_stand_in_phone" CHECK ("ipm_members"."stand_in_phone" IS NULL OR "ipm_members"."stand_in_phone" ~ '^[6-9][0-9]{9}$'),
	CONSTRAINT "ipm_members_kyc_keys" CHECK (array_length("ipm_members"."kyc_file_keys", 1) IS NULL
      OR array_to_string("ipm_members"."kyc_file_keys", '|') ~ '^ipm-members/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp|pdf)(\|ipm-members/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp|pdf))*$'),
	CONSTRAINT "ipm_members_agreement_key" CHECK ("ipm_members"."agreement_file_key" IS NULL OR "ipm_members"."agreement_file_key" ~ '^ipm-members/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$'),
	CONSTRAINT "ipm_members_kyc_two_person" CHECK ("ipm_members"."kyc_verified_by" IS NULL OR "ipm_members"."kyc_verified_by" <> "ipm_members"."created_by"),
	CONSTRAINT "ipm_members_kyc_verified" CHECK (("ipm_members"."kyc_verified_by" IS NULL) = ("ipm_members"."kyc_verified_at" IS NULL) AND ("ipm_members"."kyc_verified_by" IS NULL) = ("ipm_members"."review_due_on" IS NULL)),
	CONSTRAINT "ipm_members_limits" CHECK (("ipm_members"."outstanding_cap_paise" IS NULL) = ("ipm_members"."per_institution_cap_paise" IS NULL)
      AND ("ipm_members"."outstanding_cap_paise" IS NULL OR ("ipm_members"."outstanding_cap_paise" > 0 AND "ipm_members"."per_institution_cap_paise" > 0 AND "ipm_members"."per_institution_cap_paise" <= "ipm_members"."outstanding_cap_paise"))),
	CONSTRAINT "ipm_members_active_terms" CHECK ("ipm_members"."status" <> 'ACTIVE' OR ("ipm_members"."outstanding_cap_paise" IS NOT NULL AND "ipm_members"."last_change_request_id" IS NOT NULL)),
	CONSTRAINT "ipm_members_stopped" CHECK (("ipm_members"."status" = 'STOPPED') = ("ipm_members"."stopped_by" IS NOT NULL AND "ipm_members"."stopped_at" IS NOT NULL AND length(trim(coalesce("ipm_members"."stop_reason", ''))) >= 3))
);
--> statement-breakpoint
ALTER TABLE "requests" ALTER COLUMN "customer_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "subject_type" "request_subject_type" DEFAULT 'CUSTOMER' NOT NULL;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "subject_id" uuid;--> statement-breakpoint
ALTER TABLE "institution_branches" ADD CONSTRAINT "institution_branches_institution_id_institutions_id_fk" FOREIGN KEY ("institution_id") REFERENCES "public"."institutions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "institution_branches" ADD CONSTRAINT "institution_branches_mmgc_branch_id_branches_id_fk" FOREIGN KEY ("mmgc_branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "institution_branches" ADD CONSTRAINT "institution_branches_custody_location_id_custody_locations_id_fk" FOREIGN KEY ("custody_location_id") REFERENCES "public"."custody_locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "institution_branches" ADD CONSTRAINT "institution_branches_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "institution_rate_cards" ADD CONSTRAINT "institution_rate_cards_branch_id_institution_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."institution_branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "institution_rate_cards" ADD CONSTRAINT "institution_rate_cards_proposed_by_staff_id_fk" FOREIGN KEY ("proposed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "institution_rate_cards" ADD CONSTRAINT "institution_rate_cards_approved_by_staff_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "institution_rate_cards" ADD CONSTRAINT "institution_rate_cards_rejected_by_staff_id_fk" FOREIGN KEY ("rejected_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "institutions" ADD CONSTRAINT "institutions_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "institutions" ADD CONSTRAINT "institutions_approved_by_staff_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "institutions" ADD CONSTRAINT "institutions_stopped_by_staff_id_fk" FOREIGN KEY ("stopped_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ipm_member_accounts" ADD CONSTRAINT "ipm_member_accounts_member_id_ipm_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."ipm_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ipm_member_accounts" ADD CONSTRAINT "ipm_member_accounts_ledger_account_id_ledger_accounts_id_fk" FOREIGN KEY ("ledger_account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ipm_member_accounts" ADD CONSTRAINT "ipm_member_accounts_added_by_staff_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ipm_member_accounts" ADD CONSTRAINT "ipm_member_accounts_verified_by_staff_id_fk" FOREIGN KEY ("verified_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ipm_member_accounts" ADD CONSTRAINT "ipm_member_accounts_retired_by_staff_id_fk" FOREIGN KEY ("retired_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ipm_members" ADD CONSTRAINT "ipm_members_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ipm_members" ADD CONSTRAINT "ipm_members_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ipm_members" ADD CONSTRAINT "ipm_members_kyc_verified_by_staff_id_fk" FOREIGN KEY ("kyc_verified_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ipm_members" ADD CONSTRAINT "ipm_members_last_change_request_id_requests_id_fk" FOREIGN KEY ("last_change_request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ipm_members" ADD CONSTRAINT "ipm_members_stopped_by_staff_id_fk" FOREIGN KEY ("stopped_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ipm_members" ADD CONSTRAINT "ipm_members_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ipm_member_accounts_live" ON "ipm_member_accounts" USING btree ("lookup_hash") WHERE "ipm_member_accounts"."retired_at" IS NULL;--> statement-breakpoint
CREATE INDEX "ipm_members_branch_idx" ON "ipm_members" USING btree ("branch_id");--> statement-breakpoint
CREATE INDEX "requests_subject_idx" ON "requests" USING btree ("subject_type","subject_id");--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_subject" CHECK (("requests"."subject_type" = 'CUSTOMER') = ("requests"."customer_id" IS NOT NULL) AND ("requests"."subject_type" = 'CUSTOMER' OR "requests"."subject_id" IS NOT NULL));--> statement-breakpoint
-- Stage 7 · A (hand-written). Requests about something other than a customer: only Stage 7's types, each with its own
-- subject (IPM_MEMBER_CHANGE → the IPM member in its data); every earlier type stays about its customer. Never changes.
CREATE FUNCTION requests_subject_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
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
  ELSIF NEW.subject_type::text <> 'CUSTOMER' THEN
    RAISE EXCEPTION 'requests: this kind of request is about a customer' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER requests_subject_guard BEFORE INSERT OR UPDATE ON requests FOR EACH ROW EXECUTE FUNCTION requests_subject_guard();
--> statement-breakpoint
INSERT INTO counters (name, next_value) VALUES ('ipm.ref', 1);
--> statement-breakpoint
INSERT INTO request_types (code) VALUES ('IPM_MEMBER_CHANGE');
--> statement-breakpoint
-- Placeholder chain: the OH up to ipm.approvals.ohMaxPaise (REQUIRED, refused while unset), one MD up to oneMdMaxPaise,
-- both MDs above (the amount is the member's total limit). An MD may change it (a new version).
INSERT INTO approval_chain_versions (request_type, version, definition, note) VALUES
  ('IPM_MEMBER_CHANGE', 1, '{"schemaVersion":1,"steps":[{"code":"OH_APPROVAL","kind":"APPROVE","permission":"requests.approve.oh","assigneeRole":"OH","slaKey":"approvalOh","when":{"field":"amountPaise","op":"LTE","setting":"ipm.approvals.ohMaxPaise"},"differentFrom":["RAISER"]},{"code":"MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"ipm.approvals.ohMaxPaise"},"differentFrom":["RAISER"]},{"code":"SECOND_MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"ipm.approvals.oneMdMaxPaise"},"differentFrom":["RAISER","MD_APPROVAL"]}]}'::jsonb,
   'Placeholder chain (Stage 7, 3 Dec 2026): the OH up to ipm.approvals, one MD up to its limit, both MDs above. An MD may change it.');
--> statement-breakpoint
-- IPM members: never deleted; ref / creator / branch never change. Limits and the fee change only with an approved
-- IPM_MEMBER_CHANGE for this member whose terms are exactly these (named in last_change_request_id), or as a cut (both
-- caps lower or equal, fee unchanged, no request). PROPOSED → ACTIVE only with an approved ADD; STOPPED → ACTIVE only
-- with a newly approved change; ACTIVE / PROPOSED → STOPPED. A KYC verification only moves forward.
CREATE FUNCTION ipm_members_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  r requests%ROWTYPE;
  new_request boolean;
  terms_changed boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ipm_members: a member is never deleted (stop them instead)' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text <> 'PROPOSED' OR NEW.outstanding_cap_paise IS NOT NULL OR NEW.fee IS NOT NULL OR NEW.last_change_request_id IS NOT NULL
       OR NEW.kyc_verified_by IS NOT NULL THEN
      RAISE EXCEPTION 'ipm_members: a member starts PROPOSED, without limits, fee or KYC verification' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.ref <> OLD.ref OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at OR NEW.branch_id <> OLD.branch_id THEN
    RAISE EXCEPTION 'ipm_members: the reference, branch and creator never change' USING ERRCODE = 'P0001';
  END IF;
  new_request := NEW.last_change_request_id IS DISTINCT FROM OLD.last_change_request_id;
  IF new_request THEN
    SELECT * INTO r FROM requests WHERE id = NEW.last_change_request_id;
    IF NOT FOUND OR r.type <> 'IPM_MEMBER_CHANGE' OR r.status::text <> 'COMPLETED' OR r.withdrawn_at IS NOT NULL OR r.subject_id <> NEW.id
       OR (r.data->'limits'->>'outstandingCapPaise')::bigint IS DISTINCT FROM NEW.outstanding_cap_paise
       OR (r.data->'limits'->>'perInstitutionCapPaise')::bigint IS DISTINCT FROM NEW.per_institution_cap_paise
       OR (r.data->'fee') IS DISTINCT FROM NEW.fee THEN
      RAISE EXCEPTION 'ipm_members: new terms come exactly from an approved change request for this member' USING ERRCODE = 'P0001';
    END IF;
    IF OLD.last_change_request_id IS NOT NULL AND (SELECT raised_at FROM requests WHERE id = OLD.last_change_request_id) > r.raised_at THEN
      RAISE EXCEPTION 'ipm_members: an older change request cannot replace a newer one' USING ERRCODE = 'P0001';
    END IF;
  ELSE
    terms_changed := NEW.outstanding_cap_paise IS DISTINCT FROM OLD.outstanding_cap_paise
      OR NEW.per_institution_cap_paise IS DISTINCT FROM OLD.per_institution_cap_paise OR NEW.fee IS DISTINCT FROM OLD.fee;
    IF terms_changed AND (OLD.outstanding_cap_paise IS NULL OR NEW.outstanding_cap_paise IS NULL
         OR NEW.outstanding_cap_paise > OLD.outstanding_cap_paise OR NEW.per_institution_cap_paise > OLD.per_institution_cap_paise
         OR NEW.fee IS DISTINCT FROM OLD.fee) THEN
      RAISE EXCEPTION 'ipm_members: limits are raised and the fee is changed only through an approved change request' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status::text = 'PROPOSED' AND NEW.status::text = 'ACTIVE' AND new_request AND r.data->>'kind' = 'ADD')
         OR (OLD.status::text = 'STOPPED' AND NEW.status::text = 'ACTIVE' AND new_request)
         OR (OLD.status::text IN ('PROPOSED', 'ACTIVE') AND NEW.status::text = 'STOPPED')) THEN
      RAISE EXCEPTION 'ipm_members: % → % is not allowed (adding or restarting a member needs an approved change)', OLD.status, NEW.status USING ERRCODE = 'P0001';
    END IF;
  ELSIF new_request AND r.data->>'kind' = 'ADD' AND OLD.status::text <> 'PROPOSED' THEN
    RAISE EXCEPTION 'ipm_members: an ADD request applies to a proposed member only' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.kyc_verified_at IS DISTINCT FROM OLD.kyc_verified_at AND (NEW.kyc_verified_at IS NULL OR (OLD.kyc_verified_at IS NOT NULL AND NEW.kyc_verified_at <= OLD.kyc_verified_at)) THEN
    RAISE EXCEPTION 'ipm_members: a KYC verification only moves forward' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ipm_members_guard BEFORE INSERT OR UPDATE OR DELETE ON ipm_members FOR EACH ROW EXECUTE FUNCTION ipm_members_guard();
--> statement-breakpoint
-- Member bank accounts: only the verification (once, with its IPM ledger account) and the retirement (once) are recorded.
CREATE FUNCTION ipm_member_accounts_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ipm_member_accounts: an account is never deleted (retire it)' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.verified_by IS NOT NULL OR NEW.retired_by IS NOT NULL THEN
      RAISE EXCEPTION 'ipm_member_accounts: an account starts unverified' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'verified_by' - 'verified_at' - 'ledger_account_id' - 'retired_by' - 'retired_at' - 'retire_reason' - 'version')
     <> (to_jsonb(OLD) - 'verified_by' - 'verified_at' - 'ledger_account_id' - 'retired_by' - 'retired_at' - 'retire_reason' - 'version')
     OR (OLD.verified_by IS NOT NULL AND (NEW.verified_by, NEW.verified_at, NEW.ledger_account_id) IS DISTINCT FROM (OLD.verified_by, OLD.verified_at, OLD.ledger_account_id))
     OR (OLD.retired_by IS NOT NULL AND (NEW.retired_by, NEW.retired_at, NEW.retire_reason) IS DISTINCT FROM (OLD.retired_by, OLD.retired_at, OLD.retire_reason)) THEN
    RAISE EXCEPTION 'ipm_member_accounts: only the verification and the retirement are recorded, once each' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.ledger_account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ledger_accounts WHERE id = NEW.ledger_account_id AND kind::text = 'IPM') THEN
    RAISE EXCEPTION 'ipm_member_accounts: the ledger account is an IPM account' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ipm_member_accounts_guard BEFORE INSERT OR UPDATE OR DELETE ON ipm_member_accounts FOR EACH ROW EXECUTE FUNCTION ipm_member_accounts_guard();
--> statement-breakpoint
-- Institutions: never deleted; type and creator never change; the name only before approval. PROPOSED → ACTIVE with the
-- approval (set once); → STOPPED with a reason; STOPPED → ACTIVE clears the stop.
CREATE FUNCTION institutions_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'institutions: an institution is never deleted (stop it instead)' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text <> 'PROPOSED' THEN
      RAISE EXCEPTION 'institutions: an institution starts PROPOSED' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.type <> OLD.type OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at
     OR (NEW.name <> OLD.name AND OLD.status::text <> 'PROPOSED')
     OR (OLD.approved_by IS NOT NULL AND (NEW.approved_by, NEW.approved_at) IS DISTINCT FROM (OLD.approved_by, OLD.approved_at)) THEN
    RAISE EXCEPTION 'institutions: the type never changes, the name only before approval, the approval once' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status::text = 'PROPOSED' AND NEW.status::text IN ('ACTIVE', 'STOPPED'))
    OR (OLD.status::text = 'ACTIVE' AND NEW.status::text = 'STOPPED')
    OR (OLD.status::text = 'STOPPED' AND NEW.status::text = 'ACTIVE' AND OLD.approved_by IS NOT NULL)) THEN
    RAISE EXCEPTION 'institutions: % → % is not allowed', OLD.status, NEW.status USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER institutions_guard BEFORE INSERT OR UPDATE OR DELETE ON institutions FOR EACH ROW EXECUTE FUNCTION institutions_guard();
--> statement-breakpoint
-- Institution branches: the institution, the MMGC branch and the custody location never change (contact details may).
-- The location is an INSTITUTION row of the same MMGC branch.
CREATE FUNCTION institution_branches_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'institution_branches: a branch is never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM custody_locations WHERE id = NEW.custody_location_id AND kind::text = 'INSTITUTION' AND branch_id = NEW.mmgc_branch_id) THEN
      RAISE EXCEPTION 'institution_branches: its custody location is an INSTITUTION location of the same MMGC branch' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.institution_id <> OLD.institution_id OR NEW.mmgc_branch_id <> OLD.mmgc_branch_id OR NEW.custody_location_id <> OLD.custody_location_id
     OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'institution_branches: only the name, town and contact change' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER institution_branches_guard BEFORE INSERT OR UPDATE OR DELETE ON institution_branches FOR EACH ROW EXECUTE FUNCTION institution_branches_guard();
--> statement-breakpoint
-- Rate cards: versions 1, 2, 3 … per branch, starting undecided; terms never change; the decision (approve or reject) once.
CREATE FUNCTION institution_rate_cards_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'institution_rate_cards: a rate card is never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM 1 FROM institution_branches WHERE id = NEW.branch_id FOR UPDATE;
    IF NEW.version <> coalesce((SELECT max(version) FROM institution_rate_cards WHERE branch_id = NEW.branch_id), 0) + 1
       OR NEW.approved_by IS NOT NULL OR NEW.rejected_by IS NOT NULL THEN
      RAISE EXCEPTION 'institution_rate_cards: a new version follows the last one and starts undecided' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'approved_by' - 'approved_at' - 'rejected_by' - 'rejected_at' - 'reject_reason')
     <> (to_jsonb(OLD) - 'approved_by' - 'approved_at' - 'rejected_by' - 'rejected_at' - 'reject_reason')
     OR OLD.approved_by IS NOT NULL OR OLD.rejected_by IS NOT NULL THEN
    RAISE EXCEPTION 'institution_rate_cards: a rate card''s terms never change; it is approved or rejected once' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER institution_rate_cards_guard BEFORE INSERT OR UPDATE OR DELETE ON institution_rate_cards FOR EACH ROW EXECUTE FUNCTION institution_rate_cards_guard();
--> statement-breakpoint
CREATE TRIGGER institution_rate_cards_no_truncate BEFORE TRUNCATE ON institution_rate_cards FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
-- custody_locations_guard (0021) + Stage 7: INSTITUTION locations come with their institution branch (checked at commit).
CREATE OR REPLACE FUNCTION custody_locations_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    RETURN NEW;
  END IF;
  IF NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.code IS DISTINCT FROM OLD.code
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'custody_locations: only the name and the active flag of a location can change' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.active AND NOT NEW.active THEN
    IF OLD.kind::text = 'COUNTER' THEN
      RAISE EXCEPTION 'custody_locations: a branch counter cannot be switched off' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (SELECT 1 FROM gold_lots WHERE location_id = OLD.id)
       OR EXISTS (SELECT 1 FROM custody_handovers WHERE to_location_id = OLD.id AND status = 'PENDING_RECEIPT') THEN
      RAISE EXCEPTION 'custody_locations: move every lot out of this locker (and finish hand-overs to it) before switching it off' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE FUNCTION custody_locations_institution_check() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.kind::text = 'INSTITUTION' AND NOT EXISTS (SELECT 1 FROM institution_branches WHERE custody_location_id = NEW.id) THEN
    RAISE EXCEPTION 'custody_locations: an institution location is made with its institution branch' USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER custody_locations_institution_check AFTER INSERT ON custody_locations DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION custody_locations_institution_check();
