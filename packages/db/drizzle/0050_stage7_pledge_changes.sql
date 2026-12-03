CREATE TYPE "public"."pledge_change_kind" AS ENUM('AMOUNT_CHANGE', 'PART_RELEASE');--> statement-breakpoint
CREATE TYPE "public"."pledge_complaint_kind" AS ENUM('MISSING', 'DAMAGED');--> statement-breakpoint
CREATE TYPE "public"."pledge_complaint_status" AS ENUM('LETTER_TO_APPROVE', 'LETTER_APPROVED', 'SENT', 'RESOLVED');--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'PLEDGE_PRINCIPAL_CHANGE';--> statement-breakpoint
ALTER TYPE "public"."pledge_event_kind" ADD VALUE 'AMOUNT_CHANGED';--> statement-breakpoint
ALTER TYPE "public"."pledge_event_kind" ADD VALUE 'PART_RELEASED';--> statement-breakpoint
ALTER TYPE "public"."pledge_event_kind" ADD VALUE 'COMPLAINT';--> statement-breakpoint
CREATE TABLE "pledge_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pledge_id" uuid NOT NULL,
	"kind" "pledge_change_kind" NOT NULL,
	"old_principal_paise" bigint NOT NULL,
	"new_principal_paise" bigint NOT NULL,
	"lot_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"reason" text NOT NULL,
	"request_id" uuid NOT NULL,
	"raised_by" uuid NOT NULL,
	"raised_at" timestamp with time zone DEFAULT now() NOT NULL,
	"effective_date" date,
	"account_id" uuid,
	"payment_ref" text,
	"slip_file_key" text,
	"paid_by" uuid,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone,
	"carried_interest_paise" bigint,
	"transaction_id" uuid,
	"cancelled_by" uuid,
	"cancelled_at" timestamp with time zone,
	CONSTRAINT "pledge_changes_amounts" CHECK ("pledge_changes"."old_principal_paise" > 0 AND "pledge_changes"."new_principal_paise" > 0 AND "pledge_changes"."new_principal_paise" <> "pledge_changes"."old_principal_paise"
      AND ("pledge_changes"."kind" <> 'PART_RELEASE' OR ("pledge_changes"."new_principal_paise" < "pledge_changes"."old_principal_paise" AND cardinality("pledge_changes"."lot_ids") >= 1))
      AND ("pledge_changes"."kind" <> 'AMOUNT_CHANGE' OR cardinality("pledge_changes"."lot_ids") = 0)),
	CONSTRAINT "pledge_changes_reason" CHECK (length(trim("pledge_changes"."reason")) >= 3),
	CONSTRAINT "pledge_changes_confirmed" CHECK (("pledge_changes"."confirmed_at" IS NULL) = ("pledge_changes"."confirmed_by" IS NULL) AND ("pledge_changes"."confirmed_at" IS NULL) = ("pledge_changes"."transaction_id" IS NULL)
      AND ("pledge_changes"."confirmed_at" IS NULL) = ("pledge_changes"."carried_interest_paise" IS NULL) AND ("pledge_changes"."confirmed_at" IS NULL OR ("pledge_changes"."effective_date" IS NOT NULL AND "pledge_changes"."account_id" IS NOT NULL))
      AND NOT ("pledge_changes"."confirmed_at" IS NOT NULL AND "pledge_changes"."cancelled_at" IS NOT NULL) AND ("pledge_changes"."cancelled_at" IS NULL) = ("pledge_changes"."cancelled_by" IS NULL)),
	CONSTRAINT "pledge_changes_part_paid" CHECK ("pledge_changes"."kind" <> 'PART_RELEASE' OR (("pledge_changes"."paid_by" IS NULL) = ("pledge_changes"."payment_ref" IS NULL) AND ("pledge_changes"."paid_by" IS NULL) = ("pledge_changes"."slip_file_key" IS NULL)
      AND ("pledge_changes"."paid_by" IS NULL OR "pledge_changes"."effective_date" IS NOT NULL) AND ("pledge_changes"."confirmed_by" IS NULL OR ("pledge_changes"."paid_by" IS NOT NULL AND "pledge_changes"."confirmed_by" <> "pledge_changes"."paid_by"))))
);
--> statement-breakpoint
CREATE TABLE "pledge_complaints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pledge_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"kind" "pledge_complaint_kind" NOT NULL,
	"status" "pledge_complaint_status" DEFAULT 'LETTER_TO_APPROVE' NOT NULL,
	"description" text NOT NULL,
	"photo_file_key" text,
	"letter_text" text NOT NULL,
	"freeze_id" uuid,
	"raised_by" uuid NOT NULL,
	"raised_at" timestamp with time zone DEFAULT now() NOT NULL,
	"letter_approved_by" uuid,
	"letter_approved_at" timestamp with time zone,
	"sent_by" uuid,
	"sent_on" date,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"resolution" text,
	CONSTRAINT "pledge_complaints_text" CHECK (length(trim("pledge_complaints"."description")) >= 3 AND length(trim("pledge_complaints"."letter_text")) >= 10),
	CONSTRAINT "pledge_complaints_flow" CHECK (("pledge_complaints"."status" = 'LETTER_TO_APPROVE') = ("pledge_complaints"."letter_approved_by" IS NULL)
      AND ("pledge_complaints"."letter_approved_by" IS NULL OR "pledge_complaints"."letter_approved_by" <> "pledge_complaints"."raised_by")
      AND ("pledge_complaints"."status" IN ('SENT', 'RESOLVED')) = ("pledge_complaints"."sent_by" IS NOT NULL AND "pledge_complaints"."sent_on" IS NOT NULL)
      AND ("pledge_complaints"."status" = 'RESOLVED') = ("pledge_complaints"."resolved_by" IS NOT NULL AND length(trim(coalesce("pledge_complaints"."resolution", ''))) >= 3))
);
--> statement-breakpoint
ALTER TABLE "pledge_lots" ADD COLUMN "release_change_id" uuid;--> statement-breakpoint
ALTER TABLE "pledge_renewals" ADD COLUMN "change_id" uuid;--> statement-breakpoint
ALTER TABLE "pledge_changes" ADD CONSTRAINT "pledge_changes_pledge_id_pledges_id_fk" FOREIGN KEY ("pledge_id") REFERENCES "public"."pledges"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_changes" ADD CONSTRAINT "pledge_changes_request_id_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_changes" ADD CONSTRAINT "pledge_changes_raised_by_staff_id_fk" FOREIGN KEY ("raised_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_changes" ADD CONSTRAINT "pledge_changes_account_id_ledger_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_changes" ADD CONSTRAINT "pledge_changes_paid_by_staff_id_fk" FOREIGN KEY ("paid_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_changes" ADD CONSTRAINT "pledge_changes_confirmed_by_staff_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_changes" ADD CONSTRAINT "pledge_changes_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_changes" ADD CONSTRAINT "pledge_changes_cancelled_by_staff_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_complaints" ADD CONSTRAINT "pledge_complaints_pledge_id_pledges_id_fk" FOREIGN KEY ("pledge_id") REFERENCES "public"."pledges"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_complaints" ADD CONSTRAINT "pledge_complaints_lot_id_gold_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."gold_lots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_complaints" ADD CONSTRAINT "pledge_complaints_raised_by_staff_id_fk" FOREIGN KEY ("raised_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_complaints" ADD CONSTRAINT "pledge_complaints_letter_approved_by_staff_id_fk" FOREIGN KEY ("letter_approved_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_complaints" ADD CONSTRAINT "pledge_complaints_sent_by_staff_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pledge_complaints" ADD CONSTRAINT "pledge_complaints_resolved_by_staff_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pledge_changes_pledge_idx" ON "pledge_changes" USING btree ("pledge_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pledge_changes_one_open" ON "pledge_changes" USING btree ("pledge_id") WHERE "pledge_changes"."confirmed_at" IS NULL AND "pledge_changes"."cancelled_at" IS NULL;--> statement-breakpoint
CREATE INDEX "pledge_complaints_pledge_idx" ON "pledge_complaints" USING btree ("pledge_id");--> statement-breakpoint
-- ============================================================================ Stage 7 · B2c (hand-written)
ALTER TABLE "pledge_lots" ADD CONSTRAINT "pledge_lots_release_change_fk" FOREIGN KEY ("release_change_id") REFERENCES "public"."pledge_changes"("id");
--> statement-breakpoint
ALTER TABLE "pledge_renewals" ADD CONSTRAINT "pledge_renewals_change_fk" FOREIGN KEY ("change_id") REFERENCES "public"."pledge_changes"("id");
--> statement-breakpoint
-- Requests about a pledge (0047) + the amount change and the part release.
CREATE OR REPLACE FUNCTION requests_subject_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.subject_type IS DISTINCT FROM OLD.subject_type OR NEW.subject_id IS DISTINCT FROM OLD.subject_id THEN
      RAISE EXCEPTION 'requests: what a request is about never changes' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.type = 'IPM_MEMBER_CHANGE' THEN
    IF NEW.subject_type::text <> 'IPM_MEMBER' OR NEW.subject_id::text IS DISTINCT FROM NEW.data->>'memberId'
       OR NOT EXISTS (SELECT 1 FROM ipm_members m WHERE m.id = NEW.subject_id AND m.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'requests: an IPM member change is about that member (at the member''s branch)' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.type IN ('PLEDGE', 'PLEDGE_RELEASE', 'PLEDGE_AMOUNT_CHANGE', 'PLEDGE_PART_RELEASE') THEN
    IF NEW.subject_type::text <> 'PLEDGE' OR NEW.subject_id::text IS DISTINCT FROM NEW.data->>'pledgeId'
       OR NOT EXISTS (SELECT 1 FROM pledges p WHERE p.id = NEW.subject_id AND p.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'requests: a pledge request is about that pledge (at its branch)' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.subject_type::text <> 'CUSTOMER' THEN
    RAISE EXCEPTION 'requests: this kind of request is about a customer' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
INSERT INTO request_types (code) VALUES ('PLEDGE_AMOUNT_CHANGE'), ('PLEDGE_PART_RELEASE');
--> statement-breakpoint
-- Placeholder chains like PLEDGE (the new amount, pledge limits) and PLEDGE_RELEASE (the money repaid, release limits).
INSERT INTO approval_chain_versions (request_type, version, definition, note) VALUES
  ('PLEDGE_AMOUNT_CHANGE', 1, '{"schemaVersion":1,"steps":[{"code":"OH_APPROVAL","kind":"APPROVE","permission":"requests.approve.oh","assigneeRole":"OH","slaKey":"approvalOh","when":{"field":"amountPaise","op":"LTE","setting":"pledging.approvalLimits.pledge.ohMaxPaise"},"differentFrom":["RAISER"]},{"code":"MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"pledging.approvalLimits.pledge.ohMaxPaise"},"differentFrom":["RAISER"]},{"code":"SECOND_MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"pledging.approvalLimits.pledge.oneMdMaxPaise"},"differentFrom":["RAISER","MD_APPROVAL"]}]}'::jsonb,
   'Placeholder chain (Stage 7 · B2c, 3 Dec 2026; amount = the new amount borrowed): the OH up to pledging.approvalLimits, one MD up to its limit, both MDs above. An MD may change it.'),
  ('PLEDGE_PART_RELEASE', 1, '{"schemaVersion":1,"steps":[{"code":"OH_APPROVAL","kind":"APPROVE","permission":"requests.approve.oh","assigneeRole":"OH","slaKey":"approvalOh","when":{"field":"amountPaise","op":"LTE","setting":"pledging.approvalLimits.release.ohMaxPaise"},"differentFrom":["RAISER"]},{"code":"MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"pledging.approvalLimits.release.ohMaxPaise"},"differentFrom":["RAISER"]},{"code":"SECOND_MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"pledging.approvalLimits.release.oneMdMaxPaise"},"differentFrom":["RAISER","MD_APPROVAL"]}]}'::jsonb,
   'Placeholder chain (Stage 7 · B2c, 3 Dec 2026; amount = the money repaid): the OH up to pledging.approvalLimits, one MD up to its limit, both MDs above. An MD may change it.');
--> statement-breakpoint
-- pledge_changes: never deleted; raised against its own request (the right type, about the pledge, naming this change);
-- what was asked never changes; paid once (part release); confirmed once (its request approved; an amount change with
-- the renewal that carries it, confirmed in the same transaction) or cancelled once; nothing changes after either.
CREATE FUNCTION pledge_changes_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'pledge_changes: never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.confirmed_at IS NOT NULL OR NEW.cancelled_at IS NOT NULL OR NEW.paid_by IS NOT NULL
       OR NOT EXISTS (SELECT 1 FROM pledges p WHERE p.id = NEW.pledge_id AND p.status::text = 'ACTIVE')
       OR NOT EXISTS (SELECT 1 FROM requests r WHERE r.id = NEW.request_id AND r.subject_id = NEW.pledge_id
                        AND r.type = CASE NEW.kind::text WHEN 'AMOUNT_CHANGE' THEN 'PLEDGE_AMOUNT_CHANGE' ELSE 'PLEDGE_PART_RELEASE' END
                        AND r.data->>'changeId' = NEW.id::text) THEN
      RAISE EXCEPTION 'pledge_changes: a change is raised on an active pledge with its own request' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.pledge_id, NEW.kind, NEW.old_principal_paise, NEW.new_principal_paise, NEW.lot_ids, NEW.reason, NEW.request_id, NEW.raised_by, NEW.raised_at)
     IS DISTINCT FROM (OLD.pledge_id, OLD.kind, OLD.old_principal_paise, OLD.new_principal_paise, OLD.lot_ids, OLD.reason, OLD.request_id, OLD.raised_by, OLD.raised_at)
     OR OLD.confirmed_at IS NOT NULL OR OLD.cancelled_at IS NOT NULL
     OR OLD.paid_by IS NOT NULL AND (NEW.paid_by, NEW.effective_date, NEW.account_id, NEW.payment_ref, NEW.slip_file_key)
        IS DISTINCT FROM (OLD.paid_by, OLD.effective_date, OLD.account_id, OLD.payment_ref, OLD.slip_file_key) THEN
    RAISE EXCEPTION 'pledge_changes: a change only moves forward, once' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.confirmed_at IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM requests r WHERE r.id = NEW.request_id AND r.status::text = 'COMPLETED' AND r.withdrawn_at IS NULL) THEN
      RAISE EXCEPTION 'pledge_changes: a change is confirmed only once its request is approved' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.kind::text = 'AMOUNT_CHANGE' AND NOT EXISTS (SELECT 1 FROM pledge_renewals w WHERE w.change_id = NEW.id AND w.confirmed_at = now()) THEN
      RAISE EXCEPTION 'pledge_changes: an amount change is confirmed with the renewal that carries it' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER pledge_changes_guard BEFORE INSERT OR UPDATE OR DELETE ON pledge_changes FOR EACH ROW EXECUTE FUNCTION pledge_changes_guard();
