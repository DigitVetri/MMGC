CREATE TABLE "ai_field_outcomes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"helper" text NOT NULL,
	"doc_type" text NOT NULL,
	"field" text NOT NULL,
	"outcome" text NOT NULL,
	"confidence_pct" integer NOT NULL,
	"staff_id" uuid NOT NULL,
	"entity_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_field_outcomes_outcome" CHECK ("ai_field_outcomes"."outcome" IN ('CONFIRMED', 'CORRECTED', 'UNREAD')),
	CONSTRAINT "ai_field_outcomes_pct" CHECK ("ai_field_outcomes"."confidence_pct" BETWEEN 0 AND 100)
);
--> statement-breakpoint
CREATE TABLE "ai_type_pauses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"doc_type" text NOT NULL,
	"month" text NOT NULL,
	"corrected_pct" integer NOT NULL,
	"paused_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resumed_by" uuid,
	"resumed_at" timestamp with time zone,
	"resume_reason" text,
	CONSTRAINT "ai_type_pauses_resumed" CHECK (("ai_type_pauses"."resumed_by" IS NULL) = ("ai_type_pauses"."resumed_at" IS NULL) AND ("ai_type_pauses"."resumed_at" IS NULL OR "ai_type_pauses"."resume_reason" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "ai_value_hashes" jsonb;--> statement-breakpoint
ALTER TABLE "ai_field_outcomes" ADD CONSTRAINT "ai_field_outcomes_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_type_pauses" ADD CONSTRAINT "ai_type_pauses_resumed_by_staff_id_fk" FOREIGN KEY ("resumed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_field_outcomes_type_at" ON "ai_field_outcomes" USING btree ("doc_type","at");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_type_pauses_one" ON "ai_type_pauses" USING btree ("doc_type","month");--> statement-breakpoint
-- Outcomes are a record: never changed or removed. A pause is resumed once and never removed.
CREATE TRIGGER ai_field_outcomes_no_update BEFORE UPDATE OR DELETE ON ai_field_outcomes FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE FUNCTION ai_type_pauses_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.resumed_at IS NOT NULL OR (NEW.doc_type, NEW.month, NEW.corrected_pct, NEW.paused_at) IS DISTINCT FROM (OLD.doc_type, OLD.month, OLD.corrected_pct, OLD.paused_at) THEN
    RAISE EXCEPTION 'ai_type_pauses: a pause is resumed once and never removed' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ai_type_pauses_guard BEFORE UPDATE OR DELETE ON ai_type_pauses FOR EACH ROW EXECUTE FUNCTION ai_type_pauses_guard();
