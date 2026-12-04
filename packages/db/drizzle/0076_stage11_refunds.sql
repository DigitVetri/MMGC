CREATE TABLE "gateway_disputes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_dispute_id" text NOT NULL,
	"provider_payment_id" text NOT NULL,
	"gateway_payment_id" uuid,
	"amount_paise" bigint NOT NULL,
	"reason_code" text,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gateway_disputes_provider_dispute_id_unique" UNIQUE("provider_dispute_id"),
	CONSTRAINT "gateway_disputes_status" CHECK ("gateway_disputes"."status" IN ('OPEN', 'UNDER_REVIEW', 'WON', 'LOST', 'CLOSED'))
);
--> statement-breakpoint
CREATE TABLE "gateway_refunds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"gateway_payment_id" uuid NOT NULL,
	"amount_paise" bigint NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'PREPARED' NOT NULL,
	"prepared_by" uuid NOT NULL,
	"decided_by" uuid,
	"decision_note" text,
	"decided_at" timestamp with time zone,
	"provider_refund_id" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"done_at" timestamp with time zone,
	CONSTRAINT "gateway_refunds_provider_refund_id_unique" UNIQUE("provider_refund_id"),
	CONSTRAINT "gateway_refunds_status" CHECK ("gateway_refunds"."status" IN ('PREPARED', 'REJECTED', 'APPROVED', 'SENT', 'DONE', 'FAILED')),
	CONSTRAINT "gateway_refunds_amount" CHECK ("gateway_refunds"."amount_paise" > 0),
	CONSTRAINT "gateway_refunds_two_people" CHECK ("gateway_refunds"."decided_by" IS NULL OR "gateway_refunds"."decided_by" <> "gateway_refunds"."prepared_by")
);
--> statement-breakpoint
ALTER TABLE "gateway_payments" DROP CONSTRAINT "gateway_payments_status";--> statement-breakpoint
ALTER TABLE "gateway_disputes" ADD CONSTRAINT "gateway_disputes_gateway_payment_id_gateway_payments_id_fk" FOREIGN KEY ("gateway_payment_id") REFERENCES "public"."gateway_payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gateway_refunds" ADD CONSTRAINT "gateway_refunds_gateway_payment_id_gateway_payments_id_fk" FOREIGN KEY ("gateway_payment_id") REFERENCES "public"."gateway_payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gateway_refunds" ADD CONSTRAINT "gateway_refunds_prepared_by_staff_id_fk" FOREIGN KEY ("prepared_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gateway_refunds" ADD CONSTRAINT "gateway_refunds_decided_by_staff_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gateway_refunds_payment" ON "gateway_refunds" USING btree ("gateway_payment_id");--> statement-breakpoint
ALTER TABLE "gateway_payments" ADD CONSTRAINT "gateway_payments_status" CHECK ("gateway_payments"."status" IN ('AWAITING_CHECK', 'UNMATCHED', 'POSTED', 'REFUNDING', 'REFUNDED'));--> statement-breakpoint
-- Stage 11 · B: one open refund per gateway payment; a refunded payment, a finished refund, never change; refunds and disputes are never deleted.
CREATE UNIQUE INDEX gateway_refunds_one_open ON gateway_refunds (gateway_payment_id) WHERE status IN ('PREPARED', 'APPROVED', 'SENT', 'DONE');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION online_payments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION '% rows are never deleted', TG_TABLE_NAME; END IF;
  IF TG_TABLE_NAME = 'gateway_payments' THEN
    IF OLD.status IN ('POSTED', 'REFUNDED') THEN RAISE EXCEPTION 'A posted or refunded gateway payment never changes'; END IF;
    IF NEW.provider_payment_id <> OLD.provider_payment_id OR NEW.amount_paise <> OLD.amount_paise THEN RAISE EXCEPTION 'A gateway payment''s id and amount never change'; END IF;
  ELSIF TG_TABLE_NAME = 'gateway_events' THEN
    IF OLD.status <> 'RECEIVED' THEN RAISE EXCEPTION 'A processed or rejected event never changes'; END IF;
  ELSIF TG_TABLE_NAME = 'payment_links' THEN
    IF OLD.status <> 'ACTIVE' THEN RAISE EXCEPTION 'A closed payment link never changes'; END IF;
  ELSIF TG_TABLE_NAME = 'gateway_refunds' THEN
    IF OLD.status IN ('REJECTED', 'DONE', 'FAILED') THEN RAISE EXCEPTION 'A finished refund never changes'; END IF;
    IF NEW.amount_paise <> OLD.amount_paise OR NEW.prepared_by <> OLD.prepared_by OR NEW.gateway_payment_id <> OLD.gateway_payment_id THEN RAISE EXCEPTION 'A refund''s payment, amount and preparer never change'; END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER gateway_refunds_guard BEFORE UPDATE OR DELETE ON gateway_refunds FOR EACH ROW EXECUTE FUNCTION online_payments_guard();
--> statement-breakpoint
CREATE TRIGGER gateway_disputes_no_delete BEFORE DELETE ON gateway_disputes FOR EACH ROW EXECUTE FUNCTION online_payments_guard();
