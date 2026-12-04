CREATE TABLE "kyc_mismatch_clearances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"codes" jsonb NOT NULL,
	"reason" text NOT NULL,
	"cleared_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "risk_signals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"route_role" text NOT NULL,
	"customer_id" uuid,
	"fingerprint" text NOT NULL,
	"details" jsonb NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"dismissed_by" uuid,
	"dismissed_at" timestamp with time zone,
	"dismiss_reason" text,
	CONSTRAINT "risk_signals_fingerprint_unique" UNIQUE("fingerprint"),
	CONSTRAINT "risk_signals_status" CHECK ("risk_signals"."status" IN ('OPEN', 'DISMISSED')),
	CONSTRAINT "risk_signals_dismissed" CHECK (("risk_signals"."status" = 'DISMISSED') = ("risk_signals"."dismissed_at" IS NOT NULL) AND ("risk_signals"."dismissed_at" IS NULL OR ("risk_signals"."dismissed_by" IS NOT NULL AND "risk_signals"."dismiss_reason" IS NOT NULL)))
);
--> statement-breakpoint
ALTER TABLE "kyc_mismatch_clearances" ADD CONSTRAINT "kyc_mismatch_clearances_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kyc_mismatch_clearances" ADD CONSTRAINT "kyc_mismatch_clearances_cleared_by_staff_id_fk" FOREIGN KEY ("cleared_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_signals" ADD CONSTRAINT "risk_signals_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_signals" ADD CONSTRAINT "risk_signals_dismissed_by_staff_id_fk" FOREIGN KEY ("dismissed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "kyc_mismatch_clearances_one" ON "kyc_mismatch_clearances" USING btree ("customer_id","fingerprint");--> statement-breakpoint
CREATE INDEX "risk_signals_open" ON "risk_signals" USING btree ("status","route_role");--> statement-breakpoint
CREATE TRIGGER kyc_mismatch_clearances_no_update BEFORE UPDATE OR DELETE ON kyc_mismatch_clearances FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
-- Signals: never deleted; the finding never changes; dismissed once.
CREATE FUNCTION risk_signals_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'DISMISSED' OR (NEW.kind, NEW.route_role, NEW.customer_id, NEW.fingerprint, NEW.details) IS DISTINCT FROM (OLD.kind, OLD.route_role, OLD.customer_id, OLD.fingerprint, OLD.details) THEN
    RAISE EXCEPTION 'risk_signals: a signal never changes and is dismissed once' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER risk_signals_guard BEFORE UPDATE OR DELETE ON risk_signals FOR EACH ROW EXECUTE FUNCTION risk_signals_guard();
