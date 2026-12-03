-- Stage 3b integration (H, 3 Dec 2026). Every DDL line here is justified in .superpowers/sdd/stage3b/h-integration-report.md.
--
-- Product owner 3 Dec: ONE MD changes money settings (schemes, rates, limits) alone and it goes live at once — no
-- second-MD confirmation. Two guards required a second person where the actor is an MD.
-- (1) Gold rates: the CHECK gold_rates_two_person (decided_by <> proposed_by) becomes a trigger that still refuses a
--     self-decision, except when the proposer holds the MD role (an MD sets the rate alone; Accounts / OH proposals
--     still need an MD who is not the proposer).
-- (4) Controller 3 Dec (A's NEEDS_CONTEXT 1): ai_purpose SCHEME_SUGGEST — the AI suggests an imported loan's scheme
--     (suggestion only; every call logged in ai_calls).
-- (3) Track D N-1: a DRAFT gold purchase (no consent photo yet) may be CANCELLED (the CHECK let only a DRAFT lack the photo,
--     so a stuck DRAFT kept its appraisal USED for good).
--> statement-breakpoint
ALTER TYPE "public"."ai_purpose" ADD VALUE 'SCHEME_SUGGEST';--> statement-breakpoint
ALTER TABLE "gold_rates" DROP CONSTRAINT "gold_rates_two_person";--> statement-breakpoint
ALTER TABLE "gold_purchases" DROP CONSTRAINT "gold_purchases_status";--> statement-breakpoint
ALTER TABLE "gold_purchases" ADD CONSTRAINT "gold_purchases_status" CHECK (("gold_purchases"."status" IN ('DRAFT', 'CANCELLED') OR "gold_purchases"."consent_document_id" IS NOT NULL)
      AND ("gold_purchases"."status" NOT IN ('CONSENT_CONFIRMED', 'SUBMITTED', 'COMPLETED') OR "gold_purchases"."consent_confirmed_by" IS NOT NULL)
      AND ("gold_purchases"."status" NOT IN ('SUBMITTED', 'COMPLETED') OR "gold_purchases"."request_id" IS NOT NULL)
      AND ("gold_purchases"."status" <> 'COMPLETED' OR ("gold_purchases"."lot_id" IS NOT NULL AND "gold_purchases"."lot_change_id" IS NOT NULL AND ("gold_purchases"."payout_id" IS NOT NULL OR "gold_purchases"."net_payable_paise" = 0))));
--> statement-breakpoint
CREATE FUNCTION gold_rates_two_person() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.decided_by IS NOT NULL AND NEW.proposed_by IS NOT NULL AND NEW.decided_by = NEW.proposed_by
     AND NOT EXISTS (SELECT 1 FROM staff_roles r WHERE r.staff_id = NEW.decided_by AND r.role::text = 'MD') THEN
    RAISE EXCEPTION 'gold_rates: the person who proposed a rate cannot decide it (an MD may set a rate alone)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER gold_rates_two_person BEFORE INSERT OR UPDATE OF decided_by, proposed_by ON gold_rates FOR EACH ROW EXECUTE FUNCTION gold_rates_two_person();
--> statement-breakpoint
-- (2) Imported-loan scheme assignment (0026 I2): the guard keeps "assigned once, scheme version and opening anchor
--     together, under a bookable v2 version" and drops the COMPLETED two-person IMPORTED_SCHEME_ASSIGN requirement (the
--     service is MD-only, audited, and tells every MD). Requests confirmed before stay valid.
CREATE OR REPLACE FUNCTION loans_imported_scheme_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  cfg jsonb;
BEGIN
  IF OLD.source <> 'IMPORT' OR (NEW.scheme_id IS NOT DISTINCT FROM OLD.scheme_id AND NEW.scheme_version IS NOT DISTINCT FROM OLD.scheme_version
       AND NEW.opening_anchor IS NOT DISTINCT FROM OLD.opening_anchor) THEN
    RETURN NEW;
  END IF;
  IF OLD.scheme_id IS NOT NULL OR OLD.scheme_version IS NOT NULL OR OLD.opening_anchor IS NOT NULL
     OR NEW.scheme_id IS NULL OR NEW.scheme_version IS NULL OR NEW.opening_anchor IS NULL THEN
    RAISE EXCEPTION 'loans: an imported loan''s scheme and opening anchor are assigned once, together' USING ERRCODE = 'P0001';
  END IF;
  SELECT config INTO cfg FROM scheme_versions WHERE scheme_id = NEW.scheme_id AND version = NEW.scheme_version;
  IF cfg IS NULL OR cfg->>'schemaVersion' IS DISTINCT FROM '2' OR cfg ? 'assumed' THEN
    RAISE EXCEPTION 'loans: an imported loan needs a scheme version saved with the full interest rules (scheme settings v2)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;

