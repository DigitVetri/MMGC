CREATE TYPE "public"."notice_delivery" AS ENUM('REGISTERED_POST_AD', 'SPEED_POST', 'HAND_DELIVERY', 'WHATSAPP');--> statement-breakpoint
CREATE TYPE "public"."recovery_source" AS ENUM('DIRECT', 'MARGIN_CALL', 'TAKEOVER_LOSS');--> statement-breakpoint
CREATE TYPE "public"."recovery_status" AS ENUM('OPEN', 'PAUSED', 'SOLD', 'REDEEMED', 'CLOSED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."recovery_step_kind" AS ENUM('FINAL_CALL', 'FIRST_NOTICE', 'SECOND_NOTICE', 'FINAL_NOTICE', 'NEWSPAPER_NOTICE', 'VALUATION', 'MD_APPROVAL', 'SALE', 'SURPLUS_OR_SHORTFALL', 'CLOSE', 'OTHER');--> statement-breakpoint
CREATE TYPE "public"."valuer_kind" AS ENUM('APPRAISER', 'INDEPENDENT');--> statement-breakpoint
CREATE TABLE "recovery_cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ref" text NOT NULL,
	"loan_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"status" "recovery_status" DEFAULT 'OPEN' NOT NULL,
	"source" "recovery_source" NOT NULL,
	"margin_call_id" uuid,
	"process" jsonb NOT NULL,
	"reason" text NOT NULL,
	"opened_by" uuid NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"close_note" text,
	CONSTRAINT "recovery_cases_ref_unique" UNIQUE("ref"),
	CONSTRAINT "recovery_cases_closed" CHECK (("recovery_cases"."status" IN ('OPEN', 'PAUSED')) = ("recovery_cases"."closed_at" IS NULL)),
	CONSTRAINT "recovery_cases_source" CHECK (("recovery_cases"."source" = 'MARGIN_CALL') = ("recovery_cases"."margin_call_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "recovery_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"case_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"kind" "recovery_step_kind" NOT NULL,
	"done_on" date NOT NULL,
	"delivery" "notice_delivery",
	"reference" text,
	"note" text,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recovery_steps_seq" CHECK ("recovery_steps"."seq" >= 1)
);
--> statement-breakpoint
CREATE TABLE "recovery_valuations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"case_id" uuid NOT NULL,
	"valuer_kind" "valuer_kind" NOT NULL,
	"valuer_staff_id" uuid,
	"valuer_name" text NOT NULL,
	"value_paise" bigint NOT NULL,
	"valued_on" date NOT NULL,
	"note" text,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recovery_valuations_value" CHECK ("recovery_valuations"."value_paise" > 0),
	CONSTRAINT "recovery_valuations_appraiser" CHECK (("recovery_valuations"."valuer_kind" = 'APPRAISER') = ("recovery_valuations"."valuer_staff_id" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "recovery_cases" ADD CONSTRAINT "recovery_cases_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_cases" ADD CONSTRAINT "recovery_cases_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_cases" ADD CONSTRAINT "recovery_cases_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_cases" ADD CONSTRAINT "recovery_cases_margin_call_id_margin_calls_id_fk" FOREIGN KEY ("margin_call_id") REFERENCES "public"."margin_calls"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_cases" ADD CONSTRAINT "recovery_cases_opened_by_staff_id_fk" FOREIGN KEY ("opened_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_steps" ADD CONSTRAINT "recovery_steps_case_id_recovery_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."recovery_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_steps" ADD CONSTRAINT "recovery_steps_recorded_by_staff_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_valuations" ADD CONSTRAINT "recovery_valuations_case_id_recovery_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."recovery_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_valuations" ADD CONSTRAINT "recovery_valuations_valuer_staff_id_staff_id_fk" FOREIGN KEY ("valuer_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_valuations" ADD CONSTRAINT "recovery_valuations_recorded_by_staff_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recovery_cases_one_live_per_loan" ON "recovery_cases" USING btree ("loan_id") WHERE "recovery_cases"."status" IN ('OPEN', 'PAUSED');--> statement-breakpoint
CREATE INDEX "recovery_cases_status" ON "recovery_cases" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "recovery_steps_case_seq" ON "recovery_steps" USING btree ("case_id","seq");--> statement-breakpoint
CREATE INDEX "recovery_valuations_case" ON "recovery_valuations" USING btree ("case_id");--> statement-breakpoint
-- Stage 6 · E2 (hand-written). A case's process is set once; a closed case never changes; steps are recorded in the
-- process's order, no earlier than its days allow, only while the case is open; steps and valuations never change.
INSERT INTO counters (name, next_value) VALUES ('recovery.ref', 1);--> statement-breakpoint
CREATE FUNCTION recovery_cases_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'recovery_cases: a recovery case is never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status::text NOT IN ('OPEN', 'PAUSED') THEN
    RAISE EXCEPTION 'recovery_cases: a closed recovery case does not change' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.ref, NEW.loan_id, NEW.customer_id, NEW.branch_id, NEW.source, NEW.margin_call_id, NEW.process, NEW.reason, NEW.opened_by, NEW.opened_at)
     IS DISTINCT FROM (OLD.ref, OLD.loan_id, OLD.customer_id, OLD.branch_id, OLD.source, OLD.margin_call_id, OLD.process, OLD.reason, OLD.opened_by, OLD.opened_at) THEN
    RAISE EXCEPTION 'recovery_cases: how a case was opened, and its process, do not change' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER recovery_cases_guard BEFORE UPDATE OR DELETE ON recovery_cases FOR EACH ROW EXECUTE FUNCTION recovery_cases_guard();--> statement-breakpoint
CREATE TRIGGER recovery_cases_no_truncate BEFORE TRUNCATE ON recovery_cases FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();--> statement-breakpoint
CREATE FUNCTION recovery_steps_insert_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  c recovery_cases%ROWTYPE;
  n int;
  prev date;
  s jsonb;
BEGIN
  SELECT * INTO c FROM recovery_cases WHERE id = NEW.case_id FOR UPDATE;
  IF c.status::text <> 'OPEN' THEN
    RAISE EXCEPTION 'recovery_steps: steps are recorded only on an open case' USING ERRCODE = 'P0001';
  END IF;
  SELECT count(*), max(done_on) INTO n, prev FROM recovery_steps WHERE case_id = NEW.case_id;
  s := c.process -> 'process' -> 'steps' -> (NEW.seq - 1);
  IF NEW.seq <> n + 1 OR s IS NULL OR s ->> 'kind' <> NEW.kind::text THEN
    RAISE EXCEPTION 'recovery_steps: steps are recorded in the order of the case''s process' USING ERRCODE = 'P0001';
  END IF;
  IF prev IS NOT NULL AND NEW.done_on < prev + ((s ->> 'minDaysAfterPrevious')::int) THEN
    RAISE EXCEPTION 'recovery_steps: too soon after the step before (the process''s days)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER recovery_steps_insert_guard BEFORE INSERT ON recovery_steps FOR EACH ROW EXECUTE FUNCTION recovery_steps_insert_guard();--> statement-breakpoint
CREATE TRIGGER recovery_steps_no_change BEFORE UPDATE OR DELETE ON recovery_steps FOR EACH ROW EXECUTE FUNCTION forbid_mutation();--> statement-breakpoint
CREATE TRIGGER recovery_steps_no_truncate BEFORE TRUNCATE ON recovery_steps FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();--> statement-breakpoint
CREATE TRIGGER recovery_valuations_no_change BEFORE UPDATE OR DELETE ON recovery_valuations FOR EACH ROW EXECUTE FUNCTION forbid_mutation();--> statement-breakpoint
CREATE TRIGGER recovery_valuations_no_truncate BEFORE TRUNCATE ON recovery_valuations FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
