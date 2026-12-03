CREATE TYPE "public"."follow_up_channel" AS ENUM('CALL', 'WHATSAPP', 'VISIT', 'COUNTER');--> statement-breakpoint
CREATE TYPE "public"."promise_status" AS ENUM('OPEN', 'KEPT', 'BROKEN');--> statement-breakpoint
CREATE TABLE "follow_ups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"loan_ids" jsonb NOT NULL,
	"channel" "follow_up_channel" NOT NULL,
	"outcome" text NOT NULL,
	"note" text,
	"next_follow_up_at" timestamp with time zone,
	"geo_lat" double precision,
	"geo_lng" double precision,
	"geo_accuracy_m" integer,
	"device_at" timestamp with time zone,
	"staff_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"complaint_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "follow_ups_outcome" CHECK ("follow_ups"."outcome" ~ '^[A-Z][A-Z0-9_]{1,29}$'),
	CONSTRAINT "follow_ups_geo" CHECK (("follow_ups"."geo_lat" IS NULL) = ("follow_ups"."geo_lng" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "promises" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"loan_ids" jsonb NOT NULL,
	"amount_paise" bigint NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"follow_up_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" "promise_status" DEFAULT 'OPEN' NOT NULL,
	"settled_at" timestamp with time zone,
	"paid_paise" bigint,
	CONSTRAINT "promises_follow_up_id_unique" UNIQUE("follow_up_id"),
	CONSTRAINT "promises_amount" CHECK ("promises"."amount_paise" > 0),
	CONSTRAINT "promises_settled" CHECK (("promises"."status" = 'OPEN') = ("promises"."settled_at" IS NULL) AND ("promises"."settled_at" IS NULL) = ("promises"."paid_paise" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "collection_list_items" ADD COLUMN "visit_due" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_complaint_id_complaints_id_fk" FOREIGN KEY ("complaint_id") REFERENCES "public"."complaints"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promises" ADD CONSTRAINT "promises_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promises" ADD CONSTRAINT "promises_follow_up_id_follow_ups_id_fk" FOREIGN KEY ("follow_up_id") REFERENCES "public"."follow_ups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promises" ADD CONSTRAINT "promises_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "follow_ups_customer" ON "follow_ups" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX "promises_open" ON "promises" USING btree ("due_at") WHERE "promises"."status" = 'OPEN';--> statement-breakpoint
CREATE INDEX "promises_customer" ON "promises" USING btree ("customer_id","created_at");--> statement-breakpoint
-- Stage 6 · C guards (hand-written): the call log is append-only (DV 6.109); a promise's facts never change and it is
-- settled once (DV 6.127).
CREATE TRIGGER follow_ups_no_change BEFORE UPDATE OR DELETE ON follow_ups FOR EACH ROW EXECUTE FUNCTION forbid_mutation();--> statement-breakpoint
CREATE TRIGGER follow_ups_no_truncate BEFORE TRUNCATE ON follow_ups FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();--> statement-breakpoint
CREATE FUNCTION promises_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'promises are never deleted'; END IF;
  IF (to_jsonb(NEW) - 'status' - 'settled_at' - 'paid_paise') <> (to_jsonb(OLD) - 'status' - 'settled_at' - 'paid_paise') THEN
    RAISE EXCEPTION 'promises: a promise is never edited (record a new one)';
  END IF;
  IF OLD.status <> 'OPEN' THEN RAISE EXCEPTION 'promises: already settled'; END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER promises_guard BEFORE UPDATE OR DELETE ON promises FOR EACH ROW EXECUTE FUNCTION promises_guard();