--> statement-breakpoint
-- ============================================================================================ final fixes M1
-- (C-3) final review C-3: a RETURN_TO_CUSTOMER hand-over of a part release's jewels (custody_handovers.jewel_ids set)
-- is received with the lot staying where it is (its holder unchanged): only those jewels go to the customer. The rest of
-- custody_events_before_insert is 0021's, unchanged.
CREATE OR REPLACE FUNCTION custody_events_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  l gold_lots%ROWTYPE;
  h custody_handovers%ROWTYPE;
  expected text;
BEGIN
  NEW.created_txid := pg_current_xact_id();
  SELECT * INTO l FROM gold_lots WHERE id = NEW.lot_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'custody_events: lot % not found', NEW.lot_id USING ERRCODE = 'P0001';
  END IF;
  IF NEW.seq <> l.last_event_seq + 1 THEN
    RAISE EXCEPTION 'custody_events: event % of lot % must follow its last event %', NEW.seq, l.lot_no, l.last_event_seq USING ERRCODE = 'P0001';
  END IF;
  IF NEW.reference_gross_mg <> l.reference_gross_mg OR NEW.reference_net_mg <> l.reference_net_mg THEN
    RAISE EXCEPTION 'custody_events: the reference must be the lot''s current reference' USING ERRCODE = 'P0001';
  END IF;
  IF l.frozen AND NEW.kind::text NOT IN ('VERIFICATION_WEIGH', 'AUDIT_WEIGH') THEN
    RAISE EXCEPTION 'custody_events: lot % is frozen; only a verification or an audit re-weigh is allowed', l.lot_no USING ERRCODE = 'P0001';
  END IF;
  IF NEW.seq > 1 AND NOT custody_from_matches(l, NEW.from_kind::text, NEW.from_location_id, NEW.from_staff_id) THEN
    RAISE EXCEPTION 'custody_events: lot % is not where this event says it comes from', l.lot_no USING ERRCODE = 'P0001';
  END IF;
  IF NEW.kind::text = 'VERIFICATION_WEIGH' THEN
    IF NOT l.frozen THEN
      RAISE EXCEPTION 'custody_events: only a frozen lot is weighed for verification' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.handover_id IS NULL AND NOT (l.location::text = 'STAFF' AND l.holder_staff_id = NEW.recorded_by
                                         AND custody_staff_has_role(NEW.recorded_by, ARRAY['OH'])) THEN
      RAISE EXCEPTION 'custody_events: without a hand-over, only the OH holding the lot weighs it for verification' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF NEW.handover_id IS NOT NULL THEN
    SELECT * INTO h FROM custody_handovers WHERE id = NEW.handover_id;
    expected := CASE h.purpose::text WHEN 'VERIFICATION' THEN 'VERIFICATION_WEIGH' WHEN 'RETURN_TO_CUSTOMER' THEN 'RELEASE_TO_CUSTOMER'
                  WHEN 'TAKEOVER_COLLECTION' THEN 'COLLECTION' ELSE 'HANDOVER' END;
    IF h.lot_id IS DISTINCT FROM NEW.lot_id OR h.status::text <> 'PENDING_RECEIPT' OR NEW.kind::text <> expected THEN
      RAISE EXCEPTION 'custody_events: this receipt does not match an open hand-over of the lot' USING ERRCODE = 'P0001';
    END IF;
    IF h.jewel_ids IS NOT NULL THEN
      -- final review C-3: a part release's hand-back — the jewels leave, the lot (the jewels kept) stays where it is
      -- with its holder; the receiver is still another person on another device.
      IF (NEW.from_kind, NEW.from_location_id, NEW.from_staff_id) IS DISTINCT FROM (h.from_kind, h.from_location_id, h.from_staff_id)
         OR NOT (CASE l.location::text
                   WHEN 'STAFF' THEN NEW.to_kind::text = 'STAFF' AND NEW.to_location_id IS NULL AND NEW.to_staff_id IS NOT DISTINCT FROM l.holder_staff_id
                   ELSE NEW.to_kind::text = 'LOCATION' AND NEW.to_location_id IS NOT DISTINCT FROM l.location_id AND NEW.to_staff_id IS NOT DISTINCT FROM l.holder_staff_id
                 END)
         OR (h.to_staff_id IS NOT NULL AND NEW.recorded_by IS DISTINCT FROM h.to_staff_id)
         OR NEW.recorded_by = h.from_staff_id
         OR NEW.device_id IS NOT DISTINCT FROM h.giver_device_id THEN
        RAISE EXCEPTION 'custody_events: a part hand-back keeps the lot where it is; another person on another device records it' USING ERRCODE = 'P0001';
      END IF;
    ELSIF (NEW.from_kind, NEW.from_location_id, NEW.from_staff_id) IS DISTINCT FROM (h.from_kind, h.from_location_id, h.from_staff_id)
       OR (NEW.to_kind, NEW.to_location_id) IS DISTINCT FROM (h.to_kind, h.to_location_id)
       OR (h.to_staff_id IS NOT NULL AND NEW.recorded_by IS DISTINCT FROM h.to_staff_id)
       OR (NEW.to_kind::text IN ('LOCATION', 'STAFF') AND NEW.to_staff_id IS DISTINCT FROM NEW.recorded_by)
       OR NEW.recorded_by = h.from_staff_id
       OR NEW.device_id IS NOT DISTINCT FROM h.giver_device_id THEN
      RAISE EXCEPTION 'custody_events: the receiver (another person, on another device) records the hand-over as it was started' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF NEW.audit_item_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM locker_audit_items i JOIN locker_audits a ON a.id = i.audit_id
     WHERE i.id = NEW.audit_item_id AND i.lot_id = NEW.lot_id AND i.result IS NULL AND a.status = 'IN_PROGRESS' AND a.started_by = NEW.recorded_by) THEN
    RAISE EXCEPTION 'custody_events: an audit weigh belongs to a lot of an audit its auditor has started' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;

