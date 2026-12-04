CREATE TABLE "gateway_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"provider_event_id" text NOT NULL,
	"event" text NOT NULL,
	"status" text NOT NULL,
	"provider_payment_id" text,
	"amount_paise" bigint,
	"facts" text,
	"error" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "gateway_events_status" CHECK ("gateway_events"."status" IN ('RECEIVED', 'PROCESSED', 'IGNORED', 'FAILED', 'REJECTED'))
);
--> statement-breakpoint
CREATE TABLE "gateway_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"provider_payment_id" text NOT NULL,
	"amount_paise" bigint NOT NULL,
	"method" text,
	"captured_at" timestamp with time zone NOT NULL,
	"link_id" uuid,
	"loan_id" uuid,
	"status" text NOT NULL,
	"why" text,
	"placed_by" uuid,
	"place_reason" text,
	"payment_id" uuid,
	"posted_by" uuid,
	"posted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gateway_payments_provider_payment_id_unique" UNIQUE("provider_payment_id"),
	CONSTRAINT "gateway_payments_payment_id_unique" UNIQUE("payment_id"),
	CONSTRAINT "gateway_payments_status" CHECK ("gateway_payments"."status" IN ('AWAITING_CHECK', 'UNMATCHED', 'POSTED')),
	CONSTRAINT "gateway_payments_amount" CHECK ("gateway_payments"."amount_paise" > 0),
	CONSTRAINT "gateway_payments_posted" CHECK (("gateway_payments"."status" = 'POSTED') = ("gateway_payments"."payment_id" IS NOT NULL AND "gateway_payments"."posted_by" IS NOT NULL)),
	CONSTRAINT "gateway_payments_two_people" CHECK ("gateway_payments"."placed_by" IS NULL OR "gateway_payments"."posted_by" IS NULL OR "gateway_payments"."placed_by" <> "gateway_payments"."posted_by")
);
--> statement-breakpoint
CREATE TABLE "payment_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"loan_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"amount_paise" bigint NOT NULL,
	"provider" text NOT NULL,
	"provider_link_id" text NOT NULL,
	"short_url" text NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelled_by" uuid,
	"cancel_reason" text,
	"closed_at" timestamp with time zone,
	CONSTRAINT "payment_links_provider_link_id_unique" UNIQUE("provider_link_id"),
	CONSTRAINT "payment_links_status" CHECK ("payment_links"."status" IN ('ACTIVE', 'PAID', 'CANCELLED', 'EXPIRED')),
	CONSTRAINT "payment_links_amount" CHECK ("payment_links"."amount_paise" > 0),
	CONSTRAINT "payment_links_cancel" CHECK (("payment_links"."status" = 'CANCELLED') = ("payment_links"."cancelled_by" IS NOT NULL AND "payment_links"."cancel_reason" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "gateway_payments" ADD CONSTRAINT "gateway_payments_link_id_payment_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."payment_links"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gateway_payments" ADD CONSTRAINT "gateway_payments_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gateway_payments" ADD CONSTRAINT "gateway_payments_placed_by_staff_id_fk" FOREIGN KEY ("placed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gateway_payments" ADD CONSTRAINT "gateway_payments_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gateway_payments" ADD CONSTRAINT "gateway_payments_posted_by_staff_id_fk" FOREIGN KEY ("posted_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_cancelled_by_staff_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gateway_events_status_idx" ON "gateway_events" USING btree ("status");--> statement-breakpoint
CREATE INDEX "gateway_payments_status" ON "gateway_payments" USING btree ("status");--> statement-breakpoint
CREATE INDEX "payment_links_loan" ON "payment_links" USING btree ("loan_id");--> statement-breakpoint
-- Stage 11 · A guards. A signed event is stored once per provider event id (replay = no-op); a rejected forgery never blocks the real one.
CREATE UNIQUE INDEX gateway_events_once ON gateway_events (provider, provider_event_id) WHERE status <> 'REJECTED';
--> statement-breakpoint
-- Online payment rows are never deleted; a posted gateway payment never changes again; an event that is REJECTED or done stays so.
CREATE OR REPLACE FUNCTION online_payments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION '% rows are never deleted', TG_TABLE_NAME; END IF;
  IF TG_TABLE_NAME = 'gateway_payments' THEN
    IF OLD.status = 'POSTED' THEN RAISE EXCEPTION 'A posted gateway payment never changes'; END IF;
    IF NEW.provider_payment_id <> OLD.provider_payment_id OR NEW.amount_paise <> OLD.amount_paise THEN RAISE EXCEPTION 'A gateway payment''s id and amount never change'; END IF;
  ELSIF TG_TABLE_NAME = 'gateway_events' THEN
    IF OLD.status <> 'RECEIVED' THEN RAISE EXCEPTION 'A processed or rejected event never changes'; END IF;
  ELSIF TG_TABLE_NAME = 'payment_links' THEN
    IF OLD.status <> 'ACTIVE' THEN RAISE EXCEPTION 'A closed payment link never changes'; END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER gateway_events_guard BEFORE UPDATE OR DELETE ON gateway_events FOR EACH ROW EXECUTE FUNCTION online_payments_guard();
--> statement-breakpoint
CREATE TRIGGER gateway_payments_guard BEFORE UPDATE OR DELETE ON gateway_payments FOR EACH ROW EXECUTE FUNCTION online_payments_guard();
--> statement-breakpoint
CREATE TRIGGER payment_links_guard BEFORE UPDATE OR DELETE ON payment_links FOR EACH ROW EXECUTE FUNCTION online_payments_guard();
