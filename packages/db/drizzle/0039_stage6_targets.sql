CREATE TABLE "collection_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"collector_staff_id" uuid NOT NULL,
	"month" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"set_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_targets_month" CHECK ("collection_targets"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "collection_targets_amount" CHECK ("collection_targets"."amount_paise" >= 0)
);
--> statement-breakpoint
ALTER TABLE "collection_targets" ADD CONSTRAINT "collection_targets_collector_staff_id_staff_id_fk" FOREIGN KEY ("collector_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_targets" ADD CONSTRAINT "collection_targets_set_by_staff_id_fk" FOREIGN KEY ("set_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "collection_targets_lookup" ON "collection_targets" USING btree ("collector_staff_id","month","created_at");--> statement-breakpoint
-- Stage 6 · F guard (hand-written): a target is never edited (a new row replaces it).
CREATE TRIGGER collection_targets_no_change BEFORE UPDATE OR DELETE ON collection_targets FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