--> statement-breakpoint
-- (m-C3) final review m-C3: jewels_guard = 0021's, and a release needs its request and that request's PART_RELEASE lot
-- change naming the jewel, in the same transaction.
CREATE OR REPLACE FUNCTION jewels_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  s appraisal_status;
BEGIN
  SELECT status INTO s FROM appraisals WHERE id = (CASE WHEN TG_OP = 'INSERT' THEN NEW.appraisal_id ELSE OLD.appraisal_id END);
  IF TG_OP = 'INSERT' THEN
    IF s IS DISTINCT FROM 'DRAFT' OR NEW.gold_lot_id IS NOT NULL OR NEW.released_at IS NOT NULL THEN
      RAISE EXCEPTION 'jewels: add jewels only to a draft appraisal' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.gold_lot_id IS NOT NULL THEN
    IF TG_OP = 'UPDATE' AND OLD.released_at IS NULL AND NEW.released_at IS NOT NULL
       AND (to_jsonb(NEW) - 'released_at' - 'released_by_request_id' - 'updated_at' - 'version')
         = (to_jsonb(OLD) - 'released_at' - 'released_by_request_id' - 'updated_at' - 'version') THEN
      IF EXISTS (SELECT 1 FROM gold_lots WHERE id = OLD.gold_lot_id AND frozen) THEN
        RAISE EXCEPTION 'jewels: a jewel of a frozen lot cannot be released' USING ERRCODE = 'P0001';
      END IF;
      -- final review m-C3: released only by its part release — the request named, and that request's PART_RELEASE lot
      -- change taking this jewel out of its lot, recorded in the same transaction (the 3b release gate relies on both).
      IF NEW.released_by_request_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM gold_lot_changes c WHERE c.lot_id = OLD.gold_lot_id AND c.kind = 'PART_RELEASE' AND c.created_txid = pg_current_xact_id()
           AND c.request_id = NEW.released_by_request_id AND OLD.id = ANY (c.jewel_ids)) THEN
        RAISE EXCEPTION 'jewels: a jewel is released only by its part release (the request and its PART_RELEASE lot change in the same transaction)' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'jewels: a jewel in a gold lot cannot be changed or deleted (only released once)' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF s <> 'DRAFT' THEN
      RAISE EXCEPTION 'jewels: remove jewels only from a draft appraisal' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.released_at IS NOT NULL THEN
    RAISE EXCEPTION 'jewels: only a jewel in a gold lot can be released' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.gold_lot_id IS NOT NULL THEN
    IF s <> 'USED' OR NEW.appraisal_id IS DISTINCT FROM OLD.appraisal_id
       OR (to_jsonb(NEW) - 'gold_lot_id' - 'updated_at' - 'version') <> (to_jsonb(OLD) - 'gold_lot_id' - 'updated_at' - 'version') THEN
      RAISE EXCEPTION 'jewels: booking may only put the jewels of a used appraisal into a gold lot' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF s <> 'DRAFT' OR NEW.appraisal_id IS DISTINCT FROM OLD.appraisal_id THEN
    RAISE EXCEPTION 'jewels: change jewels only on a draft appraisal' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- (m-G4) final review m-G4: no loan may stay pinned to a scheme version that misses the part-month rule (I-2,
-- partMonthAfterByDays): such a loan turns unreadable at its first part month after a by-days payment and its pinned
-- version cannot be re-saved. 0027/0028 refuse new ones; this stops the migration (plain message) if an older one exists.
DO $$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n FROM loans l JOIN scheme_versions v ON v.scheme_id = l.scheme_id AND v.version = l.scheme_version
   WHERE l.status <> 'CLOSED' AND scheme_config_missing_engine_rule(v.config);
  IF n > 0 THEN
    RAISE EXCEPTION 'migration 0029 (m-G4): % open loan(s) are pinned to a scheme version without the part-month rule (partMonthAfterByDays). Decide their rule before migrating.', n
      USING ERRCODE = 'P0001';
  END IF;
