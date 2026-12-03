CREATE TYPE "public"."margin_call_status" AS ENUM('AWAITING_APPROVAL', 'OPEN', 'MET', 'BACK_BELOW', 'LOAN_CLOSED', 'LAPSED', 'CANCELLED');--> statement-breakpoint
ALTER TYPE "public"."message_template_kind" ADD VALUE 'MARGIN_CALL';--> statement-breakpoint
CREATE TABLE "margin_call_extensions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"margin_call_id" uuid NOT NULL,
	"from_deadline" date NOT NULL,
	"to_deadline" date NOT NULL,
	"days" integer NOT NULL,
	"reason" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "margin_call_extensions_days" CHECK ("margin_call_extensions"."days" >= 1 AND "margin_call_extensions"."to_deadline" > "margin_call_extensions"."from_deadline")
);
--> statement-breakpoint
CREATE TABLE "margin_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ref" text NOT NULL,
	"loan_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"status" "margin_call_status" NOT NULL,
	"raised_by_revaluation_id" uuid NOT NULL,
	"raised_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ltv_bps" integer NOT NULL,
	"cure_ltv_bps" integer NOT NULL,
	"owed_paise" bigint NOT NULL,
	"value_paise" bigint NOT NULL,
	"payment_paise" bigint NOT NULL,
	"gold_mg" bigint,
	"gold_value_paise" bigint NOT NULL,
	"notice_approved_by" uuid,
	"notice_approved_at" timestamp with time zone,
	"notice_sent_by" uuid,
	"notice_sent_at" timestamp with time zone,
	"deadline" date,
	"second_notice" integer DEFAULT 0 NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"closed_by_revaluation_id" uuid,
	"close_note" text,
	CONSTRAINT "margin_calls_ref_unique" UNIQUE("ref"),
	CONSTRAINT "margin_calls_live_open" CHECK (("margin_calls"."status" IN ('AWAITING_APPROVAL', 'OPEN')) = ("margin_calls"."closed_at" IS NULL)),
	CONSTRAINT "margin_calls_open_deadline" CHECK ("margin_calls"."status" <> 'OPEN' OR "margin_calls"."deadline" IS NOT NULL),
	CONSTRAINT "margin_calls_amounts" CHECK ("margin_calls"."payment_paise" >= 0 AND "margin_calls"."gold_value_paise" >= 0 AND "margin_calls"."owed_paise" >= 0 AND "margin_calls"."value_paise" > 0)
);
--> statement-breakpoint
ALTER TABLE "margin_call_extensions" ADD CONSTRAINT "margin_call_extensions_margin_call_id_margin_calls_id_fk" FOREIGN KEY ("margin_call_id") REFERENCES "public"."margin_calls"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "margin_call_extensions" ADD CONSTRAINT "margin_call_extensions_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "margin_calls" ADD CONSTRAINT "margin_calls_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "margin_calls" ADD CONSTRAINT "margin_calls_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "margin_calls" ADD CONSTRAINT "margin_calls_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "margin_calls" ADD CONSTRAINT "margin_calls_raised_by_revaluation_id_loan_revaluations_id_fk" FOREIGN KEY ("raised_by_revaluation_id") REFERENCES "public"."loan_revaluations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "margin_calls" ADD CONSTRAINT "margin_calls_notice_approved_by_staff_id_fk" FOREIGN KEY ("notice_approved_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "margin_calls" ADD CONSTRAINT "margin_calls_notice_sent_by_staff_id_fk" FOREIGN KEY ("notice_sent_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "margin_calls" ADD CONSTRAINT "margin_calls_closed_by_staff_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "margin_calls" ADD CONSTRAINT "margin_calls_closed_by_revaluation_id_loan_revaluations_id_fk" FOREIGN KEY ("closed_by_revaluation_id") REFERENCES "public"."loan_revaluations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "margin_call_extensions_call" ON "margin_call_extensions" USING btree ("margin_call_id");--> statement-breakpoint
CREATE UNIQUE INDEX "margin_calls_one_live_per_loan" ON "margin_calls" USING btree ("loan_id") WHERE "margin_calls"."status" IN ('AWAITING_APPROVAL', 'OPEN');--> statement-breakpoint
CREATE INDEX "margin_calls_status" ON "margin_calls" USING btree ("status","deadline");--> statement-breakpoint
CREATE INDEX "margin_calls_customer" ON "margin_calls" USING btree ("customer_id");--> statement-breakpoint
-- Stage 6 · E1 (hand-written). Extensions are append-only; a call's raised figures never change; a closed call never
-- changes; the deadline is set once (notice approved) and then moves only by an extension row (or a second notice).
INSERT INTO counters (name, next_value) VALUES ('margin_call.ref', 1);--> statement-breakpoint
CREATE TRIGGER margin_call_extensions_no_change BEFORE UPDATE OR DELETE ON margin_call_extensions FOR EACH ROW EXECUTE FUNCTION forbid_mutation();--> statement-breakpoint
CREATE TRIGGER margin_call_extensions_no_truncate BEFORE TRUNCATE ON margin_call_extensions FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();--> statement-breakpoint
CREATE FUNCTION margin_calls_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'margin_calls: a margin call is never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status::text NOT IN ('AWAITING_APPROVAL', 'OPEN') THEN
    RAISE EXCEPTION 'margin_calls: a closed margin call does not change' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.ref, NEW.loan_id, NEW.customer_id, NEW.branch_id, NEW.raised_by_revaluation_id, NEW.raised_at, NEW.ltv_bps, NEW.cure_ltv_bps,
      NEW.owed_paise, NEW.value_paise, NEW.payment_paise, NEW.gold_mg, NEW.gold_value_paise)
     IS DISTINCT FROM (OLD.ref, OLD.loan_id, OLD.customer_id, OLD.branch_id, OLD.raised_by_revaluation_id, OLD.raised_at, OLD.ltv_bps,
      OLD.cure_ltv_bps, OLD.owed_paise, OLD.value_paise, OLD.payment_paise, OLD.gold_mg, OLD.gold_value_paise) THEN
    RAISE EXCEPTION 'margin_calls: what a margin call asked for does not change' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.deadline IS NOT NULL AND NEW.deadline IS DISTINCT FROM OLD.deadline AND NEW.second_notice = OLD.second_notice AND NOT EXISTS (
    SELECT 1 FROM margin_call_extensions x WHERE x.margin_call_id = NEW.id AND x.from_deadline = OLD.deadline AND x.to_deadline = NEW.deadline) THEN
    RAISE EXCEPTION 'margin_calls: the deadline moves only by a recorded extension' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.second_notice < OLD.second_notice THEN
    RAISE EXCEPTION 'margin_calls: a second notice is not undone' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER margin_calls_guard BEFORE UPDATE OR DELETE ON margin_calls FOR EACH ROW EXECUTE FUNCTION margin_calls_guard();--> statement-breakpoint
CREATE TRIGGER margin_calls_no_truncate BEFORE TRUNCATE ON margin_calls FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
