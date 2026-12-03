ALTER TYPE "public"."gold_lot_location" ADD VALUE 'EXTERNAL_BUYER';--> statement-breakpoint
ALTER TYPE "public"."custody_event_kind" ADD VALUE 'RELEASE_TO_BUYER';--> statement-breakpoint
ALTER TYPE "public"."custody_party_kind" ADD VALUE 'EXTERNAL_BUYER';--> statement-breakpoint
ALTER TYPE "public"."handover_purpose" ADD VALUE 'RECOVERY_SALE_DELIVERY';--> statement-breakpoint
ALTER TABLE "custody_events" DROP CONSTRAINT "custody_events_external";--> statement-breakpoint
ALTER TABLE "custody_events" DROP CONSTRAINT "custody_events_links";--> statement-breakpoint
ALTER TABLE "custody_handovers" DROP CONSTRAINT "custody_handovers_external";--> statement-breakpoint
ALTER TABLE "custody_events" ADD CONSTRAINT "custody_events_external" CHECK (("custody_events"."from_kind"::text = 'EXTERNAL_LENDER') = ("custody_events"."kind"::text = 'COLLECTION')
      AND ("custody_events"."to_kind"::text = 'EXTERNAL_LENDER') = ("custody_events"."kind"::text = 'RELEASE_TO_LENDER')
      AND ("custody_events"."to_kind"::text = 'EXTERNAL_BUYER') = ("custody_events"."kind"::text = 'RELEASE_TO_BUYER') AND "custody_events"."from_kind"::text <> 'EXTERNAL_BUYER'
      AND ("custody_events"."kind"::text <> 'COLLECTION' OR ("custody_events"."handover_id" IS NULL AND "custody_events"."to_kind"::text = 'STAFF')));--> statement-breakpoint
ALTER TABLE "custody_events" ADD CONSTRAINT "custody_events_links" CHECK (("custody_events"."kind"::text NOT IN ('HANDOVER', 'RELEASE_TO_CUSTOMER', 'RELEASE_TO_LENDER', 'RELEASE_TO_BUYER') OR "custody_events"."handover_id" IS NOT NULL)
      AND ("custody_events"."handover_id" IS NULL OR "custody_events"."kind"::text IN ('HANDOVER', 'VERIFICATION_WEIGH', 'RELEASE_TO_CUSTOMER', 'COLLECTION', 'RELEASE_TO_LENDER', 'RELEASE_TO_BUYER'))
      AND (("custody_events"."kind" = 'AUDIT_WEIGH') = ("custody_events"."audit_item_id" IS NOT NULL)));--> statement-breakpoint
ALTER TABLE "custody_handovers" ADD CONSTRAINT "custody_handovers_external" CHECK (("custody_handovers"."to_kind"::text = 'EXTERNAL_LENDER') = ("custody_handovers"."purpose"::text = 'TAKEOVER_FUNDING_DELIVERY')
      AND ("custody_handovers"."to_kind"::text = 'EXTERNAL_BUYER') = ("custody_handovers"."purpose"::text = 'RECOVERY_SALE_DELIVERY')
      AND "custody_handovers"."purpose"::text <> 'TAKEOVER_COLLECTION');--> statement-breakpoint
