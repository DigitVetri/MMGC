CREATE TABLE "whatsapp_consents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"given" boolean NOT NULL,
	"source" text NOT NULL,
	"note" text,
	"recorded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whatsapp_consents_source" CHECK ("whatsapp_consents"."source" IN ('COUNTER', 'REPLY', 'STOP')),
	CONSTRAINT "whatsapp_consents_staff" CHECK ("whatsapp_consents"."source" <> 'COUNTER' OR "whatsapp_consents"."recorded_by" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "whatsapp_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"template_kind" text NOT NULL,
	"language" "customer_language" NOT NULL,
	"reminder_id" uuid,
	"body" text NOT NULL,
	"params" jsonb NOT NULL,
	"phone" text,
	"status" text DEFAULT 'QUEUED' NOT NULL,
	"reason" text,
	"meta_template" text,
	"provider_message_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"read_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	CONSTRAINT "whatsapp_messages_reminder_id_unique" UNIQUE("reminder_id"),
	CONSTRAINT "whatsapp_messages_provider_message_id_unique" UNIQUE("provider_message_id"),
	CONSTRAINT "whatsapp_messages_status" CHECK ("whatsapp_messages"."status" IN ('QUEUED', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'FALLBACK', 'SKIPPED')),
	CONSTRAINT "whatsapp_messages_sent" CHECK ("whatsapp_messages"."status" NOT IN ('SENT', 'DELIVERED', 'READ') OR "whatsapp_messages"."provider_message_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "whatsapp_meta_templates" (
	"template_kind" text NOT NULL,
	"language" "customer_language" NOT NULL,
	"meta_name" text NOT NULL,
	"meta_status" text DEFAULT 'PENDING' NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"synced_at" timestamp with time zone,
	CONSTRAINT "whatsapp_meta_templates_template_kind_language_pk" PRIMARY KEY("template_kind","language"),
	CONSTRAINT "whatsapp_meta_name" CHECK ("whatsapp_meta_templates"."meta_name" ~ '^[a-z0-9_]+$' AND length("whatsapp_meta_templates"."meta_name") <= 512)
);
--> statement-breakpoint
ALTER TABLE "reminders" ADD COLUMN "template_values" jsonb;--> statement-breakpoint
ALTER TABLE "whatsapp_consents" ADD CONSTRAINT "whatsapp_consents_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_consents" ADD CONSTRAINT "whatsapp_consents_recorded_by_staff_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_reminder_id_reminders_id_fk" FOREIGN KEY ("reminder_id") REFERENCES "public"."reminders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_meta_templates" ADD CONSTRAINT "whatsapp_meta_templates_updated_by_staff_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "whatsapp_consents_customer" ON "whatsapp_consents" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX "whatsapp_messages_status_idx" ON "whatsapp_messages" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "whatsapp_messages_customer" ON "whatsapp_messages" USING btree ("customer_id");--> statement-breakpoint
-- Stage 11 · C guards.
-- that left QUEUED only moves forward (SENT → DELIVERED → READ, or FAILED); FALLBACK / SKIPPED are final.
CREATE TRIGGER whatsapp_consents_no_update BEFORE UPDATE OR DELETE ON whatsapp_consents FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION whatsapp_messages_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE rank_old int; rank_new int;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'WhatsApp messages are never deleted'; END IF;
  IF NEW.body <> OLD.body OR NEW.customer_id <> OLD.customer_id OR NEW.params <> OLD.params THEN RAISE EXCEPTION 'A WhatsApp message''s text never changes'; END IF;
  IF OLD.status IN ('FALLBACK', 'SKIPPED', 'FAILED', 'READ') AND NEW.status <> OLD.status THEN RAISE EXCEPTION 'A finished WhatsApp message never changes'; END IF;
  rank_old := CASE OLD.status WHEN 'QUEUED' THEN 0 WHEN 'SENT' THEN 1 WHEN 'DELIVERED' THEN 2 WHEN 'READ' THEN 3 ELSE 9 END;
  rank_new := CASE NEW.status WHEN 'QUEUED' THEN 0 WHEN 'SENT' THEN 1 WHEN 'DELIVERED' THEN 2 WHEN 'READ' THEN 3 ELSE 9 END;
  IF rank_new < rank_old THEN RAISE EXCEPTION 'A WhatsApp message''s status only moves forward'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER whatsapp_messages_guard BEFORE UPDATE OR DELETE ON whatsapp_messages FOR EACH ROW EXECUTE FUNCTION whatsapp_messages_guard();
