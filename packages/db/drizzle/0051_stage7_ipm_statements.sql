CREATE TYPE "public"."ipm_statement_status" AS ENUM('TO_SEND', 'SENT', 'CONFIRMED', 'DISPUTED');--> statement-breakpoint
CREATE TABLE "ipm_member_statements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"member_id" uuid NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"lines" jsonb NOT NULL,
	"total_paise" bigint NOT NULL,
	"status" "ipm_statement_status" DEFAULT 'TO_SEND' NOT NULL,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_by" uuid,
	"sent_at" timestamp with time zone,
	"answered_by" uuid,
	"answered_at" timestamp with time zone,
	"signed_file_key" text,
	"note" text,
	CONSTRAINT "ipm_member_statements_period" CHECK ("ipm_member_statements"."period_to" >= "ipm_member_statements"."period_from"),
	CONSTRAINT "ipm_member_statements_total" CHECK ("ipm_member_statements"."total_paise" >= 0),
	CONSTRAINT "ipm_member_statements_flow" CHECK (("ipm_member_statements"."status" = 'TO_SEND') = ("ipm_member_statements"."sent_by" IS NULL)
      AND ("ipm_member_statements"."sent_by" IS NULL) = ("ipm_member_statements"."sent_at" IS NULL)
      AND ("ipm_member_statements"."status" IN ('CONFIRMED', 'DISPUTED')) = ("ipm_member_statements"."answered_by" IS NOT NULL AND "ipm_member_statements"."answered_at" IS NOT NULL)
      AND ("ipm_member_statements"."status" <> 'CONFIRMED' OR "ipm_member_statements"."signed_file_key" IS NOT NULL)
      AND ("ipm_member_statements"."status" <> 'DISPUTED' OR length(trim(coalesce("ipm_member_statements"."note", ''))) >= 3))
);
--> statement-breakpoint
ALTER TABLE "ipm_member_statements" ADD CONSTRAINT "ipm_member_statements_member_id_ipm_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."ipm_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ipm_member_statements" ADD CONSTRAINT "ipm_member_statements_sent_by_staff_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ipm_member_statements" ADD CONSTRAINT "ipm_member_statements_answered_by_staff_id_fk" FOREIGN KEY ("answered_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ipm_member_statements_period_uq" ON "ipm_member_statements" USING btree ("member_id","period_from");--> statement-breakpoint
-- DV 7.037 / 7.039: a member statement is a snapshot. The lines, total and period never change; the status only moves
-- forward (TO_SEND → SENT → CONFIRMED | DISPUTED), each step stamped in its own transaction. Never deleted.
CREATE FUNCTION ipm_member_statements_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ipm_member_statements: never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text <> 'TO_SEND' THEN
      RAISE EXCEPTION 'ipm_member_statements: a statement starts to be sent' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.member_id, NEW.period_from, NEW.period_to, NEW.lines, NEW.total_paise, NEW.generated_at)
     IS DISTINCT FROM (OLD.member_id, OLD.period_from, OLD.period_to, OLD.lines, OLD.total_paise, OLD.generated_at)
     OR NOT ((OLD.status::text, NEW.status::text) IN (('TO_SEND', 'SENT'), ('SENT', 'CONFIRMED'), ('SENT', 'DISPUTED')))
     OR (NEW.sent_by, NEW.sent_at) IS DISTINCT FROM (OLD.sent_by, OLD.sent_at) AND (OLD.sent_by IS NOT NULL OR NEW.sent_at <> now())
     OR (NEW.answered_by IS DISTINCT FROM OLD.answered_by AND NEW.answered_at <> now()) THEN
    RAISE EXCEPTION 'ipm_member_statements: a statement only moves forward' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ipm_member_statements_guard BEFORE INSERT OR UPDATE OR DELETE ON ipm_member_statements FOR EACH ROW EXECUTE FUNCTION ipm_member_statements_guard();
--> statement-breakpoint
CREATE TRIGGER ipm_member_statements_no_truncate BEFORE TRUNCATE ON ipm_member_statements FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
