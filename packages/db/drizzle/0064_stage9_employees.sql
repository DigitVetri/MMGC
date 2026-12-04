CREATE SEQUENCE "public"."employee_code_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "employee_change_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"field" text NOT NULL,
	"new_value" text NOT NULL,
	"requested_by" uuid NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_change_requests_field" CHECK ("employee_change_requests"."field" IN ('mobile', 'presentAddress', 'emergencyContactName', 'emergencyContactPhone')),
	CONSTRAINT "employee_change_requests_status" CHECK ("employee_change_requests"."status" IN ('PENDING', 'APPROVED', 'REJECTED')),
	CONSTRAINT "employee_change_requests_decider" CHECK ("employee_change_requests"."decided_by" IS NULL OR "employee_change_requests"."decided_by" <> "employee_change_requests"."requested_by")
);
--> statement-breakpoint
CREATE TABLE "employee_secrets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"ciphertext" text NOT NULL,
	"last4" text NOT NULL,
	"lookup_hash" text,
	"ifsc" text,
	"added_by" uuid NOT NULL,
	"verified_by" uuid,
	"verified_at" timestamp with time zone,
	"superseded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_secrets_kind" CHECK ("employee_secrets"."kind" IN ('PAN', 'AADHAAR', 'BANK_ACCOUNT', 'UAN', 'ESI_IP')),
	CONSTRAINT "employee_secrets_verifier" CHECK ("employee_secrets"."verified_by" IS NULL OR "employee_secrets"."verified_by" <> "employee_secrets"."added_by")
);
--> statement-breakpoint
CREATE TABLE "employees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"full_name" text NOT NULL,
	"mobile" text NOT NULL,
	"branch_id" uuid NOT NULL,
	"department" text NOT NULL,
	"designation" text NOT NULL,
	"reporting_head_id" uuid,
	"join_date" date NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"staff_id" uuid,
	"present_address" text,
	"emergency_contact_name" text,
	"emergency_contact_phone" text,
	"do_not_rehire" boolean DEFAULT false NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "employees_code_unique" UNIQUE("code"),
	CONSTRAINT "employees_staff_id_unique" UNIQUE("staff_id"),
	CONSTRAINT "employees_status" CHECK ("employees"."status" IN ('ACTIVE', 'ON_NOTICE', 'EXITED')),
	CONSTRAINT "employees_mobile" CHECK ("employees"."mobile" ~ '^[6-9][0-9]{9}$'),
	CONSTRAINT "employees_name" CHECK (length(trim("employees"."full_name")) >= 2)
);
--> statement-breakpoint
ALTER TABLE "employee_change_requests" ADD CONSTRAINT "employee_change_requests_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_change_requests" ADD CONSTRAINT "employee_change_requests_requested_by_staff_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_change_requests" ADD CONSTRAINT "employee_change_requests_decided_by_staff_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_secrets" ADD CONSTRAINT "employee_secrets_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_secrets" ADD CONSTRAINT "employee_secrets_added_by_staff_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_secrets" ADD CONSTRAINT "employee_secrets_verified_by_staff_id_fk" FOREIGN KEY ("verified_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "employee_change_requests_one_pending" ON "employee_change_requests" USING btree ("employee_id","field") WHERE "employee_change_requests"."status" = 'PENDING';--> statement-breakpoint
CREATE UNIQUE INDEX "employee_secrets_current" ON "employee_secrets" USING btree ("employee_id","kind") WHERE "employee_secrets"."superseded_at" IS NULL;--> statement-breakpoint
CREATE INDEX "employee_secrets_lookup_idx" ON "employee_secrets" USING btree ("lookup_hash");--> statement-breakpoint
CREATE INDEX "employees_branch_idx" ON "employees" USING btree ("branch_id");--> statement-breakpoint
-- Employees are never deleted; the code never changes; the status only moves forward (ACTIVE → ON_NOTICE → EXITED).
CREATE FUNCTION employees_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE o int; n int;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'employees: never deleted' USING ERRCODE = 'P0001'; END IF;
  IF NEW.code <> OLD.code THEN RAISE EXCEPTION 'employees: the code never changes' USING ERRCODE = 'P0001'; END IF;
  o := array_position(ARRAY['ACTIVE', 'ON_NOTICE', 'EXITED'], OLD.status);
  n := array_position(ARRAY['ACTIVE', 'ON_NOTICE', 'EXITED'], NEW.status);
  IF n < o THEN RAISE EXCEPTION 'employees: the status only moves forward' USING ERRCODE = 'P0001'; END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER employees_guard BEFORE UPDATE OR DELETE ON employees FOR EACH ROW EXECUTE FUNCTION employees_guard();
--> statement-breakpoint
-- Vault rows: never deleted; only superseded once, or verified once; the value never changes.
CREATE FUNCTION employee_secrets_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'employee_secrets: never deleted' USING ERRCODE = 'P0001'; END IF;
  IF (NEW.employee_id, NEW.kind, NEW.ciphertext, NEW.last4, NEW.lookup_hash, NEW.ifsc, NEW.added_by) IS DISTINCT FROM
     (OLD.employee_id, OLD.kind, OLD.ciphertext, OLD.last4, OLD.lookup_hash, OLD.ifsc, OLD.added_by)
     OR (OLD.superseded_at IS NOT NULL AND NEW.superseded_at IS DISTINCT FROM OLD.superseded_at)
     OR (OLD.verified_by IS NOT NULL AND (NEW.verified_by, NEW.verified_at) IS DISTINCT FROM (OLD.verified_by, OLD.verified_at)) THEN
    RAISE EXCEPTION 'employee_secrets: the value never changes; superseded or verified once' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER employee_secrets_guard BEFORE UPDATE OR DELETE ON employee_secrets FOR EACH ROW EXECUTE FUNCTION employee_secrets_guard();
--> statement-breakpoint
-- Change requests: decided once; the request never changes; never deleted.
CREATE FUNCTION employee_change_requests_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'employee_change_requests: never deleted' USING ERRCODE = 'P0001'; END IF;
  IF OLD.status <> 'PENDING' OR (NEW.employee_id, NEW.field, NEW.new_value, NEW.requested_by) IS DISTINCT FROM (OLD.employee_id, OLD.field, OLD.new_value, OLD.requested_by) THEN
    RAISE EXCEPTION 'employee_change_requests: decided once; the request never changes' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER employee_change_requests_guard BEFORE UPDATE OR DELETE ON employee_change_requests FOR EACH ROW EXECUTE FUNCTION employee_change_requests_guard();
