CREATE TABLE "customer_deaths" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"died_on" date NOT NULL,
	"note" text NOT NULL,
	"reported_by" uuid NOT NULL,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_deaths_confirm" CHECK (("customer_deaths"."confirmed_by" IS NULL) = ("customer_deaths"."confirmed_at" IS NULL) AND ("customer_deaths"."confirmed_by" IS NULL OR "customer_deaths"."confirmed_by" <> "customer_deaths"."reported_by")),
	CONSTRAINT "customer_deaths_note" CHECK (length(trim("customer_deaths"."note")) >= 3)
);
--> statement-breakpoint
CREATE TABLE "customer_kyc_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"risk_level" text NOT NULL,
	"kyc_date" date NOT NULL,
	"next_due_date" date NOT NULL,
	"note" text NOT NULL,
	"by_staff" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_kyc_reviews_kind" CHECK ("customer_kyc_reviews"."kind" IN ('RISK_SET', 'REKYC_DONE')),
	CONSTRAINT "customer_kyc_reviews_level" CHECK ("customer_kyc_reviews"."risk_level" IN ('LOW', 'MEDIUM', 'HIGH')),
	CONSTRAINT "customer_kyc_reviews_note" CHECK (length(trim("customer_kyc_reviews"."note")) >= 3),
	CONSTRAINT "customer_kyc_reviews_due" CHECK ("customer_kyc_reviews"."next_due_date" > "customer_kyc_reviews"."kyc_date")
);
--> statement-breakpoint
ALTER TABLE "customer_deaths" ADD CONSTRAINT "customer_deaths_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_deaths" ADD CONSTRAINT "customer_deaths_reported_by_staff_id_fk" FOREIGN KEY ("reported_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_deaths" ADD CONSTRAINT "customer_deaths_confirmed_by_staff_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_kyc_reviews" ADD CONSTRAINT "customer_kyc_reviews_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_kyc_reviews" ADD CONSTRAINT "customer_kyc_reviews_by_staff_staff_id_fk" FOREIGN KEY ("by_staff") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_deaths_customer_uq" ON "customer_deaths" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "customer_kyc_reviews_customer_idx" ON "customer_kyc_reviews" USING btree ("customer_id","created_at");--> statement-breakpoint
-- Fix (C, 0059): the witness exception read cash_counts columns in one expression, so on other tables the guard failed
-- with "record old has no field witness_by" instead of its own message. Nested IFs read them only for cash_counts.
CREATE OR REPLACE FUNCTION day_close_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'cash_counts' THEN
    IF OLD.witness_by IS NULL AND NEW.witness_by IS NOT NULL AND NEW.denominations = OLD.denominations AND NEW.total_paise = OLD.total_paise
       AND NEW.counted_by = OLD.counted_by AND NEW.account_id = OLD.account_id AND NEW.close_id = OLD.close_id THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION '%: written once, never changed or deleted', TG_TABLE_NAME USING ERRCODE = 'P0001';
END
$$;
--> statement-breakpoint
CREATE TRIGGER customer_kyc_reviews_append_only BEFORE UPDATE OR DELETE ON customer_kyc_reviews FOR EACH ROW EXECUTE FUNCTION day_close_append_only();
--> statement-breakpoint
CREATE FUNCTION customer_deaths_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'customer_deaths: never deleted' USING ERRCODE = 'P0001'; END IF;
  IF OLD.confirmed_by IS NOT NULL OR (NEW.customer_id, NEW.died_on, NEW.note, NEW.reported_by) IS DISTINCT FROM (OLD.customer_id, OLD.died_on, OLD.note, OLD.reported_by) THEN
    RAISE EXCEPTION 'customer_deaths: confirmed once; the report never changes' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER customer_deaths_guard BEFORE UPDATE OR DELETE ON customer_deaths FOR EACH ROW EXECUTE FUNCTION customer_deaths_guard();
