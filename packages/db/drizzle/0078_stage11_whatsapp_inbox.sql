CREATE TABLE "whatsapp_inbound" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_message_id" text NOT NULL,
	"from_phone" text NOT NULL,
	"customer_id" uuid,
	"type" text NOT NULL,
	"text" text,
	"media_id" text,
	"media_mime" text,
	"media_key" text,
	"media_error" text,
	"team" text NOT NULL,
	"assignee_role" text NOT NULL,
	"complaint_words" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'NEW' NOT NULL,
	"document_id" uuid,
	"handled_by" uuid,
	"handled_at" timestamp with time zone,
	"received_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whatsapp_inbound_provider_message_id_unique" UNIQUE("provider_message_id"),
	CONSTRAINT "whatsapp_inbound_type" CHECK ("whatsapp_inbound"."type" IN ('TEXT', 'IMAGE', 'DOCUMENT', 'AUDIO', 'OTHER')),
	CONSTRAINT "whatsapp_inbound_status" CHECK ("whatsapp_inbound"."status" IN ('NEW', 'DONE', 'FILED')),
	CONSTRAINT "whatsapp_inbound_team" CHECK ("whatsapp_inbound"."team" IN ('PAYMENTS', 'DOCUMENTS', 'COMPLAINTS', 'GENERAL')),
	CONSTRAINT "whatsapp_inbound_filed" CHECK (("whatsapp_inbound"."status" = 'FILED') = ("whatsapp_inbound"."document_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "whatsapp_replies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"inbound_id" uuid NOT NULL,
	"text" text NOT NULL,
	"provider_message_id" text,
	"sent_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whatsapp_replies_provider_message_id_unique" UNIQUE("provider_message_id")
);
--> statement-breakpoint
ALTER TABLE "whatsapp_inbound" ADD CONSTRAINT "whatsapp_inbound_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_inbound" ADD CONSTRAINT "whatsapp_inbound_handled_by_staff_id_fk" FOREIGN KEY ("handled_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_replies" ADD CONSTRAINT "whatsapp_replies_inbound_id_whatsapp_inbound_id_fk" FOREIGN KEY ("inbound_id") REFERENCES "public"."whatsapp_inbound"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_replies" ADD CONSTRAINT "whatsapp_replies_sent_by_staff_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "whatsapp_inbound_status_idx" ON "whatsapp_inbound" USING btree ("status","team");--> statement-breakpoint
CREATE INDEX "whatsapp_inbound_phone" ON "whatsapp_inbound" USING btree ("from_phone","received_at");--> statement-breakpoint
-- Stage 11 · D: inbound messages are never deleted and their content never changes (only routing / handling / media columns move); replies are append-only.
CREATE OR REPLACE FUNCTION whatsapp_inbound_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'WhatsApp messages are never deleted'; END IF;
  IF NEW.provider_message_id <> OLD.provider_message_id OR NEW.from_phone <> OLD.from_phone OR NEW.text IS DISTINCT FROM OLD.text OR NEW.type <> OLD.type THEN
    RAISE EXCEPTION 'A received WhatsApp message never changes';
  END IF;
  IF OLD.status = 'FILED' AND NEW.status <> 'FILED' THEN RAISE EXCEPTION 'A filed message stays filed'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER whatsapp_inbound_guard BEFORE UPDATE OR DELETE ON whatsapp_inbound FOR EACH ROW EXECUTE FUNCTION whatsapp_inbound_guard();
--> statement-breakpoint
CREATE TRIGGER whatsapp_replies_no_update BEFORE UPDATE OR DELETE ON whatsapp_replies FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
