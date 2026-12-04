CREATE TABLE "compliance_flags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"customer_id" uuid NOT NULL,
	"dedupe_key" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "compliance_flags_dedupe" UNIQUE("dedupe_key"),
	CONSTRAINT "compliance_flags_kind" CHECK ("compliance_flags"."kind" IN ('STRUCTURING')),
	CONSTRAINT "compliance_flags_status" CHECK ("compliance_flags"."status" IN ('OPEN', 'CLEARED', 'CONFIRMED')),
	CONSTRAINT "compliance_flags_decided" CHECK (("compliance_flags"."status" = 'OPEN') = ("compliance_flags"."decided_by" IS NULL) AND ("compliance_flags"."status" = 'OPEN' OR length(trim(coalesce("compliance_flags"."reason", ''))) >= 3))
);
--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "tds_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "tds_section" text;--> statement-breakpoint
ALTER TABLE "vendors" ADD COLUMN "tds_section" text;--> statement-breakpoint
ALTER TABLE "compliance_flags" ADD CONSTRAINT "compliance_flags_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "compliance_flags" ADD CONSTRAINT "compliance_flags_decided_by_staff_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "compliance_flags_status_idx" ON "compliance_flags" USING btree ("status");--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_tds" CHECK ("expenses"."tds_paise" >= 0 AND "expenses"."tds_paise" < "expenses"."amount_paise" AND ("expenses"."tds_paise" = 0 OR "expenses"."tds_section" IS NOT NULL));--> statement-breakpoint
CREATE FUNCTION compliance_flags_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'compliance_flags: never deleted' USING ERRCODE = 'P0001'; END IF;
  IF OLD.status <> 'OPEN' OR (NEW.kind, NEW.customer_id, NEW.dedupe_key, NEW.evidence) IS DISTINCT FROM (OLD.kind, OLD.customer_id, OLD.dedupe_key, OLD.evidence) THEN
    RAISE EXCEPTION 'compliance_flags: a flag is decided once and its evidence never changes' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER compliance_flags_guard BEFORE UPDATE OR DELETE ON compliance_flags FOR EACH ROW EXECUTE FUNCTION compliance_flags_guard();
