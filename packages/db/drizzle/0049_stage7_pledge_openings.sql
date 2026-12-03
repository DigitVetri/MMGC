CREATE TYPE "public"."pledge_opening_status" AS ENUM('REGISTERED', 'CONFIRMED', 'SIGNED_OFF', 'REJECTED');--> statement-breakpoint
ALTER TYPE "public"."custody_weight_source" ADD VALUE 'STATEMENT';--> statement-breakpoint
ALTER TYPE "public"."pledge_event_kind" ADD VALUE 'OPENING';--> statement-breakpoint
CREATE TABLE "pledge_openings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"status" "pledge_opening_status" DEFAULT 'REGISTERED' NOT NULL,
	"branch_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"institution_branch_id" uuid NOT NULL,
	"institution_pledge_no" text NOT NULL,
	"receipt_date" date NOT NULL,
	"amount_paise" bigint NOT NULL,
	"rate_bps_per_year" integer NOT NULL,
	"interest_method" "pledge_interest_method" NOT NULL,
	"minimum_days" integer NOT NULL,
	"due_date" date NOT NULL,
	"go_live_date" date NOT NULL,
	"accrued_paise" bigint NOT NULL,
	"statement_file_key" text NOT NULL,
	"lines" jsonb NOT NULL,
	"register_note" text,
	"registered_by" uuid NOT NULL,
	"registered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone,
	"differences" text,
	"differences_signed_by" uuid,
	"differences_signed_at" timestamp with time zone,
	"signed_off_by" uuid,
	"signed_off_at" timestamp with time zone,
	"rejected_by" uuid,
	"reject_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "pledge_openings_amounts" CHECK ("pledge_openings"."amount_paise" > 0 AND "pledge_openings"."accrued_paise" >= 0 AND "pledge_openings"."rate_bps_per_year" BETWEEN 1 AND 10000 AND "pledge_openings"."minimum_days" >= 0
      AND "pledge_openings"."due_date" > "pledge_openings"."receipt_date" AND "pledge_openings"."go_live_date" >= "pledge_openings"."receipt_date"),
	CONSTRAINT "pledge_openings_people" CHECK (("pledge_openings"."confirmed_by" IS NULL OR "pledge_openings"."confirmed_by" <> "pledge_openings"."registered_by")
      AND ("pledge_openings"."signed_off_by" IS NULL OR "pledge_openings"."signed_off_by" NOT IN ("pledge_openings"."registered_by", "pledge_openings"."confirmed_by"))),
	CONSTRAINT "pledge_openings_flow" CHECK (("pledge_openings"."status" = 'REGISTERED') = ("pledge_openings"."confirmed_by" IS NULL AND "pledge_openings"."rejected_by" IS NULL)
      AND ("pledge_openings"."status" = 'SIGNED_OFF') = ("pledge_openings"."signed_off_by" IS NOT NULL)
      AND ("pledge_openings"."status" <> 'SIGNED_OFF' OR length(trim(coalesce("pledge_openings"."differences", ''))) = 0 OR "pledge_openings"."differences_signed_by" IS NOT NULL)
      AND ("pledge_openings"."status" = 'REJECTED') = ("pledge_openings"."rejected_by" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "pledge_lots" DROP CONSTRAINT "pledge_lots_order";--> statement-breakpoint
ALTER TABLE "pledges" ALTER COLUMN "rate_card_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "pledge_lots" ADD COLUMN "opening" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pledges" ADD COLUMN "opening" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pledge_openings" ADD CONSTRAINT "pledge_openings_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_openings" ADD CONSTRAINT "pledge_openings_member_id_ipm_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."ipm_members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_openings" ADD CONSTRAINT "pledge_openings_institution_branch_id_institution_branches_id_fk" FOREIGN KEY ("institution_branch_id") REFERENCES "public"."institution_branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_openings" ADD CONSTRAINT "pledge_openings_registered_by_staff_id_fk" FOREIGN KEY ("registered_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_openings" ADD CONSTRAINT "pledge_openings_confirmed_by_staff_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_openings" ADD CONSTRAINT "pledge_openings_differences_signed_by_staff_id_fk" FOREIGN KEY ("differences_signed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_openings" ADD CONSTRAINT "pledge_openings_signed_off_by_staff_id_fk" FOREIGN KEY ("signed_off_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_openings" ADD CONSTRAINT "pledge_openings_rejected_by_staff_id_fk" FOREIGN KEY ("rejected_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pledge_openings_status_idx" ON "pledge_openings" USING btree ("status");--> statement-breakpoint
ALTER TABLE "custody_events" ADD CONSTRAINT "custody_events_statement" CHECK ("custody_events"."weight_source"::text <> 'STATEMENT' OR ("custody_events"."kind" = 'OPENING' AND "custody_events"."to_kind"::text = 'INSTITUTION'));--> statement-breakpoint
ALTER TABLE "pledge_lots" ADD CONSTRAINT "pledge_lots_order" CHECK (("pledge_lots"."delivered_at" IS NULL) = ("pledge_lots"."delivery_handover_id" IS NULL AND NOT "pledge_lots"."opening") AND ("pledge_lots"."returned_at" IS NULL) = ("pledge_lots"."return_handover_id" IS NULL)
      AND ("pledge_lots"."returned_at" IS NULL OR "pledge_lots"."delivered_at" IS NOT NULL) AND ("pledge_lots"."returned_at" IS NULL OR NOT "pledge_lots"."open"));--> statement-breakpoint
ALTER TABLE "pledges" ADD CONSTRAINT "pledges_rate_card" CHECK ("pledges"."opening" OR "pledges"."rate_card_id" IS NOT NULL);--> statement-breakpoint
-- ============================================================================ Stage 7 · B2b — opening pledges (hand-written)
-- pledges_guard (0048) + an opening pledge is inserted ACTIVE only by its sign-off; `opening` never changes.
CREATE OR REPLACE FUNCTION pledges_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'pledges: a pledge is never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- Stage 7 · B2b: an opening pledge (running at go-live) starts ACTIVE, with the id of the opening an MD signs off in
    -- this transaction; every other pledge starts as a DRAFT.
    IF NEW.opening THEN
      IF NEW.status::text <> 'ACTIVE' OR NEW.request_id IS NOT NULL OR NOT EXISTS (
          SELECT 1 FROM pledge_openings o WHERE o.id = NEW.id AND o.status::text = 'SIGNED_OFF' AND o.signed_off_at = now()) THEN
        RAISE EXCEPTION 'pledges: an opening pledge is made only by its sign-off' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.status::text <> 'DRAFT' OR NEW.receipt_recorded_by IS NOT NULL OR NEW.money_in_transaction_id IS NOT NULL THEN
      RAISE EXCEPTION 'pledges: a pledge starts as a DRAFT' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.opening IS DISTINCT FROM OLD.opening THEN
    RAISE EXCEPTION 'pledges: whether a pledge was running at go-live never changes' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.ref, NEW.branch_id, NEW.member_id, NEW.institution_branch_id, NEW.rate_card_id, NEW.amount_paise, NEW.rate_bps_per_year, NEW.rate_source,
      NEW.rate_reason, NEW.interest_method, NEW.minimum_days, NEW.tenure_days, NEW.proposed_by, NEW.proposed_at)
     IS DISTINCT FROM (OLD.ref, OLD.branch_id, OLD.member_id, OLD.institution_branch_id, OLD.rate_card_id, OLD.amount_paise, OLD.rate_bps_per_year,
      OLD.rate_source, OLD.rate_reason, OLD.interest_method, OLD.minimum_days, OLD.tenure_days, OLD.proposed_by, OLD.proposed_at) THEN
    RAISE EXCEPTION 'pledges: what was proposed never changes (propose a new pledge)' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.request_id IS NOT NULL AND NEW.request_id IS DISTINCT FROM OLD.request_id
     OR OLD.release_request_id IS NOT NULL AND NEW.release_request_id IS DISTINCT FROM OLD.release_request_id
     OR OLD.money_in_transaction_id IS NOT NULL AND (NEW.money_in_transaction_id, NEW.money_in_date, NEW.money_in_account_id) IS DISTINCT FROM (OLD.money_in_transaction_id, OLD.money_in_date, OLD.money_in_account_id)
     OR OLD.release_transaction_id IS NOT NULL AND NEW.release_transaction_id IS DISTINCT FROM OLD.release_transaction_id THEN
    RAISE EXCEPTION 'pledges: a recorded request or posting never changes' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.receipt_confirmed_by IS NOT NULL AND (NEW.receipt_file_key, NEW.receipt_date, NEW.received_paise, NEW.receipt_rate_bps_per_year,
      NEW.charges_paise, NEW.institution_gross_mg, NEW.institution_net_mg, NEW.receipt_recorded_by, NEW.receipt_confirmed_by)
     IS DISTINCT FROM (OLD.receipt_file_key, OLD.receipt_date, OLD.received_paise, OLD.receipt_rate_bps_per_year,
      OLD.charges_paise, OLD.institution_gross_mg, OLD.institution_net_mg, OLD.receipt_recorded_by, OLD.receipt_confirmed_by) THEN
    RAISE EXCEPTION 'pledges: a confirmed receipt never changes' USING ERRCODE = 'P0001';
  END IF;
  -- Stage 7 · B2: after the receipt is confirmed, the due date (and the institution's number) move only with a renewal
  -- confirmed in this transaction, from the old date to the new one (DV 7.128).
  IF OLD.receipt_confirmed_by IS NOT NULL AND (NEW.due_date, NEW.institution_pledge_no) IS DISTINCT FROM (OLD.due_date, OLD.institution_pledge_no)
     AND NOT EXISTS (SELECT 1 FROM pledge_renewals r WHERE r.pledge_id = NEW.id AND r.confirmed_at = now() AND r.old_due_date = OLD.due_date
       AND r.new_due_date = NEW.due_date AND NEW.institution_pledge_no IS NOT DISTINCT FROM coalesce(r.new_institution_pledge_no, OLD.institution_pledge_no)) THEN
    RAISE EXCEPTION 'pledges: the due date moves only with a confirmed renewal' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.due_plan IS NULL) <> (NEW.due_plan_by IS NULL) OR (NEW.due_plan IS NULL) <> (NEW.due_plan_at IS NULL) THEN
    RAISE EXCEPTION 'pledges: a due-date plan says who marked it and when' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT ((OLD.status::text, NEW.status::text) IN (('DRAFT', 'APPROVED'), ('APPROVED', 'DELIVERING'), ('DELIVERING', 'ACTIVE'), ('ACTIVE', 'RELEASING'),
        ('RELEASING', 'RELEASED'), ('DRAFT', 'CANCELLED'), ('APPROVED', 'CANCELLED'), ('DELIVERING', 'CANCELLED'))) THEN
      RAISE EXCEPTION 'pledges: % cannot become %', OLD.status, NEW.status USING ERRCODE = 'P0001';
    END IF;
    IF NEW.status::text = 'APPROVED' AND NOT EXISTS (
        SELECT 1 FROM requests r WHERE r.id = NEW.request_id AND r.type = 'PLEDGE' AND r.subject_id = NEW.id AND r.status::text = 'COMPLETED' AND r.withdrawn_at IS NULL) THEN
      RAISE EXCEPTION 'pledges: a pledge is approved only by its completed PLEDGE request' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.status::text = 'CANCELLED' AND EXISTS (SELECT 1 FROM pledge_lots WHERE pledge_id = NEW.id AND delivered_at IS NOT NULL) THEN
      RAISE EXCEPTION 'pledges: gold has reached the institution; the pledge is released, not cancelled' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.status::text = 'RELEASING' AND NOT (NEW.release_for_loan_id IS NOT NULL OR EXISTS (
        SELECT 1 FROM requests r WHERE r.id = NEW.release_request_id AND r.type = 'PLEDGE_RELEASE' AND r.subject_id = NEW.id AND r.status::text = 'COMPLETED' AND r.withdrawn_at IS NULL)) THEN
      RAISE EXCEPTION 'pledges: a release starts only with its approved PLEDGE_RELEASE (or a customer''s closing)' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.status::text = 'RELEASED' AND EXISTS (SELECT 1 FROM pledge_lots WHERE pledge_id = NEW.id AND open) THEN
      RAISE EXCEPTION 'pledges: every lot must be back before the pledge is released' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- pledge_lots_guard (0047) + an opening pledge's lots are inserted already delivered (no hand-over), by the sign-off.
CREATE OR REPLACE FUNCTION pledge_lots_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  st text;
  op boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'pledge_lots: never deleted' USING ERRCODE = 'P0001';
  END IF;
  SELECT status::text, opening INTO st, op FROM pledges WHERE id = NEW.pledge_id;
  IF TG_OP = 'INSERT' THEN
    IF NEW.opening THEN
      IF NOT op OR st IS DISTINCT FROM 'ACTIVE' OR NOT NEW.open OR NEW.delivered_at IS NULL OR NEW.delivery_handover_id IS NOT NULL OR NEW.returned_at IS NOT NULL
         OR NOT EXISTS (SELECT 1 FROM pledge_openings o WHERE o.id = NEW.pledge_id AND o.status::text = 'SIGNED_OFF' AND o.signed_off_at = now()) THEN
        RAISE EXCEPTION 'pledge_lots: an opening pledge''s lots are added only by its sign-off' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END IF;
    IF st IS DISTINCT FROM 'DRAFT' OR NOT NEW.open OR NEW.delivered_at IS NOT NULL OR NEW.returned_at IS NOT NULL THEN
      RAISE EXCEPTION 'pledge_lots: lots are added to a pledge only as it is proposed' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.pledge_id, NEW.lot_id, NEW.loan_id, NEW.customer_id, NEW.status_before, NEW.gross_mg, NEW.net_mg, NEW.opening)
     IS DISTINCT FROM (OLD.pledge_id, OLD.lot_id, OLD.loan_id, OLD.customer_id, OLD.status_before, OLD.gross_mg, OLD.net_mg, OLD.opening)
     OR OLD.delivered_at IS NOT NULL AND (NEW.delivered_at, NEW.delivery_handover_id) IS DISTINCT FROM (OLD.delivered_at, OLD.delivery_handover_id)
     OR OLD.returned_at IS NOT NULL AND (NEW.returned_at, NEW.return_handover_id) IS DISTINCT FROM (OLD.returned_at, OLD.return_handover_id)
     OR (NOT OLD.open AND NEW.open) THEN
    RAISE EXCEPTION 'pledge_lots: a pledged lot''s record only moves forward' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.open AND NOT NEW.open AND NEW.returned_at IS NULL AND st IS DISTINCT FROM 'CANCELLED' THEN
    RAISE EXCEPTION 'pledge_lots: a lot leaves its pledge only when it is back, or the pledge is cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.delivered_at IS NOT NULL AND OLD.delivered_at IS NULL AND st NOT IN ('APPROVED', 'DELIVERING') THEN
    RAISE EXCEPTION 'pledge_lots: gold is delivered only for an approved pledge' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.returned_at IS NOT NULL AND OLD.returned_at IS NULL AND st <> 'RELEASING' THEN
    RAISE EXCEPTION 'pledge_lots: gold comes back only for a pledge being released' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- pledge_openings: never deleted; registered (REGISTERED, no decision); what was listed never changes; each decision is
-- made once — Accounts confirms or rejects, the OH signs differences, an MD signs off or rejects.
CREATE FUNCTION pledge_openings_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'pledge_openings: never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text <> 'REGISTERED' OR NEW.differences_signed_by IS NOT NULL THEN
      RAISE EXCEPTION 'pledge_openings: an opening pledge is first registered' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'confirmed_by' - 'confirmed_at' - 'differences_signed_by' - 'differences_signed_at' - 'signed_off_by' - 'signed_off_at'
        - 'rejected_by' - 'reject_reason' - 'version')
     IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'confirmed_by' - 'confirmed_at' - 'differences_signed_by' - 'differences_signed_at' - 'signed_off_by'
        - 'signed_off_at' - 'rejected_by' - 'reject_reason' - 'version') THEN
    RAISE EXCEPTION 'pledge_openings: what was listed never changes (reject it and list it again)' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status::text IN ('SIGNED_OFF', 'REJECTED')
     OR OLD.confirmed_by IS NOT NULL AND (NEW.confirmed_by, NEW.confirmed_at) IS DISTINCT FROM (OLD.confirmed_by, OLD.confirmed_at)
     OR OLD.differences_signed_by IS NOT NULL AND (NEW.differences_signed_by, NEW.differences_signed_at) IS DISTINCT FROM (OLD.differences_signed_by, OLD.differences_signed_at) THEN
    RAISE EXCEPTION 'pledge_openings: a decision is made once' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.differences_signed_by IS NOT NULL AND OLD.differences_signed_by IS NULL AND (OLD.status::text <> 'CONFIRMED' OR length(trim(coalesce(NEW.differences, ''))) = 0) THEN
    RAISE EXCEPTION 'pledge_openings: the OH signs the differences of a confirmed opening pledge' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT ((OLD.status::text, NEW.status::text) IN
      (('REGISTERED', 'CONFIRMED'), ('REGISTERED', 'REJECTED'), ('CONFIRMED', 'SIGNED_OFF'), ('CONFIRMED', 'REJECTED'))) THEN
    RAISE EXCEPTION 'pledge_openings: % cannot become %', OLD.status, NEW.status USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER pledge_openings_guard BEFORE INSERT OR UPDATE OR DELETE ON pledge_openings FOR EACH ROW EXECUTE FUNCTION pledge_openings_guard();
--> statement-breakpoint
CREATE TRIGGER pledge_openings_no_truncate BEFORE TRUNCATE ON pledge_openings FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
--> statement-breakpoint
-- custody_events: a lot's go-live opening AT an institution (weighed by the institution's statement) belongs to an
-- imported loan's lot, made by an opening pledge's sign-off in this transaction.
CREATE FUNCTION custody_events_statement_opening() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.kind::text = 'OPENING' AND NEW.to_kind::text = 'INSTITUTION' AND (NEW.weight_source::text <> 'STATEMENT'
     OR NOT EXISTS (SELECT 1 FROM gold_lots l WHERE l.id = NEW.lot_id AND l.owner_kind::text = 'LOAN' AND l.status::text = 'PLEDGED_OUT' AND l.location::text = 'INSTITUTION')
     OR NOT EXISTS (SELECT 1 FROM pledge_openings o WHERE o.status::text = 'SIGNED_OFF' AND o.signed_off_at = now())) THEN
    RAISE EXCEPTION 'custody_events: gold already at an institution at go-live opens only by its opening pledge''s sign-off' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER custody_events_statement_opening BEFORE INSERT ON custody_events FOR EACH ROW EXECUTE FUNCTION custody_events_statement_opening();