--> statement-breakpoint
CREATE TRIGGER pledge_changes_no_truncate BEFORE TRUNCATE ON pledge_changes FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
--> statement-breakpoint
-- pledge_renewals (0048) + the amount change a renewal carries (approved, open; never changes).
CREATE OR REPLACE FUNCTION pledge_renewals_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'pledge_renewals: a renewal is never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.confirmed_by IS NOT NULL OR NOT EXISTS (SELECT 1 FROM pledges p WHERE p.id = NEW.pledge_id AND p.status::text = 'ACTIVE' AND p.due_date = NEW.old_due_date) THEN
      RAISE EXCEPTION 'pledge_renewals: a renewal is recorded on an active pledge, from its current due date, unconfirmed' USING ERRCODE = 'P0001';
    END IF;
    -- B2c: a renewal that changes the amount carries its open, approved AMOUNT_CHANGE.
    IF NEW.change_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM pledge_changes c JOIN requests r ON r.id = c.request_id
         WHERE c.id = NEW.change_id AND c.pledge_id = NEW.pledge_id AND c.kind::text = 'AMOUNT_CHANGE' AND c.confirmed_at IS NULL AND c.cancelled_at IS NULL
           AND r.status::text = 'COMPLETED' AND r.withdrawn_at IS NULL) THEN
      RAISE EXCEPTION 'pledge_renewals: a changed amount needs its approved amount change' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.change_id IS DISTINCT FROM OLD.change_id THEN
    RAISE EXCEPTION 'pledge_renewals: a renewal is only confirmed, once' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.confirmed_by IS NOT NULL OR NEW.confirmed_by IS NULL
     OR (NEW.pledge_id, NEW.old_due_date, NEW.new_due_date, NEW.old_institution_pledge_no, NEW.new_institution_pledge_no, NEW.receipt_file_key, NEW.note, NEW.recorded_by, NEW.recorded_at)
        IS DISTINCT FROM (OLD.pledge_id, OLD.old_due_date, OLD.new_due_date, OLD.old_institution_pledge_no, OLD.new_institution_pledge_no, OLD.receipt_file_key, OLD.note, OLD.recorded_by, OLD.recorded_at) THEN
    RAISE EXCEPTION 'pledge_renewals: a renewal is only confirmed, once' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- pledge_lots (0049) + a lot freed by its confirmed part release comes back while the pledge runs on.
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
  -- B2c: a lot is freed by its part release once, in the transaction that confirms it (a lot named in that change).
  IF OLD.release_change_id IS NOT NULL AND NEW.release_change_id IS DISTINCT FROM OLD.release_change_id
     OR OLD.release_change_id IS NULL AND NEW.release_change_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM pledge_changes c WHERE c.id = NEW.release_change_id AND c.pledge_id = NEW.pledge_id AND c.kind::text = 'PART_RELEASE'
          AND c.confirmed_at = now() AND NEW.lot_id = ANY (c.lot_ids)) THEN
    RAISE EXCEPTION 'pledge_lots: a lot is freed only by its confirmed part release' USING ERRCODE = 'P0001';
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
  IF NEW.returned_at IS NOT NULL AND OLD.returned_at IS NULL AND st <> 'RELEASING' AND NOT (st = 'ACTIVE' AND NEW.release_change_id IS NOT NULL) THEN
    RAISE EXCEPTION 'pledge_lots: gold comes back only for a pledge being released (or a lot freed by a part release)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- Custody (0047) + a lot freed by a confirmed part release is collected while its pledge stays ACTIVE.
