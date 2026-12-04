ALTER TYPE "public"."ai_purpose" ADD VALUE 'PHOTO_MATCH';--> statement-breakpoint
CREATE TABLE "jewel_photo_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"loan_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"photo_keys" text[] NOT NULL,
	"verdict" text,
	"match_pct" integer,
	"note" text,
	"outcome" text NOT NULL,
	"status" text NOT NULL,
	"checked_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reason" text,
	"handover_id" uuid,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"review_reason" text,
	CONSTRAINT "jewel_photo_checks_outcome" CHECK ("jewel_photo_checks"."outcome" IN ('PASS', 'WARN', 'MISMATCH', 'NOT_CHECKED')),
	CONSTRAINT "jewel_photo_checks_status" CHECK ("jewel_photo_checks"."status" IN ('PASS', 'NEEDS_REASON', 'HELD', 'CLEARED', 'REFUSED')),
	CONSTRAINT "jewel_photo_checks_reviewer" CHECK ("jewel_photo_checks"."reviewed_by" IS NULL OR "jewel_photo_checks"."reviewed_by" <> "jewel_photo_checks"."checked_by"),
	CONSTRAINT "jewel_photo_checks_photos" CHECK (cardinality("jewel_photo_checks"."photo_keys") BETWEEN 1 AND 8)
);
--> statement-breakpoint
ALTER TABLE "jewel_photo_checks" ADD CONSTRAINT "jewel_photo_checks_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jewel_photo_checks" ADD CONSTRAINT "jewel_photo_checks_lot_id_gold_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."gold_lots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jewel_photo_checks" ADD CONSTRAINT "jewel_photo_checks_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jewel_photo_checks" ADD CONSTRAINT "jewel_photo_checks_checked_by_staff_id_fk" FOREIGN KEY ("checked_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jewel_photo_checks" ADD CONSTRAINT "jewel_photo_checks_reviewed_by_staff_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jewel_photo_checks_lot" ON "jewel_photo_checks" USING btree ("lot_id","created_at");--> statement-breakpoint
-- Never deleted; what was checked never changes; the reason and hand-over are written once; a held check is reviewed once.
CREATE FUNCTION jewel_photo_checks_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'jewel_photo_checks: never deleted' USING ERRCODE = 'P0001'; END IF;
  IF (NEW.loan_id, NEW.lot_id, NEW.branch_id, NEW.photo_keys, NEW.verdict, NEW.match_pct, NEW.note, NEW.outcome, NEW.checked_by, NEW.created_at)
     IS DISTINCT FROM (OLD.loan_id, OLD.lot_id, OLD.branch_id, OLD.photo_keys, OLD.verdict, OLD.match_pct, OLD.note, OLD.outcome, OLD.checked_by, OLD.created_at)
     OR (OLD.handover_id IS NOT NULL AND NEW IS DISTINCT FROM OLD)
     OR (OLD.reason IS NOT NULL AND NEW.reason IS DISTINCT FROM OLD.reason)
     OR (OLD.reviewed_by IS NOT NULL AND (NEW.reviewed_by, NEW.reviewed_at, NEW.review_reason, NEW.status) IS DISTINCT FROM (OLD.reviewed_by, OLD.reviewed_at, OLD.review_reason, OLD.status))
     OR (NEW.status IS DISTINCT FROM OLD.status AND NOT (OLD.status = 'HELD' AND NEW.status IN ('CLEARED', 'REFUSED') AND NEW.reviewed_by IS NOT NULL)) THEN
    RAISE EXCEPTION 'jewel_photo_checks: a check never changes; a reason and a review are written once' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER jewel_photo_checks_guard BEFORE UPDATE OR DELETE ON jewel_photo_checks FOR EACH ROW EXECUTE FUNCTION jewel_photo_checks_guard();
