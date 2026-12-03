CREATE TYPE "public"."optimiser_rec_kind" AS ENUM('CLOSING_RELEASE', 'RELEASE', 'MOVE');--> statement-breakpoint
CREATE TYPE "public"."optimiser_rec_status" AS ENUM('OPEN', 'DISMISSED', 'DONE', 'SUPERSEDED');--> statement-breakpoint
CREATE TABLE "optimiser_recommendations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_date" date NOT NULL,
	"kind" "optimiser_rec_kind" NOT NULL,
	"pledge_id" uuid NOT NULL,
	"to_institution_branch_id" uuid,
	"rate_bps" integer NOT NULL,
	"to_rate_bps" integer,
	"monthly_saving_paise" bigint NOT NULL,
	"cash_needed_paise" bigint NOT NULL,
	"status" "optimiser_rec_status" DEFAULT 'OPEN' NOT NULL,
	"dismissed_by" uuid,
	"dismissed_at" timestamp with time zone,
	"dismiss_reason" text,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "optimiser_recommendations_move" CHECK (("optimiser_recommendations"."kind" = 'MOVE') = ("optimiser_recommendations"."to_institution_branch_id" IS NOT NULL AND "optimiser_recommendations"."to_rate_bps" IS NOT NULL)),
	CONSTRAINT "optimiser_recommendations_money" CHECK ("optimiser_recommendations"."cash_needed_paise" >= 0),
	CONSTRAINT "optimiser_recommendations_dismissed" CHECK (("optimiser_recommendations"."status" = 'DISMISSED') = ("optimiser_recommendations"."dismissed_by" IS NOT NULL AND "optimiser_recommendations"."dismissed_at" IS NOT NULL AND length(trim(coalesce("optimiser_recommendations"."dismiss_reason", ''))) >= 3)
      AND ("optimiser_recommendations"."status" IN ('DONE', 'SUPERSEDED')) = ("optimiser_recommendations"."closed_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "optimiser_recommendations" ADD CONSTRAINT "optimiser_recommendations_pledge_id_pledges_id_fk" FOREIGN KEY ("pledge_id") REFERENCES "public"."pledges"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "optimiser_recommendations" ADD CONSTRAINT "optimiser_recommendations_to_institution_branch_id_institution_branches_id_fk" FOREIGN KEY ("to_institution_branch_id") REFERENCES "public"."institution_branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "optimiser_recommendations" ADD CONSTRAINT "optimiser_recommendations_dismissed_by_staff_id_fk" FOREIGN KEY ("dismissed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "optimiser_recommendations_open_uq" ON "optimiser_recommendations" USING btree ("pledge_id","kind") WHERE "optimiser_recommendations"."status" = 'OPEN';--> statement-breakpoint
CREATE INDEX "optimiser_recommendations_run_idx" ON "optimiser_recommendations" USING btree ("run_date");--> statement-breakpoint
-- Stage 7 · C: a recommendation's figures never change; only an OPEN one moves on (dismissed with a reason, done or
-- superseded), stamped in its own transaction. Never deleted.
CREATE FUNCTION optimiser_recommendations_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'optimiser_recommendations: never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text <> 'OPEN' THEN
      RAISE EXCEPTION 'optimiser_recommendations: a recommendation starts open' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.run_date, NEW.kind, NEW.pledge_id, NEW.to_institution_branch_id, NEW.rate_bps, NEW.to_rate_bps, NEW.monthly_saving_paise, NEW.cash_needed_paise, NEW.created_at)
     IS DISTINCT FROM (OLD.run_date, OLD.kind, OLD.pledge_id, OLD.to_institution_branch_id, OLD.rate_bps, OLD.to_rate_bps, OLD.monthly_saving_paise, OLD.cash_needed_paise, OLD.created_at)
     OR OLD.status::text <> 'OPEN' OR NEW.status::text = 'OPEN'
     OR coalesce(NEW.dismissed_at, NEW.closed_at) <> now() THEN
    RAISE EXCEPTION 'optimiser_recommendations: only an open recommendation moves on' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER optimiser_recommendations_guard BEFORE INSERT OR UPDATE OR DELETE ON optimiser_recommendations FOR EACH ROW EXECUTE FUNCTION optimiser_recommendations_guard();
--> statement-breakpoint
CREATE TRIGGER optimiser_recommendations_no_truncate BEFORE TRUNCATE ON optimiser_recommendations FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
