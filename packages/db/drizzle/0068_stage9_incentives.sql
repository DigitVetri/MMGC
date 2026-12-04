CREATE TABLE "incentive_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"list_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"credits" jsonb NOT NULL,
	"note" text,
	"computed_paise" bigint NOT NULL,
	"amount_paise" bigint NOT NULL,
	"change_reason" text,
	"changed_by" uuid,
	CONSTRAINT "incentive_lines_amount" CHECK ("incentive_lines"."amount_paise" >= 0),
	CONSTRAINT "incentive_lines_changed" CHECK ("incentive_lines"."amount_paise" = "incentive_lines"."computed_paise" OR ("incentive_lines"."change_reason" IS NOT NULL AND "incentive_lines"."changed_by" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "incentive_lists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"month" text NOT NULL,
	"status" text DEFAULT 'PREPARED' NOT NULL,
	"prepared_by" uuid NOT NULL,
	"reviewed_by" uuid,
	"approved_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "incentive_lists_month_unique" UNIQUE("month"),
	CONSTRAINT "incentive_lists_status" CHECK ("incentive_lists"."status" IN ('PREPARED', 'REVIEWED', 'APPROVED')),
	CONSTRAINT "incentive_lists_people" CHECK (("incentive_lists"."reviewed_by" IS NULL OR "incentive_lists"."reviewed_by" <> "incentive_lists"."prepared_by") AND ("incentive_lists"."approved_by" IS NULL OR ("incentive_lists"."approved_by" <> "incentive_lists"."prepared_by" AND "incentive_lists"."approved_by" <> "incentive_lists"."reviewed_by"))),
	CONSTRAINT "incentive_lists_month" CHECK ("incentive_lists"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
--> statement-breakpoint
ALTER TABLE "incentive_lines" ADD CONSTRAINT "incentive_lines_list_id_incentive_lists_id_fk" FOREIGN KEY ("list_id") REFERENCES "public"."incentive_lists"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_lines" ADD CONSTRAINT "incentive_lines_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_lines" ADD CONSTRAINT "incentive_lines_changed_by_staff_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_lists" ADD CONSTRAINT "incentive_lists_prepared_by_staff_id_fk" FOREIGN KEY ("prepared_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_lists" ADD CONSTRAINT "incentive_lists_reviewed_by_staff_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incentive_lists" ADD CONSTRAINT "incentive_lists_approved_by_staff_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "incentive_lines_one" ON "incentive_lines" USING btree ("list_id","employee_id");--> statement-breakpoint
-- Lists: never deleted; the month and preparer never change; PREPARED → REVIEWED → APPROVED.
CREATE FUNCTION incentive_lists_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'incentive_lists: never deleted' USING ERRCODE = 'P0001'; END IF;
  IF NEW.month <> OLD.month OR NEW.prepared_by <> OLD.prepared_by
     OR NOT ((OLD.status, NEW.status) IN (('PREPARED', 'PREPARED'), ('PREPARED', 'REVIEWED'), ('REVIEWED', 'REVIEWED'), ('REVIEWED', 'APPROVED'))) THEN
    RAISE EXCEPTION 'incentive_lists: a list only moves forward (prepared, reviewed, approved)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER incentive_lists_guard BEFORE UPDATE OR DELETE ON incentive_lists FOR EACH ROW EXECUTE FUNCTION incentive_lists_guard();
--> statement-breakpoint
-- Lines change only before the MD approves (HR re-prepares while PREPARED; the OH or MD changes an amount with a reason).
CREATE FUNCTION incentive_lines_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE s text;
BEGIN
  SELECT status INTO s FROM incentive_lists WHERE id = COALESCE(NEW.list_id, OLD.list_id);
  IF s = 'APPROVED' OR (TG_OP <> 'UPDATE' AND s <> 'PREPARED') THEN
    RAISE EXCEPTION 'incentive_lines: an approved list never changes' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.computed_paise <> OLD.computed_paise OR NEW.credits IS DISTINCT FROM OLD.credits OR NEW.employee_id <> OLD.employee_id) THEN
    RAISE EXCEPTION 'incentive_lines: only the amount changes (with a reason)' USING ERRCODE = 'P0001';
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;
--> statement-breakpoint
CREATE TRIGGER incentive_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON incentive_lines FOR EACH ROW EXECUTE FUNCTION incentive_lines_guard();