CREATE OR REPLACE FUNCTION custody_handovers_pledge_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.purpose::text = 'PLEDGE_DELIVERY' AND NOT EXISTS (
       SELECT 1 FROM pledge_lots pl JOIN pledges p ON p.id = pl.pledge_id
        WHERE pl.lot_id = NEW.lot_id AND pl.open AND pl.delivered_at IS NULL AND p.status::text IN ('APPROVED', 'DELIVERING')) THEN
    RAISE EXCEPTION 'custody_handovers: only a lot of an approved pledge goes to the institution' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.purpose::text = 'PLEDGE_COLLECTION' AND NOT EXISTS (
       SELECT 1 FROM pledge_lots pl JOIN pledges p ON p.id = pl.pledge_id
        WHERE pl.lot_id = NEW.lot_id AND pl.open AND pl.delivered_at IS NOT NULL
          AND ((p.status::text = 'RELEASING' AND p.release_confirmed_by IS NOT NULL) OR (p.status::text = 'ACTIVE' AND pl.release_change_id IS NOT NULL))) THEN
    RAISE EXCEPTION 'custody_handovers: gold is collected from the institution only once its release is paid' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION gold_lot_changes_pledge_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.kind::text = 'PLEDGE_OUT' AND (NEW.status_after::text IS DISTINCT FROM 'PLEDGED_OUT' OR NOT EXISTS (
       SELECT 1 FROM pledge_lots pl JOIN pledges p ON p.id = pl.pledge_id
        WHERE pl.lot_id = NEW.lot_id AND pl.open AND p.status::text IN ('APPROVED', 'DELIVERING'))) THEN
    RAISE EXCEPTION 'gold_lot_changes: a lot goes out only on its approved pledge' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.kind::text = 'PLEDGE_RETURN' AND (NEW.status_before::text IS DISTINCT FROM 'PLEDGED_OUT' OR NOT EXISTS (
       SELECT 1 FROM pledge_lots pl JOIN pledges p ON p.id = pl.pledge_id
        WHERE pl.lot_id = NEW.lot_id AND pl.open AND pl.status_before = NEW.status_after
          AND (p.status::text = 'RELEASING' OR (p.status::text = 'ACTIVE' AND pl.release_change_id IS NOT NULL)))) THEN
    RAISE EXCEPTION 'gold_lot_changes: a lot comes back only from a pledge being released, to its status before' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- pledge_complaints: never deleted; raised with the letter to approve, on a lot of the pledge that came back; what was