END
$$;
--> statement-breakpoint
-- final fixes M2
-- (m-E3) A FEE_CHARGE is a bounce or foreclosure charge of more than zero: late charges are derived from the schedule and
--        never stored (the EMI dues would count a stored one twice and refuse every read), and a charge of 0 or less is
--        never recorded.
CREATE FUNCTION loan_events_fee_charge_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  amount numeric;
BEGIN
  IF NEW.kind::text <> 'FEE_CHARGE' THEN
    RETURN NEW;
  END IF;
  IF NEW.payload->>'feeKind' IS DISTINCT FROM 'BOUNCE' AND NEW.payload->>'feeKind' IS DISTINCT FROM 'FORECLOSURE' THEN
    RAISE EXCEPTION 'loan_events: a recorded charge is a bounce or foreclosure charge (late charges are worked out, never recorded)' USING ERRCODE = 'P0001';
  END IF;
  IF COALESCE(NEW.payload->>'amountPaise', '') !~ '^[0-9]{1,19}$' THEN
    RAISE EXCEPTION 'loan_events: a charge records its amount in paise' USING ERRCODE = 'P0001';
  END IF;
  amount := (NEW.payload->>'amountPaise')::numeric;
  IF amount <= 0 THEN
    RAISE EXCEPTION 'loan_events: a charge is more than zero' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER loan_events_fee_charge_guard BEFORE INSERT ON loan_events FOR EACH ROW EXECUTE FUNCTION loan_events_fee_charge_guard();
--> statement-breakpoint
-- final fixes P ------------------------------------------------------------------------------------------------------
-- (P-I3) Final review P-I3: an approved (COMPLETED) request whose work was not carried out can be withdrawn (raiser or a
--     holder of its completion permission, reason required, audited). Its status stays COMPLETED (a closed request is
--     never reopened); withdrawn_at / withdrawn_by / withdrawn_reason are set once, together, on a COMPLETED request only.
ALTER TABLE "requests" ADD COLUMN "withdrawn_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "withdrawn_by" uuid;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "withdrawn_reason" text;--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_withdrawn_by_staff_id_fk" FOREIGN KEY ("withdrawn_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_withdrawn" CHECK (("requests"."withdrawn_at" IS NULL AND "requests"."withdrawn_by" IS NULL AND "requests"."withdrawn_reason" IS NULL) OR ("requests"."status" = 'COMPLETED' AND "requests"."withdrawn_at" IS NOT NULL AND "requests"."withdrawn_by" IS NOT NULL AND length(trim(coalesce("requests"."withdrawn_reason", ''))) > 0));
--> statement-breakpoint
-- (P-I3) requests_guard (0017) plus: a withdrawal is set once and never changed or cleared.
CREATE OR REPLACE FUNCTION requests_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.raised_by IS DISTINCT FROM OLD.raised_by OR NEW.type IS DISTINCT FROM OLD.type OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
     OR NEW.ref IS DISTINCT FROM OLD.ref OR NEW.chain_version IS DISTINCT FROM OLD.chain_version THEN
    RAISE EXCEPTION 'requests: ref, type, customer, raiser and chain version cannot change' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status IN ('COMPLETED', 'REJECTED', 'CANCELLED') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'requests: a closed request cannot be reopened' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.withdrawn_at IS NOT NULL AND (NEW.withdrawn_at IS DISTINCT FROM OLD.withdrawn_at OR NEW.withdrawn_by IS DISTINCT FROM OLD.withdrawn_by
     OR NEW.withdrawn_reason IS DISTINCT FROM OLD.withdrawn_reason) THEN
    RAISE EXCEPTION 'requests: a withdrawn approval stays withdrawn' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