-- Stage 6 · E2 (hand-written): recovered gold handed to its buyer. custody_events_before_insert (0031) + a
-- RECOVERY_SALE_DELIVERY receipt writes RELEASE_TO_BUYER (never without its hand-over); gold_lots_custody_guard (0031) +
-- that receipt releases the lot; a delivery to a buyer is only for a lot whose recovery sale waits for it.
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
  IF (NEW.kind::text = 'COLLECTION' AND NOT (NEW.seq = 1 AND l.owner_kind::text = 'TAKEOVER'))
     OR (NEW.seq = 1 AND l.owner_kind::text = 'TAKEOVER' AND NEW.kind::text NOT IN ('COLLECTION', 'OPENING')) THEN
    RAISE EXCEPTION 'custody_events: a takeover lot''s first event is its collection from the lender (or its go-live opening), and only then' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.kind::text = 'COLLECTION' AND (NEW.to_staff_id IS DISTINCT FROM NEW.recorded_by OR l.holder_staff_id IS DISTINCT FROM NEW.recorded_by) THEN
    RAISE EXCEPTION 'custody_events: the runner who collects the gold records the collection and holds the lot' USING ERRCODE = 'P0001';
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
                  WHEN 'TAKEOVER_COLLECTION' THEN 'COLLECTION' WHEN 'TAKEOVER_FUNDING_DELIVERY' THEN 'RELEASE_TO_LENDER'
                  WHEN 'RECOVERY_SALE_DELIVERY' THEN 'RELEASE_TO_BUYER' ELSE 'HANDOVER' END;
    IF h.lot_id IS DISTINCT FROM NEW.lot_id OR h.status::text <> 'PENDING_RECEIPT' OR NEW.kind::text <> expected THEN
      RAISE EXCEPTION 'custody_events: this receipt does not match an open hand-over of the lot' USING ERRCODE = 'P0001';
    END IF;
    IF h.jewel_ids IS NOT NULL THEN
      -- 3b final review C-3 (0029, kept here): a part release's hand-back — the jewels leave, the lot (the jewels kept)
      -- stays where it is with its holder; the receiver is still another person on another device.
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
  ELSIF NEW.kind::text = 'RELEASE_TO_LENDER' THEN
    RAISE EXCEPTION 'custody_events: gold goes to a new lender only through its delivery hand-over' USING ERRCODE = 'P0001';
  ELSIF NEW.kind::text = 'RELEASE_TO_BUYER' THEN
    RAISE EXCEPTION 'custody_events: recovered gold goes to its buyer only through its delivery hand-over' USING ERRCODE = 'P0001';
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
CREATE OR REPLACE FUNCTION gold_lots_custody_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  me xid8 := pg_current_xact_id();
BEGIN
  IF NEW.lot_no IS DISTINCT FROM OLD.lot_no OR NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.location_ref IS DISTINCT FROM OLD.location_ref THEN
    RAISE EXCEPTION 'gold_lots: a lot''s number, branch, customer and creation never change' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.location, NEW.location_id, NEW.holder_staff_id, NEW.last_event_seq) IS DISTINCT FROM (OLD.location, OLD.location_id, OLD.holder_staff_id, OLD.last_event_seq) THEN
    IF NOT EXISTS (SELECT 1 FROM custody_events WHERE lot_id = NEW.id AND created_txid = me) THEN
      RAISE EXCEPTION 'gold_lots: a lot moves only with a custody event recorded in the same transaction' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.last_event_seq IS DISTINCT FROM (SELECT max(seq) FROM custody_events WHERE lot_id = NEW.id) THEN
      RAISE EXCEPTION 'gold_lots: last_event_seq must be the lot''s last custody event' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF (NEW.frozen, NEW.frozen_reason, NEW.frozen_at, NEW.frozen_by) IS DISTINCT FROM (OLD.frozen, OLD.frozen_reason, OLD.frozen_at, OLD.frozen_by) THEN
    IF NEW.frozen AND NOT EXISTS (SELECT 1 FROM gold_lot_freezes WHERE lot_id = NEW.id AND created_txid = me AND unfrozen_at IS NULL) THEN
      RAISE EXCEPTION 'gold_lots: a lot is frozen only with a freeze recorded in the same transaction' USING ERRCODE = 'P0001';
    END IF;
    IF NOT NEW.frozen AND NOT EXISTS (
      SELECT 1 FROM gold_lot_unfreeze_requests r JOIN gold_lot_freezes f ON f.id = r.freeze_id
       WHERE f.lot_id = NEW.id AND r.decision = 'APPROVE' AND r.decided_txid = me) THEN
      RAISE EXCEPTION 'gold_lots: a lot is unfrozen only by an approved unfreeze (OH proposes, an MD confirms) in the same transaction' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF (NEW.reference_gross_mg, NEW.reference_net_mg) IS DISTINCT FROM (OLD.reference_gross_mg, OLD.reference_net_mg)
     AND NOT EXISTS (SELECT 1 FROM gold_lot_changes WHERE lot_id = NEW.id AND created_txid = me
                      AND reference_gross_after_mg = NEW.reference_gross_mg AND reference_net_after_mg = NEW.reference_net_mg) THEN
    RAISE EXCEPTION 'gold_lots: the reference weight changes only with a lot change recorded in the same transaction' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.reference_photo_keys IS DISTINCT FROM OLD.reference_photo_keys
     AND NOT EXISTS (SELECT 1 FROM gold_lot_changes WHERE lot_id = NEW.id AND created_txid = me AND reference_photo_keys_after = NEW.reference_photo_keys) THEN
    RAISE EXCEPTION 'gold_lots: the reference photos change only with a lot change recorded in the same transaction' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF (OLD.frozen OR NEW.frozen) AND NEW.status::text IN ('RELEASED', 'PLEDGED_OUT', 'FOR_SALE') THEN
      RAISE EXCEPTION 'gold_lots: a frozen lot cannot be released, pledged or put up for sale' USING ERRCODE = 'P0001';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM gold_lot_changes WHERE lot_id = NEW.id AND created_txid = me AND status_after = NEW.status)
       AND NOT (NEW.status::text = 'RELEASED' AND EXISTS (
         SELECT 1 FROM custody_events WHERE lot_id = NEW.id AND created_txid = me AND kind::text IN ('RELEASE_TO_CUSTOMER', 'RELEASE_TO_LENDER', 'RELEASE_TO_BUYER'))) THEN
      RAISE EXCEPTION 'gold_lots: the status changes only with a lot change (or the hand-back to the customer / new lender / buyer) in the same transaction' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF NEW.owner_kind IS DISTINCT FROM OLD.owner_kind THEN
    IF OLD.frozen OR NEW.frozen THEN
      RAISE EXCEPTION 'gold_lots: the owner of a frozen lot cannot change' USING ERRCODE = 'P0001';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM gold_lot_changes WHERE lot_id = NEW.id AND created_txid = me AND owner_kind_after = NEW.owner_kind) THEN
      RAISE EXCEPTION 'gold_lots: the owner changes only with a lot change recorded in the same transaction' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE FUNCTION custody_handovers_recovery_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.purpose::text = 'RECOVERY_SALE_DELIVERY' AND NOT EXISTS (
       SELECT 1 FROM recovery_sales s JOIN gold_lots l ON l.id = s.lot_id
        WHERE s.lot_id = NEW.lot_id AND s.status::text = 'AWAITING_DELIVERY' AND l.owner_kind::text = 'STOCK') THEN
    RAISE EXCEPTION 'custody_handovers: only the lot of a recovery sale waiting for delivery is handed to its buyer' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER custody_handovers_recovery_before_insert BEFORE INSERT ON custody_handovers FOR EACH ROW EXECUTE FUNCTION custody_handovers_recovery_before_insert();