-- raised never changes; forward only (letter approved by another person → sent → resolved).
CREATE FUNCTION pledge_complaints_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'pledge_complaints: never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text <> 'LETTER_TO_APPROVE' OR NOT EXISTS (
        SELECT 1 FROM pledge_lots pl WHERE pl.pledge_id = NEW.pledge_id AND pl.lot_id = NEW.lot_id AND pl.returned_at IS NOT NULL) THEN
      RAISE EXCEPTION 'pledge_complaints: a complaint is about a lot that came back from the pledge' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.pledge_id, NEW.lot_id, NEW.kind, NEW.description, NEW.photo_file_key, NEW.letter_text, NEW.freeze_id, NEW.raised_by, NEW.raised_at)
     IS DISTINCT FROM (OLD.pledge_id, OLD.lot_id, OLD.kind, OLD.description, OLD.photo_file_key, OLD.letter_text, OLD.freeze_id, OLD.raised_by, OLD.raised_at)
     OR OLD.status::text = 'RESOLVED'
     OR NOT ((OLD.status::text, NEW.status::text) IN (('LETTER_TO_APPROVE', 'LETTER_APPROVED'), ('LETTER_APPROVED', 'SENT'), ('SENT', 'RESOLVED'))) THEN
    RAISE EXCEPTION 'pledge_complaints: a complaint only moves forward' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER pledge_complaints_guard BEFORE INSERT OR UPDATE OR DELETE ON pledge_complaints FOR EACH ROW EXECUTE FUNCTION pledge_complaints_guard();
--> statement-breakpoint
CREATE TRIGGER pledge_complaints_no_truncate BEFORE TRUNCATE ON pledge_complaints FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
