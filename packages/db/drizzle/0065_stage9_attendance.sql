CREATE TABLE "attendance_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" text DEFAULT 'PHONE' NOT NULL,
	"latitude" double precision,
	"longitude" double precision,
	"accuracy_m" integer,
	"distance_m" integer,
	"photo_key" text NOT NULL,
	"flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"outside_reason" text,
	"client_event_id" text NOT NULL,
	"decision" text,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_by" uuid NOT NULL,
	CONSTRAINT "attendance_events_kind" CHECK ("attendance_events"."kind" IN ('IN', 'OUT')),
	CONSTRAINT "attendance_events_source" CHECK ("attendance_events"."source" IN ('PHONE', 'OFFICE')),
	CONSTRAINT "attendance_events_decision" CHECK ("attendance_events"."decision" IS NULL OR ("attendance_events"."decision" IN ('APPROVED', 'REJECTED') AND "attendance_events"."decided_by" IS NOT NULL AND "attendance_events"."decided_by" <> "attendance_events"."created_by")),
	CONSTRAINT "attendance_events_outside" CHECK (NOT ('OUTSIDE_AREA' = ANY("attendance_events"."flags")) OR length(trim(coalesce("attendance_events"."outside_reason", ''))) >= 3)
);
--> statement-breakpoint
CREATE TABLE "attendance_month_locks" (
	"month" text PRIMARY KEY NOT NULL,
	"locked_by" uuid NOT NULL,
	"locked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "branches" ADD COLUMN "latitude" double precision;--> statement-breakpoint
ALTER TABLE "branches" ADD COLUMN "longitude" double precision;--> statement-breakpoint
ALTER TABLE "attendance_events" ADD CONSTRAINT "attendance_events_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_events" ADD CONSTRAINT "attendance_events_decided_by_staff_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_events" ADD CONSTRAINT "attendance_events_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_month_locks" ADD CONSTRAINT "attendance_month_locks_locked_by_staff_id_fk" FOREIGN KEY ("locked_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_events_client" ON "attendance_events" USING btree ("employee_id","client_event_id");--> statement-breakpoint
CREATE INDEX "attendance_events_employee_at_idx" ON "attendance_events" USING btree ("employee_id","at");--> statement-breakpoint
-- Punches: never deleted; only the head's decision on an outside-area punch is written, once; nothing enters a locked month.
CREATE FUNCTION attendance_events_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'attendance_events: never deleted' USING ERRCODE = 'P0001'; END IF;
  IF EXISTS (SELECT 1 FROM attendance_month_locks l WHERE l.month = to_char(NEW.at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM')) THEN
    RAISE EXCEPTION 'attendance_locked: % is locked; corrections go to the next month', to_char(NEW.at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.decision IS NOT NULL OR (NEW.employee_id, NEW.kind, NEW.at, NEW.received_at, NEW.source, NEW.latitude, NEW.longitude, NEW.accuracy_m, NEW.distance_m, NEW.photo_key, NEW.flags, NEW.outside_reason, NEW.client_event_id, NEW.created_by)
       IS DISTINCT FROM (OLD.employee_id, OLD.kind, OLD.at, OLD.received_at, OLD.source, OLD.latitude, OLD.longitude, OLD.accuracy_m, OLD.distance_m, OLD.photo_key, OLD.flags, OLD.outside_reason, OLD.client_event_id, OLD.created_by) THEN
      RAISE EXCEPTION 'attendance_events: a punch never changes; an outside punch is decided once' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER attendance_events_guard BEFORE INSERT OR UPDATE OR DELETE ON attendance_events FOR EACH ROW EXECUTE FUNCTION attendance_events_guard();
--> statement-breakpoint
CREATE FUNCTION attendance_month_locks_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'attendance_month_locks: a lock is never changed or removed' USING ERRCODE = 'P0001';
END
$$;
--> statement-breakpoint
CREATE TRIGGER attendance_month_locks_guard BEFORE UPDATE OR DELETE ON attendance_month_locks FOR EACH ROW EXECUTE FUNCTION attendance_month_locks_guard();
