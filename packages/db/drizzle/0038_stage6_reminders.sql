CREATE TYPE "public"."message_template_kind" AS ENUM('OVERDUE', 'ON_DUE', 'PROMISE_DAY', 'BEFORE_DUE', 'MATURITY');--> statement-breakpoint
CREATE TYPE "public"."reminder_status" AS ENUM('QUEUED', 'SENT', 'SKIPPED', 'CARRIED');--> statement-breakpoint
CREATE TYPE "public"."reminder_stop_reason" AS ENUM('DECEASED', 'DISPUTE', 'COURT_CASE', 'RECOVERY', 'WHATSAPP_OPT_OUT');--> statement-breakpoint
CREATE TYPE "public"."message_template_status" AS ENUM('DRAFT', 'APPROVED', 'WITHDRAWN');--> statement-breakpoint
CREATE TABLE "holidays" (
	"date" date PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "message_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "message_template_kind" NOT NULL,
	"language" "customer_language" NOT NULL,
	"version" integer NOT NULL,
	"body" text NOT NULL,
	"status" "message_template_status" DEFAULT 'DRAFT' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"withdrawn_by" uuid,
	"withdrawn_at" timestamp with time zone,
	CONSTRAINT "message_templates_body" CHECK (length(trim("message_templates"."body")) > 0),
	CONSTRAINT "message_templates_approved" CHECK ("message_templates"."status" = 'DRAFT' OR ("message_templates"."approved_by" IS NOT NULL AND "message_templates"."approved_at" IS NOT NULL) OR "message_templates"."status" = 'WITHDRAWN')
);
--> statement-breakpoint
CREATE TABLE "reminder_stops" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"reason" "reminder_stop_reason" NOT NULL,
	"note" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lifted_by" uuid,
	"lifted_at" timestamp with time zone,
	CONSTRAINT "reminder_stops_lifted" CHECK (("reminder_stops"."lifted_by" IS NULL) = ("reminder_stops"."lifted_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"kinds" text[] NOT NULL,
	"loan_ids" jsonb NOT NULL,
	"amount_paise" bigint NOT NULL,
	"breakup" jsonb NOT NULL,
	"language" "customer_language" NOT NULL,
	"template_id" uuid,
	"message" text,
	"upi_link" text,
	"call_instead" boolean DEFAULT false NOT NULL,
	"collector_staff_id" uuid,
	"carried_from" date,
	"status" "reminder_status" DEFAULT 'QUEUED' NOT NULL,
	"done_by" uuid,
	"done_at" timestamp with time zone,
	"skip_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reminders_message" CHECK ("reminders"."call_instead" OR ("reminders"."template_id" IS NOT NULL AND "reminders"."message" IS NOT NULL)),
	CONSTRAINT "reminders_skip" CHECK (("reminders"."status" = 'SKIPPED') = ("reminders"."skip_reason" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "holidays" ADD CONSTRAINT "holidays_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_templates" ADD CONSTRAINT "message_templates_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_templates" ADD CONSTRAINT "message_templates_approved_by_staff_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_templates" ADD CONSTRAINT "message_templates_withdrawn_by_staff_id_fk" FOREIGN KEY ("withdrawn_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_stops" ADD CONSTRAINT "reminder_stops_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_stops" ADD CONSTRAINT "reminder_stops_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_stops" ADD CONSTRAINT "reminder_stops_lifted_by_staff_id_fk" FOREIGN KEY ("lifted_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_template_id_message_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."message_templates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_collector_staff_id_staff_id_fk" FOREIGN KEY ("collector_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_done_by_staff_id_fk" FOREIGN KEY ("done_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "message_templates_version" ON "message_templates" USING btree ("kind","language","version");--> statement-breakpoint
CREATE UNIQUE INDEX "message_templates_one_approved" ON "message_templates" USING btree ("kind","language") WHERE "message_templates"."status" = 'APPROVED';--> statement-breakpoint
CREATE UNIQUE INDEX "reminder_stops_one_open" ON "reminder_stops" USING btree ("customer_id","reason") WHERE "reminder_stops"."lifted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "reminders_customer_day" ON "reminders" USING btree ("customer_id","business_date");--> statement-breakpoint
CREATE INDEX "reminders_day" ON "reminders" USING btree ("business_date","status");--> statement-breakpoint
-- -- Stage 6 · D guards (hand-written). A template's text never changes; DRAFT → APPROVED only by an MD (the service checks
-- too); APPROVED / DRAFT → WITHDRAWN; never deleted. A reminder's content is copied once; it moves QUEUED → SENT, SKIPPED
-- or CARRIED once. A stop is lifted once; never deleted.
CREATE FUNCTION message_templates_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'message templates are never deleted (withdraw instead)'; END IF;
  IF (NEW.kind, NEW.language, NEW.version, NEW.body, NEW.created_by, NEW.created_at) IS DISTINCT FROM
     (OLD.kind, OLD.language, OLD.version, OLD.body, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'message templates: the text never changes (save a new version)';
  END IF;
  IF NEW.status = OLD.status THEN
    IF (NEW.approved_by, NEW.approved_at, NEW.withdrawn_by, NEW.withdrawn_at) IS DISTINCT FROM (OLD.approved_by, OLD.approved_at, OLD.withdrawn_by, OLD.withdrawn_at) THEN
      RAISE EXCEPTION 'message templates: nothing else changes';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'DRAFT' AND NEW.status = 'APPROVED' THEN
    IF NEW.approved_by IS NULL OR NOT EXISTS (SELECT 1 FROM staff_roles r WHERE r.staff_id = NEW.approved_by AND r.role = 'MD') THEN
      RAISE EXCEPTION 'message templates: only an MD approves a template';
    END IF;
  ELSIF NEW.status = 'WITHDRAWN' AND OLD.status IN ('DRAFT', 'APPROVED') THEN
    IF NEW.withdrawn_by IS NULL OR NEW.withdrawn_at IS NULL OR (NEW.approved_by, NEW.approved_at) IS DISTINCT FROM (OLD.approved_by, OLD.approved_at) THEN
      RAISE EXCEPTION 'message templates: a withdrawal records who and when';
    END IF;
  ELSE
    RAISE EXCEPTION 'message templates: % → % is not allowed', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER message_templates_guard BEFORE UPDATE OR DELETE ON message_templates FOR EACH ROW EXECUTE FUNCTION message_templates_guard();--> statement-breakpoint
CREATE FUNCTION reminders_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'reminders are never deleted'; END IF;
  IF (to_jsonb(NEW) - 'status' - 'done_by' - 'done_at' - 'skip_reason') <> (to_jsonb(OLD) - 'status' - 'done_by' - 'done_at' - 'skip_reason') THEN
    RAISE EXCEPTION 'reminders: the content is copied once and never changes';
  END IF;
  IF OLD.status <> 'QUEUED' OR NEW.status = 'QUEUED' THEN RAISE EXCEPTION 'reminders: already %', OLD.status; END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER reminders_guard BEFORE UPDATE OR DELETE ON reminders FOR EACH ROW EXECUTE FUNCTION reminders_guard();--> statement-breakpoint
CREATE FUNCTION reminder_stops_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'stops are never deleted (lift instead)'; END IF;
  IF (to_jsonb(NEW) - 'lifted_by' - 'lifted_at') <> (to_jsonb(OLD) - 'lifted_by' - 'lifted_at') OR OLD.lifted_at IS NOT NULL THEN
    RAISE EXCEPTION 'reminder stops: only lifted, once';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER reminder_stops_guard BEFORE UPDATE OR DELETE ON reminder_stops FOR EACH ROW EXECUTE FUNCTION reminder_stops_guard();--> statement-breakpoint
-- DigitalVetri's drafts (DRAFT: nothing is sent until an MD approves; the Tamil wording wants a native check).
INSERT INTO message_templates (kind, language, version, body) VALUES
 ('BEFORE_DUE', 'en', 1, 'Dear {name}, a reminder from MMGC: {amount} is due on {dueDate} for loan {loans} ({breakup}). Pay by UPI: {upiLink}' || chr(10) || '— {collector}, MMGC'),
 ('BEFORE_DUE', 'ta', 1, 'அன்புள்ள {name}, MMGC நினைவூட்டல்: கடன் {loans}-க்கு {dueDate} அன்று {amount} செலுத்த வேண்டும் ({breakup}). UPI மூலம் செலுத்த: {upiLink}' || chr(10) || '— {collector}, MMGC'),
 ('ON_DUE', 'en', 1, 'Dear {name}, {amount} is due today ({dueDate}) for loan {loans} ({breakup}). Pay by UPI: {upiLink}' || chr(10) || '— {collector}, MMGC'),
 ('ON_DUE', 'ta', 1, 'அன்புள்ள {name}, கடன் {loans}-க்கு இன்று ({dueDate}) {amount} செலுத்த வேண்டிய நாள் ({breakup}). UPI மூலம் செலுத்த: {upiLink}' || chr(10) || '— {collector}, MMGC'),
 ('OVERDUE', 'en', 1, 'Dear {name}, {amount} is overdue on loan {loans} ({breakup}). Please pay at the earliest. UPI: {upiLink}' || chr(10) || '— {collector}, MMGC'),
 ('OVERDUE', 'ta', 1, 'அன்புள்ள {name}, கடன் {loans}-இல் {amount} நிலுவையில் உள்ளது ({breakup}). விரைவில் செலுத்தவும். UPI: {upiLink}' || chr(10) || '— {collector}, MMGC'),
 ('PROMISE_DAY', 'en', 1, 'Dear {name}, as promised, please pay {amount} today for loan {loans}. UPI: {upiLink}' || chr(10) || '— {collector}, MMGC'),
 ('PROMISE_DAY', 'ta', 1, 'அன்புள்ள {name}, நீங்கள் உறுதியளித்தபடி கடன் {loans}-க்கு இன்று {amount} செலுத்தவும். UPI: {upiLink}' || chr(10) || '— {collector}, MMGC'),
 ('MATURITY', 'en', 1, 'Dear {name}, your loan {loans} matures on {dueDate}. Amount due now: {amount}. Please visit the branch to renew or close it.' || chr(10) || '— {collector}, MMGC'),
 ('MATURITY', 'ta', 1, 'அன்புள்ள {name}, உங்கள் கடன் {loans} {dueDate} அன்று முதிர்வடைகிறது. இப்போது செலுத்த வேண்டியது: {amount}. புதுப்பிக்க அல்லது முடிக்க கிளைக்கு வரவும்.' || chr(10) || '— {collector}, MMGC');
