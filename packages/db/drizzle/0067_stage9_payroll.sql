ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'PAYROLL' BEFORE 'TAKEOVER_PAYOUT';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'SALARY_PAYMENT' BEFORE 'TAKEOVER_PAYOUT';--> statement-breakpoint
CREATE TABLE "payroll_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"structure_id" uuid NOT NULL,
	"unpaid_units" integer NOT NULL,
	"adjustments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"result" jsonb NOT NULL,
	"gross_paise" bigint NOT NULL,
	"deductions_paise" bigint NOT NULL,
	"net_paise" bigint NOT NULL,
	CONSTRAINT "payroll_lines_net" CHECK ("payroll_lines"."net_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payroll_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"month" text NOT NULL,
	"status" text DEFAULT 'PREPARED' NOT NULL,
	"prepared_by" uuid NOT NULL,
	"reviewed_by" uuid,
	"approved_by" uuid,
	"transaction_id" uuid,
	"payment_account_id" uuid,
	"payment_prepared_by" uuid,
	"payment_checked_by" uuid,
	"payment_ref" text,
	"payment_transaction_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "payroll_runs_month_unique" UNIQUE("month"),
	CONSTRAINT "payroll_runs_status" CHECK ("payroll_runs"."status" IN ('PREPARED', 'REVIEWED', 'APPROVED', 'PAID')),
	CONSTRAINT "payroll_runs_people" CHECK (("payroll_runs"."reviewed_by" IS NULL OR "payroll_runs"."reviewed_by" <> "payroll_runs"."prepared_by") AND ("payroll_runs"."approved_by" IS NULL OR ("payroll_runs"."approved_by" <> "payroll_runs"."prepared_by" AND "payroll_runs"."approved_by" <> "payroll_runs"."reviewed_by"))),
	CONSTRAINT "payroll_runs_payers" CHECK ("payroll_runs"."payment_checked_by" IS NULL OR "payroll_runs"."payment_checked_by" <> "payroll_runs"."payment_prepared_by"),
	CONSTRAINT "payroll_runs_month" CHECK ("payroll_runs"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
--> statement-breakpoint
CREATE TABLE "salary_structures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"components" jsonb NOT NULL,
	"status" text DEFAULT 'PROPOSED' NOT NULL,
	"note" text NOT NULL,
	"proposed_by" uuid NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "salary_structures_status" CHECK ("salary_structures"."status" IN ('PROPOSED', 'APPROVED', 'REJECTED')),
	CONSTRAINT "salary_structures_decider" CHECK ("salary_structures"."decided_by" IS NULL OR "salary_structures"."decided_by" <> "salary_structures"."proposed_by")
);
--> statement-breakpoint
ALTER TABLE "payroll_lines" ADD CONSTRAINT "payroll_lines_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_lines" ADD CONSTRAINT "payroll_lines_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_lines" ADD CONSTRAINT "payroll_lines_structure_id_salary_structures_id_fk" FOREIGN KEY ("structure_id") REFERENCES "public"."salary_structures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_prepared_by_staff_id_fk" FOREIGN KEY ("prepared_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_reviewed_by_staff_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_approved_by_staff_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_payment_prepared_by_staff_id_fk" FOREIGN KEY ("payment_prepared_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_payment_checked_by_staff_id_fk" FOREIGN KEY ("payment_checked_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_structures" ADD CONSTRAINT "salary_structures_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_structures" ADD CONSTRAINT "salary_structures_proposed_by_staff_id_fk" FOREIGN KEY ("proposed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salary_structures" ADD CONSTRAINT "salary_structures_decided_by_staff_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_lines_one" ON "payroll_lines" USING btree ("run_id","employee_id");--> statement-breakpoint
CREATE UNIQUE INDEX "salary_structures_one_live" ON "salary_structures" USING btree ("employee_id","effective_from") WHERE "salary_structures"."status" <> 'REJECTED';--> statement-breakpoint
-- Salary structures: never deleted; the figures never change; decided once.
CREATE FUNCTION salary_structures_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'salary_structures: never deleted' USING ERRCODE = 'P0001'; END IF;
  IF OLD.status <> 'PROPOSED' OR (NEW.employee_id, NEW.effective_from, NEW.components, NEW.note, NEW.proposed_by) IS DISTINCT FROM (OLD.employee_id, OLD.effective_from, OLD.components, OLD.note, OLD.proposed_by) THEN
    RAISE EXCEPTION 'salary_structures: the figures never change; decided once' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER salary_structures_guard BEFORE UPDATE OR DELETE ON salary_structures FOR EACH ROW EXECUTE FUNCTION salary_structures_guard();
--> statement-breakpoint
-- Runs: never deleted; the month never changes; PREPARED → REVIEWED → APPROVED → PAID (payment details only while APPROVED).
CREATE FUNCTION payroll_runs_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'payroll_runs: never deleted' USING ERRCODE = 'P0001'; END IF;
  IF NEW.month <> OLD.month OR NEW.prepared_by <> OLD.prepared_by
     OR NOT ((OLD.status, NEW.status) IN (('PREPARED', 'PREPARED'), ('PREPARED', 'REVIEWED'), ('REVIEWED', 'APPROVED'), ('APPROVED', 'APPROVED'), ('APPROVED', 'PAID'))) THEN
    RAISE EXCEPTION 'payroll_runs: a run only moves forward (prepared, reviewed, approved, paid)' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'PAID' OR (OLD.transaction_id IS NOT NULL AND NEW.transaction_id IS DISTINCT FROM OLD.transaction_id) THEN
    RAISE EXCEPTION 'payroll_runs: a posted run never changes' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payroll_runs_guard BEFORE UPDATE OR DELETE ON payroll_runs FOR EACH ROW EXECUTE FUNCTION payroll_runs_guard();
--> statement-breakpoint
-- Lines change only while their run is PREPARED (HR re-prepares or adjusts before the OH reviews).
CREATE FUNCTION payroll_lines_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE s text;
BEGIN
  SELECT status INTO s FROM payroll_runs WHERE id = COALESCE(NEW.run_id, OLD.run_id);
  IF s IS DISTINCT FROM 'PREPARED' THEN
    RAISE EXCEPTION 'payroll_lines: a reviewed run''s lines never change' USING ERRCODE = 'P0001';
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;
--> statement-breakpoint
CREATE TRIGGER payroll_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON payroll_lines FOR EACH ROW EXECUTE FUNCTION payroll_lines_guard();
