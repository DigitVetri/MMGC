CREATE TABLE "leave_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"type_code" text NOT NULL,
	"kind" text NOT NULL,
	"units" integer NOT NULL,
	"ref" text NOT NULL,
	"note" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_ledger_kind" CHECK ("leave_ledger"."kind" IN ('CREDIT', 'OPENING', 'USE', 'RETURN', 'ADJUST')),
	CONSTRAINT "leave_ledger_units" CHECK ("leave_ledger"."units" <> 0)
);
--> statement-breakpoint
CREATE TABLE "leave_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"type_code" text NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"half_day" boolean DEFAULT false NOT NULL,
	"units" integer NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"approver_staff_id" uuid,
	"approver_role" text,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_requests_status" CHECK ("leave_requests"."status" IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
	CONSTRAINT "leave_requests_dates" CHECK ("leave_requests"."to_date" >= "leave_requests"."from_date" AND (NOT "leave_requests"."half_day" OR "leave_requests"."to_date" = "leave_requests"."from_date")),
	CONSTRAINT "leave_requests_units" CHECK ("leave_requests"."units" > 0),
	CONSTRAINT "leave_requests_reason" CHECK (length(trim("leave_requests"."reason")) >= 3),
	CONSTRAINT "leave_requests_decider" CHECK ("leave_requests"."decided_by" IS NULL OR "leave_requests"."decided_by" <> "leave_requests"."created_by" OR "leave_requests"."status" = 'CANCELLED')
);
--> statement-breakpoint
ALTER TABLE "leave_ledger" ADD CONSTRAINT "leave_ledger_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_ledger" ADD CONSTRAINT "leave_ledger_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_approver_staff_id_staff_id_fk" FOREIGN KEY ("approver_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_decided_by_staff_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "leave_ledger_once" ON "leave_ledger" USING btree ("employee_id","type_code","kind","ref");--> statement-breakpoint
CREATE INDEX "leave_requests_employee_idx" ON "leave_requests" USING btree ("employee_id","from_date");--> statement-breakpoint
-- Requests: never deleted; one PENDING / APPROVED request per day per person; status moves PENDING → APPROVED / REJECTED /
-- CANCELLED or APPROVED → CANCELLED only; the request itself never changes.
CREATE FUNCTION leave_requests_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'leave_requests: never deleted' USING ERRCODE = 'P0001'; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.employee_id, NEW.type_code, NEW.from_date, NEW.to_date, NEW.half_day, NEW.units, NEW.reason, NEW.created_by)
       IS DISTINCT FROM (OLD.employee_id, OLD.type_code, OLD.from_date, OLD.to_date, OLD.half_day, OLD.units, OLD.reason, OLD.created_by)
       OR NOT ((OLD.status, NEW.status) IN (('PENDING', 'APPROVED'), ('PENDING', 'REJECTED'), ('PENDING', 'CANCELLED'), ('APPROVED', 'CANCELLED'))) THEN
      RAISE EXCEPTION 'leave_requests: the request never changes; its status moves forward once' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF NEW.status IN ('PENDING', 'APPROVED') AND EXISTS (
    SELECT 1 FROM leave_requests r WHERE r.employee_id = NEW.employee_id AND r.id <> NEW.id AND r.status IN ('PENDING', 'APPROVED')
      AND r.from_date <= NEW.to_date AND r.to_date >= NEW.from_date) THEN
    RAISE EXCEPTION 'leave_overlap: another leave request already covers these days' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER leave_requests_guard BEFORE INSERT OR UPDATE OR DELETE ON leave_requests FOR EACH ROW EXECUTE FUNCTION leave_requests_guard();
--> statement-breakpoint
CREATE TRIGGER leave_ledger_append_only BEFORE UPDATE OR DELETE ON leave_ledger FOR EACH ROW EXECUTE FUNCTION day_close_append_only();
