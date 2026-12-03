CREATE TYPE "public"."collection_list_reason" AS ENUM('DUE', 'OVERDUE', 'BAND', 'PROMISE', 'BROKEN', 'CALL_BACK');--> statement-breakpoint
CREATE TABLE "collection_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"collector_staff_id" uuid,
	"assigned_by" uuid NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "collection_list_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_date" date NOT NULL,
	"customer_id" uuid NOT NULL,
	"collector_staff_id" uuid,
	"overflow_from_staff_id" uuid,
	"branch_id" uuid NOT NULL,
	"loan_ids" jsonb NOT NULL,
	"reason" "collection_list_reason" NOT NULL,
	"carried" boolean DEFAULT false NOT NULL,
	"due_paise" bigint NOT NULL,
	"days_overdue" integer NOT NULL,
	"ltv_bps" integer,
	"band" integer,
	"score_bps" integer NOT NULL,
	"score_parts" jsonb NOT NULL,
	"rank" integer NOT NULL,
	"done_at" timestamp with time zone,
	"done_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_list_items_amounts" CHECK ("collection_list_items"."due_paise" >= 0 AND "collection_list_items"."days_overdue" >= 0 AND "collection_list_items"."score_bps" BETWEEN 0 AND 10000 AND "collection_list_items"."rank" >= 1),
	CONSTRAINT "collection_list_items_done" CHECK (("collection_list_items"."done_at" IS NULL) = ("collection_list_items"."done_by" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "collection_list_runs" (
	"business_date" date PRIMARY KEY NOT NULL,
	"built_at" timestamp with time zone DEFAULT now() NOT NULL,
	"item_count" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "collection_assignments" ADD CONSTRAINT "collection_assignments_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_assignments" ADD CONSTRAINT "collection_assignments_collector_staff_id_staff_id_fk" FOREIGN KEY ("collector_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_assignments" ADD CONSTRAINT "collection_assignments_assigned_by_staff_id_fk" FOREIGN KEY ("assigned_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_list_items" ADD CONSTRAINT "collection_list_items_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_list_items" ADD CONSTRAINT "collection_list_items_collector_staff_id_staff_id_fk" FOREIGN KEY ("collector_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_list_items" ADD CONSTRAINT "collection_list_items_overflow_from_staff_id_staff_id_fk" FOREIGN KEY ("overflow_from_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_list_items" ADD CONSTRAINT "collection_list_items_done_by_staff_id_fk" FOREIGN KEY ("done_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "collection_assignments_customer" ON "collection_assignments" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "collection_list_items_day_customer" ON "collection_list_items" USING btree ("business_date","customer_id");--> statement-breakpoint
CREATE INDEX "collection_list_items_collector" ON "collection_list_items" USING btree ("business_date","collector_staff_id","rank");--> statement-breakpoint
-- Stage 6 · B guards (hand-written): assignments are history (append-only); a list item's facts never change, it is done once.
CREATE TRIGGER collection_assignments_no_change BEFORE UPDATE OR DELETE ON collection_assignments FOR EACH ROW EXECUTE FUNCTION forbid_mutation();--> statement-breakpoint
CREATE TRIGGER collection_assignments_no_truncate BEFORE TRUNCATE ON collection_assignments FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();--> statement-breakpoint
CREATE TRIGGER collection_list_runs_no_change BEFORE UPDATE OR DELETE ON collection_list_runs FOR EACH ROW EXECUTE FUNCTION forbid_mutation();--> statement-breakpoint
CREATE FUNCTION collection_list_items_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'collection_list_items rows are never deleted'; END IF;
  IF (to_jsonb(NEW) - 'done_at' - 'done_by') <> (to_jsonb(OLD) - 'done_at' - 'done_by') THEN
    RAISE EXCEPTION 'collection_list_items: only done_at / done_by may change';
  END IF;
  IF OLD.done_at IS NOT NULL THEN RAISE EXCEPTION 'collection_list_items: already done'; END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER collection_list_items_guard BEFORE UPDATE OR DELETE ON collection_list_items FOR EACH ROW EXECUTE FUNCTION collection_list_items_guard();
