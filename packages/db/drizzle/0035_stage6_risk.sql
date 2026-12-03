CREATE TYPE "public"."band_subject_kind" AS ENUM('LOAN', 'CUSTOMER');--> statement-breakpoint
CREATE TYPE "public"."band_task_close_reason" AS ENUM('MOVED_DOWN', 'MOVED_UP', 'ACTION_LOGGED', 'LOAN_CLOSED', 'SCOPE_CHANGED');--> statement-breakpoint
CREATE TYPE "public"."revaluation_trigger" AS ENUM('RATE_APPROVED', 'NIGHTLY', 'MANUAL');--> statement-breakpoint
CREATE TABLE "loan_revaluations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"loan_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"trigger" "revaluation_trigger" NOT NULL,
	"rate_set_key" text NOT NULL,
	"rate_ids" jsonb NOT NULL,
	"value_known" boolean NOT NULL,
	"market_value_paise" bigint,
	"value_paise" bigint,
	"owed_paise" bigint NOT NULL,
	"basis" jsonb NOT NULL,
	"ltv_bps" integer,
	"customer_ltv_bps" integer,
	"band" integer,
	"bands" jsonb,
	"previous_band" integer,
	"scope" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_txid" "xid8" DEFAULT pg_current_xact_id() NOT NULL,
	CONSTRAINT "loan_revaluations_amounts" CHECK ("loan_revaluations"."owed_paise" >= 0 AND ("loan_revaluations"."value_paise" IS NULL OR "loan_revaluations"."value_paise" >= 0) AND ("loan_revaluations"."market_value_paise" IS NULL OR "loan_revaluations"."market_value_paise" >= 0)),
	CONSTRAINT "loan_revaluations_known" CHECK ("loan_revaluations"."value_known" OR ("loan_revaluations"."ltv_bps" IS NULL AND "loan_revaluations"."value_paise" IS NULL AND "loan_revaluations"."market_value_paise" IS NULL)),
	CONSTRAINT "loan_revaluations_band_bands" CHECK ("loan_revaluations"."band" IS NULL OR "loan_revaluations"."bands" IS NOT NULL),
	CONSTRAINT "loan_revaluations_band_range" CHECK (("loan_revaluations"."band" IS NULL OR "loan_revaluations"."band" BETWEEN 0 AND 4) AND ("loan_revaluations"."previous_band" IS NULL OR "loan_revaluations"."previous_band" BETWEEN 0 AND 4))
);
--> statement-breakpoint
CREATE TABLE "revaluation_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"gold_rate_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "risk_band_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_kind" "band_subject_kind" NOT NULL,
	"subject_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"loan_id" uuid,
	"branch_id" uuid NOT NULL,
	"band" integer NOT NULL,
	"ltv_bps" integer NOT NULL,
	"revaluation_id" uuid NOT NULL,
	"raised_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_reminded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"close_reason" "band_task_close_reason",
	"closed_by_revaluation_id" uuid,
	"note" text,
	CONSTRAINT "risk_band_tasks_close" CHECK (("risk_band_tasks"."closed_at" IS NULL) = ("risk_band_tasks"."close_reason" IS NULL)),
	CONSTRAINT "risk_band_tasks_subject" CHECK (("risk_band_tasks"."subject_kind" = 'LOAN') = ("risk_band_tasks"."loan_id" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "loan_revaluations" ADD CONSTRAINT "loan_revaluations_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_revaluations" ADD CONSTRAINT "loan_revaluations_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "revaluation_outbox" ADD CONSTRAINT "revaluation_outbox_gold_rate_id_gold_rates_id_fk" FOREIGN KEY ("gold_rate_id") REFERENCES "public"."gold_rates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_band_tasks" ADD CONSTRAINT "risk_band_tasks_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_band_tasks" ADD CONSTRAINT "risk_band_tasks_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_band_tasks" ADD CONSTRAINT "risk_band_tasks_revaluation_id_loan_revaluations_id_fk" FOREIGN KEY ("revaluation_id") REFERENCES "public"."loan_revaluations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_band_tasks" ADD CONSTRAINT "risk_band_tasks_closed_by_revaluation_id_loan_revaluations_id_fk" FOREIGN KEY ("closed_by_revaluation_id") REFERENCES "public"."loan_revaluations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "loan_revaluations_once" ON "loan_revaluations" USING btree ("loan_id","rate_set_key","business_date","trigger");--> statement-breakpoint
CREATE INDEX "loan_revaluations_latest" ON "loan_revaluations" USING btree ("loan_id","created_at");--> statement-breakpoint
CREATE INDEX "loan_revaluations_customer" ON "loan_revaluations" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX "revaluation_outbox_pending" ON "revaluation_outbox" USING btree ("created_at") WHERE "revaluation_outbox"."processed_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "risk_band_tasks_one_open" ON "risk_band_tasks" USING btree ("subject_kind","subject_id") WHERE "risk_band_tasks"."closed_at" IS NULL;--> statement-breakpoint
CREATE INDEX "risk_band_tasks_customer" ON "risk_band_tasks" USING btree ("customer_id");--> statement-breakpoint
-- Stage 6 guards (hand-written): revaluations are append-only; the outbox row is processed once; a band task closes once.
CREATE TRIGGER loan_revaluations_no_change BEFORE UPDATE OR DELETE ON loan_revaluations FOR EACH ROW EXECUTE FUNCTION forbid_mutation();--> statement-breakpoint
CREATE TRIGGER loan_revaluations_no_truncate BEFORE TRUNCATE ON loan_revaluations FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();--> statement-breakpoint
CREATE FUNCTION revaluation_outbox_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'revaluation_outbox rows are never deleted'; END IF;
  IF NEW.id <> OLD.id OR NEW.gold_rate_id <> OLD.gold_rate_id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'revaluation_outbox: only processed_at may change';
  END IF;
  IF OLD.processed_at IS NOT NULL THEN RAISE EXCEPTION 'revaluation_outbox: already processed'; END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER revaluation_outbox_guard BEFORE UPDATE OR DELETE ON revaluation_outbox FOR EACH ROW EXECUTE FUNCTION revaluation_outbox_guard();--> statement-breakpoint
CREATE FUNCTION risk_band_tasks_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'risk_band_tasks rows are never deleted'; END IF;
  IF NEW.subject_kind <> OLD.subject_kind OR NEW.subject_id <> OLD.subject_id OR NEW.customer_id <> OLD.customer_id
     OR NEW.loan_id IS DISTINCT FROM OLD.loan_id OR NEW.band <> OLD.band OR NEW.ltv_bps <> OLD.ltv_bps
     OR NEW.revaluation_id <> OLD.revaluation_id OR NEW.raised_at <> OLD.raised_at THEN
    RAISE EXCEPTION 'risk_band_tasks: a band task''s facts never change (raise a new one)';
  END IF;
  IF OLD.closed_at IS NOT NULL THEN RAISE EXCEPTION 'risk_band_tasks: a closed band task never changes'; END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER risk_band_tasks_guard BEFORE UPDATE OR DELETE ON risk_band_tasks FOR EACH ROW EXECUTE FUNCTION risk_band_tasks_guard();
