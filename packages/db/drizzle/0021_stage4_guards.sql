-- ===== Stage 4 (gold custody) contracts: hand-written guards, seeds and backfill (plan §3.1) =====
-- Order: (A) seeds + backfill of 3a data, then the CHECK that needs it; (B) helpers; (C) append-only / never-deleted
-- triggers (the app user's grants follow them: apps/worker ops/app-db-user.ts appendOnlyGuards); (D) per-table guards;
-- (E) the deferred consistency triggers ("every gram traceable"). Every RAISE is P0001 with a plain message.
--
-- (A1) Counters for hand-over (HO000001) and audit (AUD000001) references.
INSERT INTO counters (name, next_value) VALUES ('custody.handover', 1), ('custody.audit', 1);
--> statement-breakpoint
-- (A2) One COUNTER per existing branch (new branches get theirs from the branches trigger below).
INSERT INTO custody_locations (branch_id, kind, code, name) SELECT id, 'COUNTER', 'COUNTER', 'Counter' FROM branches;
--> statement-breakpoint
-- (A3) Backfill (dev / test data only — production holds no Stage 3a lots yet): every existing lot is at its branch
-- COUNTER, held by the appraiser of record (Q6), with an INTAKE event (weight source APPRAISAL, reference = the lot's).
WITH holder AS (
  SELECT g.id,
         COALESCE(
           (SELECT a.appraiser_staff_id FROM loans l JOIN appraisals a ON a.id = l.appraisal_id WHERE l.gold_lot_id = g.id ORDER BY l.created_at LIMIT 1),
           (SELECT a.appraiser_staff_id FROM jewels j JOIN appraisals a ON a.id = j.appraisal_id WHERE j.gold_lot_id = g.id LIMIT 1),
           g.created_by,
           (SELECT s.id FROM staff s ORDER BY s.created_at LIMIT 1)) AS staff_id,
         (SELECT c.id FROM custody_locations c WHERE c.branch_id = g.branch_id AND c.kind = 'COUNTER') AS counter_id
    FROM gold_lots g
)
UPDATE gold_lots g SET location = 'COUNTER', location_id = h.counter_id, holder_staff_id = h.staff_id, last_event_seq = 1
  FROM holder h WHERE h.id = g.id;
--> statement-breakpoint
INSERT INTO custody_events (lot_id, seq, kind, from_kind, to_kind, to_location_id, to_staff_id, weighed_gross_mg, weight_source,
  reference_gross_mg, reference_net_mg, difference_mg, tolerance_mg, within_tolerance, photo_keys, recorded_by, created_at)
SELECT g.id, 1, 'INTAKE', 'CUSTOMER', 'LOCATION', g.location_id, g.holder_staff_id, g.reference_gross_mg, 'APPRAISAL',
       g.reference_gross_mg, g.reference_net_mg, 0, 0, true,
       COALESCE(NULLIF(g.reference_photo_keys, '{}'::text[]),
                NULLIF(ARRAY(SELECT k FROM jewels j, unnest(j.photo_keys) k WHERE j.gold_lot_id = g.id ORDER BY j.line_no), '{}'::text[]),
                ARRAY['vault/gold-lots/' || g.id || '/reference/backfill-no-photo']),
       g.holder_staff_id, g.created_at
  FROM gold_lots g;
--> statement-breakpoint
ALTER TABLE "gold_lots" ADD CONSTRAINT "gold_lots_location_row" CHECK (("gold_lots"."location" IN ('COUNTER', 'LOCKER')) = ("gold_lots"."location_id" IS NOT NULL));
--> statement-breakpoint
-- (B) Helpers. created_txid columns are trigger-owned (the app can never set them).
CREATE FUNCTION custody_set_created_txid() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  NEW.created_txid := pg_current_xact_id();
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE FUNCTION custody_staff_has_role(p_staff uuid, p_roles text[]) RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM staff s JOIN staff_roles r ON r.staff_id = s.id WHERE s.id = p_staff AND s.active AND r.role::text = ANY (p_roles));
$$;
--> statement-breakpoint
-- The side a new event or hand-over gives from must be where the lot is: its counter / locker row, or the person
-- holding it (anyone at the location may give from it — Q15; a person on the move gives only their own lot).
CREATE FUNCTION custody_from_matches(l gold_lots, p_kind text, p_location uuid, p_staff uuid) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN l.location::text IN ('COUNTER', 'LOCKER') THEN p_kind = 'LOCATION' AND p_location = l.location_id
    WHEN l.location::text = 'STAFF' THEN p_kind = 'STAFF' AND p_staff = l.holder_staff_id
    ELSE p_kind = l.location::text
  END;
$$;
--> statement-breakpoint
-- (C) Append-only: no UPDATE / DELETE / TRUNCATE.
CREATE TRIGGER custody_events_no_change BEFORE UPDATE OR DELETE ON custody_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER custody_events_no_truncate BEFORE TRUNCATE ON custody_events FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER gold_lot_changes_no_change BEFORE UPDATE OR DELETE ON gold_lot_changes FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER gold_lot_changes_no_truncate BEFORE TRUNCATE ON gold_lot_changes FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER custody_offline_actions_no_change BEFORE UPDATE OR DELETE ON custody_offline_actions FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER custody_offline_actions_no_truncate BEFORE TRUNCATE ON custody_offline_actions FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER custody_sync_resolutions_no_change BEFORE UPDATE OR DELETE ON custody_sync_resolutions FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER custody_sync_resolutions_no_truncate BEFORE TRUNCATE ON custody_sync_resolutions FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER custody_transit_pings_no_change BEFORE UPDATE OR DELETE ON custody_transit_pings FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER custody_transit_pings_no_truncate BEFORE TRUNCATE ON custody_transit_pings FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER insurance_checks_no_change BEFORE UPDATE OR DELETE ON insurance_checks FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER insurance_checks_no_truncate BEFORE TRUNCATE ON insurance_checks FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER gold_lot_opening_lines_no_change BEFORE UPDATE OR DELETE ON gold_lot_opening_lines FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER gold_lot_opening_lines_no_truncate BEFORE TRUNCATE ON gold_lot_opening_lines FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
-- Never deleted or emptied (rows change only through their guards below).
CREATE TRIGGER custody_locations_no_delete BEFORE DELETE ON custody_locations FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER custody_locations_no_truncate BEFORE TRUNCATE ON custody_locations FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER custody_handovers_no_delete BEFORE DELETE ON custody_handovers FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER custody_handovers_no_truncate BEFORE TRUNCATE ON custody_handovers FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER gold_lot_freezes_no_delete BEFORE DELETE ON gold_lot_freezes FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER gold_lot_freezes_no_truncate BEFORE TRUNCATE ON gold_lot_freezes FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER gold_lot_unfreeze_requests_no_delete BEFORE DELETE ON gold_lot_unfreeze_requests FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER gold_lot_unfreeze_requests_no_truncate BEFORE TRUNCATE ON gold_lot_unfreeze_requests FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER locker_audits_no_delete BEFORE DELETE ON locker_audits FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER locker_audits_no_truncate BEFORE TRUNCATE ON locker_audits FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER locker_audit_items_no_delete BEFORE DELETE ON locker_audit_items FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER locker_audit_items_no_truncate BEFORE TRUNCATE ON locker_audit_items FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER insurance_policies_no_delete BEFORE DELETE ON insurance_policies FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER insurance_policies_no_truncate BEFORE TRUNCATE ON insurance_policies FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER gold_lot_openings_no_delete BEFORE DELETE ON gold_lot_openings FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER gold_lot_openings_no_truncate BEFORE TRUNCATE ON gold_lot_openings FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
-- (D1) Locations: COUNTER / LOCKER only until Stage 7; branch, kind and code never change; a COUNTER is never switched
-- off (booking puts gold there); a location is switched off only when no lot is there and nothing is on its way to it.
CREATE FUNCTION custody_locations_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.kind::text NOT IN ('COUNTER', 'LOCKER') THEN
      RAISE EXCEPTION 'custody_locations: institutions come with Stage 7' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.code IS DISTINCT FROM OLD.code
     OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'custody_locations: only the name and the active flag of a location can change' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.active AND NOT NEW.active THEN
    IF OLD.kind::text = 'COUNTER' THEN
      RAISE EXCEPTION 'custody_locations: a branch counter cannot be switched off' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (SELECT 1 FROM gold_lots WHERE location_id = OLD.id)
       OR EXISTS (SELECT 1 FROM custody_handovers WHERE to_location_id = OLD.id AND status = 'PENDING_RECEIPT') THEN
      RAISE EXCEPTION 'custody_locations: move every lot out of this locker (and finish hand-overs to it) before switching it off' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER custody_locations_guard BEFORE INSERT OR UPDATE ON custody_locations FOR EACH ROW EXECUTE FUNCTION custody_locations_guard();
--> statement-breakpoint
-- Every branch has its COUNTER from the moment it exists.
CREATE FUNCTION branches_custody_counter() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO custody_locations (branch_id, kind, code, name) VALUES (NEW.id, 'COUNTER', 'COUNTER', 'Counter') ON CONFLICT DO NOTHING;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER branches_custody_counter AFTER INSERT ON branches FOR EACH ROW EXECUTE FUNCTION branches_custody_counter();
--> statement-breakpoint
-- (D2) gold_lots: a new lot starts with no event (the kernel writes INTAKE / OPENING / COLLECTION in the same
-- transaction — deferred check E) and unfrozen.
CREATE FUNCTION gold_lots_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.last_event_seq <> 0 OR NEW.frozen OR NEW.frozen_by IS NOT NULL THEN
    RAISE EXCEPTION 'gold_lots: a new lot starts unfrozen, before its first custody event' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER gold_lots_before_insert BEFORE INSERT ON gold_lots FOR EACH ROW EXECUTE FUNCTION gold_lots_before_insert();
--> statement-breakpoint
-- gold_lots_custody_guard: the lot's place, freeze, reference, status and owner are a cache. Each changes only with the
-- append-only row that explains it, written for this lot in this transaction (created_txid = pg_current_xact_id()).
-- While frozen (before or after) the status never becomes RELEASED / PLEDGED_OUT / FOR_SALE and the owner never changes.
CREATE FUNCTION gold_lots_custody_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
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
         SELECT 1 FROM custody_events WHERE lot_id = NEW.id AND created_txid = me AND kind = 'RELEASE_TO_CUSTOMER')) THEN
      RAISE EXCEPTION 'gold_lots: the status changes only with a lot change (or the hand-back to the customer) in the same transaction' USING ERRCODE = 'P0001';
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
CREATE TRIGGER gold_lots_custody_guard BEFORE UPDATE ON gold_lots FOR EACH ROW EXECUTE FUNCTION gold_lots_custody_guard();
--> statement-breakpoint
-- (D3) jewels_guard = 0017's rules + a jewel of a frozen lot is never released (hard block, plan §0).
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
-- (D4) custody_events: seq follows the lot's last event; the reference is the lot's; the from-side is where the lot
-- is; a frozen lot takes only VERIFICATION_WEIGH / AUDIT_WEIGH; a hand-over's receipt matches the hand-over (its
-- sides, its purpose, the receiver records it on another device); an audit weigh belongs to a started audit.
CREATE FUNCTION custody_events_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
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
    IF (NEW.from_kind, NEW.from_location_id, NEW.from_staff_id) IS DISTINCT FROM (h.from_kind, h.from_location_id, h.from_staff_id)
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
CREATE TRIGGER custody_events_before_insert BEFORE INSERT ON custody_events FOR EACH ROW EXECUTE FUNCTION custody_events_before_insert();
--> statement-breakpoint
-- (D5) custody_handovers: started from where the lot is, with its current reference; a frozen lot takes only a
-- VERIFICATION hand-over to the OH who designated it, and a VERIFICATION hand-over is only for a frozen lot.
CREATE FUNCTION custody_handovers_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  l gold_lots%ROWTYPE;
BEGIN
  SELECT * INTO l FROM gold_lots WHERE id = NEW.lot_id;
  IF NOT FOUND OR NEW.status::text <> 'PENDING_RECEIPT' THEN
    RAISE EXCEPTION 'custody_handovers: a hand-over starts PENDING_RECEIPT for an existing lot' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.reference_gross_mg <> l.reference_gross_mg OR NEW.reference_net_mg <> l.reference_net_mg THEN
    RAISE EXCEPTION 'custody_handovers: the reference must be the lot''s current reference' USING ERRCODE = 'P0001';
  END IF;
  IF NOT custody_from_matches(l, NEW.from_kind::text, NEW.from_location_id, NEW.from_staff_id) THEN
    RAISE EXCEPTION 'custody_handovers: lot % is not where this hand-over says it comes from', l.lot_no USING ERRCODE = 'P0001';
  END IF;
  IF l.frozen THEN
    IF NEW.purpose::text <> 'VERIFICATION' OR NOT EXISTS (
      SELECT 1 FROM gold_lot_freezes WHERE lot_id = l.id AND unfrozen_at IS NULL AND verification_designated_by = NEW.to_staff_id) THEN
      RAISE EXCEPTION 'custody_handovers: lot % is frozen; it moves only to the OH who designated its verification', l.lot_no USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.purpose::text = 'VERIFICATION' THEN
    RAISE EXCEPTION 'custody_handovers: only a frozen lot is handed over for verification' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.purpose::text = 'VERIFICATION' AND (NEW.to_kind::text <> 'STAFF' OR NOT custody_staff_has_role(NEW.to_staff_id, ARRAY['OH'])) THEN
    RAISE EXCEPTION 'custody_handovers: a verification hand-over goes to an OH' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER custody_handovers_before_insert BEFORE INSERT ON custody_handovers FOR EACH ROW EXECUTE FUNCTION custody_handovers_before_insert();
--> statement-breakpoint
-- Only PENDING_RECEIPT → RECEIVED / RECEIVED_FROZEN / CANCELLED, once; nothing else ever changes. A receipt names the
-- event written for it in this transaction by the receiver on their device; RECEIVED_FROZEN ⇔ that weighing froze it.
CREATE FUNCTION custody_handovers_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  e custody_events%ROWTYPE;
BEGIN
  IF OLD.status::text <> 'PENDING_RECEIPT' THEN
    RAISE EXCEPTION 'custody_handovers: a received or cancelled hand-over never changes' USING ERRCODE = 'P0001';
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'received_by' - 'received_device_id' - 'received_at' - 'receive_event_id' - 'cancelled_by' - 'cancelled_at' - 'cancel_reason' - 'version')
     <> (to_jsonb(OLD) - 'status' - 'received_by' - 'received_device_id' - 'received_at' - 'receive_event_id' - 'cancelled_by' - 'cancelled_at' - 'cancel_reason' - 'version') THEN
    RAISE EXCEPTION 'custody_handovers: only the receipt or the cancellation of a hand-over is recorded' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status::text IN ('RECEIVED', 'RECEIVED_FROZEN') THEN
    SELECT * INTO e FROM custody_events WHERE id = NEW.receive_event_id;
    IF e.handover_id IS DISTINCT FROM NEW.id OR e.created_txid <> pg_current_xact_id() OR e.recorded_by IS DISTINCT FROM NEW.received_by
       OR e.device_id IS DISTINCT FROM NEW.received_device_id THEN
      RAISE EXCEPTION 'custody_handovers: a receipt names the event its receiver recorded for it in the same transaction' USING ERRCODE = 'P0001';
    END IF;
    IF (NEW.status::text = 'RECEIVED_FROZEN') <> (NOT e.within_tolerance OR e.photo_mismatch) THEN
      RAISE EXCEPTION 'custody_handovers: RECEIVED_FROZEN is exactly a receipt whose weighing or photos did not match' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.status::text = 'PENDING_RECEIPT' AND NEW.version IS NOT DISTINCT FROM OLD.version THEN
    RAISE EXCEPTION 'custody_handovers: nothing to change' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER custody_handovers_guard BEFORE UPDATE ON custody_handovers FOR EACH ROW EXECUTE FUNCTION custody_handovers_guard();
--> statement-breakpoint
-- (D6) gold_lot_freezes: written in the same transaction as the weighing that caused it (the event must be this
-- transaction's and really out of tolerance / photo-flagged); then only the verification designation (an OH, once)
-- and the unfreeze (once, with an approved unfreeze request decided in the same transaction) change.
CREATE FUNCTION gold_lot_freezes_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  e custody_events%ROWTYPE;
BEGIN
  NEW.created_txid := pg_current_xact_id();
  IF NEW.unfrozen_at IS NOT NULL OR NEW.unfrozen_by_request_id IS NOT NULL OR NEW.verification_designated_by IS NOT NULL THEN
    RAISE EXCEPTION 'gold_lot_freezes: a freeze starts open and undesignated' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.event_id IS NOT NULL THEN
    SELECT * INTO e FROM custody_events WHERE id = NEW.event_id;
    IF e.lot_id IS DISTINCT FROM NEW.lot_id OR e.created_txid <> pg_current_xact_id() THEN
      RAISE EXCEPTION 'gold_lot_freezes: a lot freezes in the same transaction as the weighing that caused it' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.cause::text IN ('WEIGHT_MISMATCH', 'AUDIT_MISMATCH') AND e.within_tolerance AND NOT e.photo_mismatch THEN
      RAISE EXCEPTION 'gold_lot_freezes: this weighing was within tolerance' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.cause::text = 'WEIGHT_MISMATCH' AND NEW.difference_mg IS DISTINCT FROM e.difference_mg THEN
      RAISE EXCEPTION 'gold_lot_freezes: the difference must be the weighing''s' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.cause::text = 'PHOTO_MISMATCH' AND NOT e.photo_mismatch THEN
      RAISE EXCEPTION 'gold_lot_freezes: this weighing flagged no photo mismatch' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.cause::text = 'AUDIT_MISMATCH' AND e.audit_item_id IS DISTINCT FROM NEW.audit_item_id THEN
      RAISE EXCEPTION 'gold_lot_freezes: the audit item must be the weighing''s' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER gold_lot_freezes_before_insert BEFORE INSERT ON gold_lot_freezes FOR EACH ROW EXECUTE FUNCTION gold_lot_freezes_before_insert();
--> statement-breakpoint
CREATE FUNCTION gold_lot_freezes_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF (to_jsonb(NEW) - 'verification_designated_by' - 'verification_designated_at' - 'unfrozen_by_request_id' - 'unfrozen_at')
     <> (to_jsonb(OLD) - 'verification_designated_by' - 'verification_designated_at' - 'unfrozen_by_request_id' - 'unfrozen_at') THEN
    RAISE EXCEPTION 'gold_lot_freezes: a freeze never changes (only its verification designation and its unfreeze are recorded)' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.unfrozen_at IS NOT NULL THEN
    RAISE EXCEPTION 'gold_lot_freezes: this freeze was already lifted' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.verification_designated_by, NEW.verification_designated_at) IS DISTINCT FROM (OLD.verification_designated_by, OLD.verification_designated_at) THEN
    IF OLD.verification_designated_by IS NOT NULL OR NOT custody_staff_has_role(NEW.verification_designated_by, ARRAY['OH']) THEN
      RAISE EXCEPTION 'gold_lot_freezes: an OH designates the verification once' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF NEW.unfrozen_at IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM gold_lot_unfreeze_requests WHERE id = NEW.unfrozen_by_request_id AND freeze_id = NEW.id AND decision = 'APPROVE'
       AND decided_txid = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'gold_lot_freezes: a freeze is lifted only by its approved unfreeze request, in the same transaction' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER gold_lot_freezes_guard BEFORE UPDATE ON gold_lot_freezes FOR EACH ROW EXECUTE FUNCTION gold_lot_freezes_guard();
--> statement-breakpoint
-- (D7) Unfreeze requests: an OH proposes on an open freeze with a VERIFICATION_WEIGH of the lot made after the freeze;
-- a different person, an MD, decides once (decided_txid trigger-owned).
CREATE FUNCTION gold_lot_unfreeze_requests_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  f gold_lot_freezes%ROWTYPE;
BEGIN
  NEW.created_txid := pg_current_xact_id();
  NEW.decided_txid := NULL;
  IF NEW.decision IS NOT NULL OR NEW.decided_by IS NOT NULL THEN
    RAISE EXCEPTION 'gold_lot_unfreeze_requests: a request starts undecided' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO f FROM gold_lot_freezes WHERE id = NEW.freeze_id;
  IF NOT FOUND OR f.unfrozen_at IS NOT NULL THEN
    RAISE EXCEPTION 'gold_lot_unfreeze_requests: this lot is not frozen' USING ERRCODE = 'P0001';
  END IF;
  IF NOT custody_staff_has_role(NEW.proposed_by, ARRAY['OH']) THEN
    RAISE EXCEPTION 'gold_lot_unfreeze_requests: an OH proposes an unfreeze' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM custody_events WHERE id = NEW.verification_event_id AND lot_id = f.lot_id AND kind = 'VERIFICATION_WEIGH'
                   AND created_at >= f.raised_at) THEN
    RAISE EXCEPTION 'gold_lot_unfreeze_requests: weigh the lot for verification after the freeze first' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER gold_lot_unfreeze_requests_before_insert BEFORE INSERT ON gold_lot_unfreeze_requests FOR EACH ROW EXECUTE FUNCTION gold_lot_unfreeze_requests_before_insert();
--> statement-breakpoint
CREATE FUNCTION gold_lot_unfreeze_requests_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.decision IS NOT NULL THEN
    RAISE EXCEPTION 'gold_lot_unfreeze_requests: this request was already decided' USING ERRCODE = 'P0001';
  END IF;
  IF (to_jsonb(NEW) - 'decided_by' - 'decision' - 'decided_at' - 'decision_note' - 'decided_txid')
     <> (to_jsonb(OLD) - 'decided_by' - 'decision' - 'decided_at' - 'decision_note' - 'decided_txid') OR NEW.decision IS NULL THEN
    RAISE EXCEPTION 'gold_lot_unfreeze_requests: only the decision is recorded, once' USING ERRCODE = 'P0001';
  END IF;
  IF NOT custody_staff_has_role(NEW.decided_by, ARRAY['MD']) THEN
    RAISE EXCEPTION 'gold_lot_unfreeze_requests: an MD decides an unfreeze' USING ERRCODE = 'P0001';
  END IF;
  NEW.decided_txid := pg_current_xact_id();
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER gold_lot_unfreeze_requests_guard BEFORE UPDATE ON gold_lot_unfreeze_requests FOR EACH ROW EXECUTE FUNCTION gold_lot_unfreeze_requests_guard();
--> statement-breakpoint
-- (D8) Lot changes: "before" is the lot as it is; a REFERENCE_CORRECTION is the approved unfreeze's proposal, decided
-- in this transaction, recorded by its proposer and confirmed by its MD (two people).
CREATE FUNCTION gold_lot_changes_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  l gold_lots%ROWTYPE;
  r gold_lot_unfreeze_requests%ROWTYPE;
BEGIN
  NEW.created_txid := pg_current_xact_id();
  SELECT * INTO l FROM gold_lots WHERE id = NEW.lot_id;
  IF (NEW.reference_gross_before_mg IS NOT NULL AND (NEW.reference_gross_before_mg, NEW.reference_net_before_mg) IS DISTINCT FROM (l.reference_gross_mg, l.reference_net_mg))
     OR (NEW.status_before IS NOT NULL AND NEW.status_before IS DISTINCT FROM l.status)
     OR (NEW.owner_kind_before IS NOT NULL AND NEW.owner_kind_before IS DISTINCT FROM l.owner_kind) THEN
    RAISE EXCEPTION 'gold_lot_changes: "before" must be the lot as it is now' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.kind::text = 'REFERENCE_CORRECTION' THEN
    SELECT q.* INTO r FROM gold_lot_unfreeze_requests q JOIN gold_lot_freezes f ON f.id = q.freeze_id
     WHERE q.id = NEW.unfreeze_request_id AND f.lot_id = NEW.lot_id;
    IF NOT FOUND OR r.decision IS DISTINCT FROM 'APPROVE' OR r.decided_txid IS DISTINCT FROM pg_current_xact_id()
       OR r.proposed_reference_gross_mg IS NULL OR (NEW.reference_gross_after_mg, NEW.reference_net_after_mg, NEW.reference_photo_keys_after)
         IS DISTINCT FROM (r.proposed_reference_gross_mg, r.proposed_reference_net_mg, r.proposed_reference_photo_keys)
       OR NEW.recorded_by IS DISTINCT FROM r.proposed_by OR NEW.confirmed_by IS DISTINCT FROM r.decided_by THEN
      RAISE EXCEPTION 'gold_lot_changes: a reference correction is the approved unfreeze''s proposal (OH records, the MD confirms)' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER gold_lot_changes_before_insert BEFORE INSERT ON gold_lot_changes FOR EACH ROW EXECUTE FUNCTION gold_lot_changes_before_insert();
--> statement-breakpoint
-- (D9) Locker audits: the plan never changes after creation; started / countersigned / completed / cancelled once, in
-- order; the revealed seed must hash to the committed seed_hash; a completed audit has every lot recorded and countersigned.
CREATE FUNCTION locker_audits_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  set_once text;
BEGIN
  IF OLD.status::text IN ('COMPLETED', 'CANCELLED') THEN
    RAISE EXCEPTION 'locker_audits: a completed or cancelled audit never changes' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.ref, NEW.branch_id, NEW.period_key, NEW.sample_rule, NEW.seed_hash, NEW.lots_in_scope, NEW.sample_size, NEW.window_from, NEW.window_to, NEW.due_at, NEW.created_at)
     IS DISTINCT FROM (OLD.ref, OLD.branch_id, OLD.period_key, OLD.sample_rule, OLD.seed_hash, OLD.lots_in_scope, OLD.sample_size, OLD.window_from, OLD.window_to, OLD.due_at, OLD.created_at) THEN
    RAISE EXCEPTION 'locker_audits: an audit''s plan (branch, period, sample, seed hash, window) never changes' USING ERRCODE = 'P0001';
  END IF;
  FOREACH set_once IN ARRAY ARRAY['started_by', 'started_at', 'started_device_id', 'second_person_id', 'second_person_device_id', 'countersigned_at', 'completed_at', 'seed', 'cancelled_by', 'cancelled_at', 'cancel_reason'] LOOP
    IF to_jsonb(OLD)->set_once <> 'null'::jsonb AND to_jsonb(NEW)->set_once IS DISTINCT FROM to_jsonb(OLD)->set_once THEN
      RAISE EXCEPTION 'locker_audits: % is recorded once', set_once USING ERRCODE = 'P0001';
    END IF;
  END LOOP;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status::text = 'SCHEDULED' AND NEW.status::text IN ('IN_PROGRESS', 'CANCELLED'))
    OR (OLD.status::text = 'IN_PROGRESS' AND NEW.status::text IN ('AWAITING_COUNTERSIGN', 'CANCELLED'))
    OR (OLD.status::text = 'AWAITING_COUNTERSIGN' AND NEW.status::text IN ('COMPLETED', 'CANCELLED'))) THEN
    RAISE EXCEPTION 'locker_audits: an audit goes scheduled → in progress → awaiting countersign → completed (or cancelled)' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.seed IS NOT NULL AND encode(sha256(convert_to(NEW.seed, 'UTF8')), 'hex') <> NEW.seed_hash THEN
    RAISE EXCEPTION 'locker_audits: the revealed seed does not match the committed seed hash' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.second_person_id IS NOT NULL AND OLD.second_person_id IS NULL AND NOT custody_staff_has_role(NEW.second_person_id, ARRAY['OH', 'COMPLIANCE']) THEN
    RAISE EXCEPTION 'locker_audits: the second person is an OH or Compliance' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status::text = 'AWAITING_COUNTERSIGN' AND OLD.status::text <> 'AWAITING_COUNTERSIGN'
     AND EXISTS (SELECT 1 FROM locker_audit_items WHERE audit_id = NEW.id AND result IS NULL) THEN
    RAISE EXCEPTION 'locker_audits: weigh every sampled lot (or mark it missing) first' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status::text = 'COMPLETED' AND EXISTS (SELECT 1 FROM locker_audit_items WHERE audit_id = NEW.id AND (result IS NULL OR countersigned_by IS NULL)) THEN
    RAISE EXCEPTION 'locker_audits: every sampled lot is recorded and countersigned before the audit completes' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER locker_audits_guard BEFORE UPDATE ON locker_audits FOR EACH ROW EXECUTE FUNCTION locker_audits_guard();
--> statement-breakpoint
-- Items are inserted while the audit is SCHEDULED, for lots in a LOCKER of the audit's branch (where they are). Result,
-- event and note are recorded once by the auditor during the audit (MATCH ⇔ that audit weigh matched); the countersign
-- once, by someone who is not the auditor.
CREATE FUNCTION locker_audit_items_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  a locker_audits%ROWTYPE;
  e custody_events%ROWTYPE;
BEGIN
  SELECT * INTO a FROM locker_audits WHERE id = NEW.audit_id;
  IF TG_OP = 'INSERT' THEN
    IF a.status::text <> 'SCHEDULED' OR NEW.result IS NOT NULL OR NEW.countersigned_by IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM gold_lots g JOIN custody_locations c ON c.id = g.location_id
       WHERE g.id = NEW.lot_id AND g.location_id = NEW.location_id AND c.kind = 'LOCKER' AND c.branch_id = a.branch_id) THEN
      RAISE EXCEPTION 'locker_audit_items: the sample is drawn when the audit is created, from lots in the branch''s lockers' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.audit_id, NEW.lot_id, NEW.location_id, NEW.created_at) IS DISTINCT FROM (OLD.audit_id, OLD.lot_id, OLD.location_id, OLD.created_at) THEN
    RAISE EXCEPTION 'locker_audit_items: a sampled lot never changes' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.result, NEW.event_id, NEW.note, NEW.recorded_by, NEW.recorded_at) IS DISTINCT FROM (OLD.result, OLD.event_id, OLD.note, OLD.recorded_by, OLD.recorded_at) THEN
    IF OLD.result IS NOT NULL OR a.status::text <> 'IN_PROGRESS' OR NEW.recorded_by IS DISTINCT FROM a.started_by THEN
      RAISE EXCEPTION 'locker_audit_items: the auditor records each lot once, during the audit' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.event_id IS NOT NULL THEN
      SELECT * INTO e FROM custody_events WHERE id = NEW.event_id;
      IF e.audit_item_id IS DISTINCT FROM NEW.id OR e.kind::text <> 'AUDIT_WEIGH' OR e.created_txid <> pg_current_xact_id()
         OR (NEW.result::text = 'MATCH') <> (e.within_tolerance AND NOT e.photo_mismatch) THEN
        RAISE EXCEPTION 'locker_audit_items: the result is this lot''s audit weigh, recorded in the same transaction' USING ERRCODE = 'P0001';
      END IF;
    END IF;
  END IF;
  IF (NEW.countersigned_by, NEW.countersigned_at) IS DISTINCT FROM (OLD.countersigned_by, OLD.countersigned_at) THEN
    IF OLD.countersigned_by IS NOT NULL OR NEW.countersigned_by IS NOT DISTINCT FROM a.started_by
       OR NOT custody_staff_has_role(NEW.countersigned_by, ARRAY['OH', 'COMPLIANCE']) THEN
      RAISE EXCEPTION 'locker_audit_items: a second person (OH or Compliance, not the auditor) countersigns once' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER locker_audit_items_guard BEFORE INSERT OR UPDATE ON locker_audit_items FOR EACH ROW EXECUTE FUNCTION locker_audit_items_guard();
--> statement-breakpoint
-- (D10) Q14 opening registrations: only for an imported, open gold loan without a lot; decided once by another person
-- on another device; a confirmation names the lot it made in this transaction (OPENING event, same reference).
CREATE FUNCTION gold_lot_openings_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text <> 'PENDING_CONFIRMATION' OR NOT EXISTS (
      SELECT 1 FROM loans WHERE id = NEW.loan_id AND source = 'IMPORT' AND type = 'GOLD' AND status = 'OPEN' AND gold_lot_id IS NULL) THEN
      RAISE EXCEPTION 'gold_lot_openings: an opening lot is registered only for an imported open gold loan with no lot' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status::text <> 'PENDING_CONFIRMATION' THEN
    RAISE EXCEPTION 'gold_lot_openings: a decided registration never changes' USING ERRCODE = 'P0001';
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'decided_by' - 'decided_device_id' - 'decided_at' - 'decision_note' - 'lot_id' - 'version')
     <> (to_jsonb(OLD) - 'status' - 'decided_by' - 'decided_device_id' - 'decided_at' - 'decision_note' - 'lot_id' - 'version') THEN
    RAISE EXCEPTION 'gold_lot_openings: only the decision is recorded' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status::text = 'CONFIRMED' AND NOT EXISTS (
    SELECT 1 FROM gold_lots g JOIN custody_events e ON e.lot_id = g.id AND e.seq = 1
     WHERE g.id = NEW.lot_id AND e.kind = 'OPENING' AND e.created_txid = pg_current_xact_id()
       AND g.reference_gross_mg = NEW.gross_mg AND g.reference_net_mg = NEW.net_mg) THEN
    RAISE EXCEPTION 'gold_lot_openings: a confirmation names the lot made from it (OPENING event) in the same transaction' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER gold_lot_openings_guard BEFORE INSERT OR UPDATE ON gold_lot_openings FOR EACH ROW EXECUTE FUNCTION gold_lot_openings_guard();
--> statement-breakpoint
CREATE FUNCTION gold_lot_opening_lines_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM gold_lot_openings WHERE id = NEW.opening_id AND status = 'PENDING_CONFIRMATION') THEN
    RAISE EXCEPTION 'gold_lot_opening_lines: lines are added to a registration waiting for confirmation' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER gold_lot_opening_lines_before_insert BEFORE INSERT ON gold_lot_opening_lines FOR EACH ROW EXECUTE FUNCTION gold_lot_opening_lines_before_insert();
--> statement-breakpoint
-- At commit: a registration's lines add up to its gross, net and jewel count.
CREATE FUNCTION gold_lot_openings_lines_add_up() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  o gold_lot_openings%ROWTYPE;
  g bigint;
  n bigint;
  j bigint;
BEGIN
  SELECT * INTO o FROM gold_lot_openings WHERE id = COALESCE(to_jsonb(NEW)->>'opening_id', to_jsonb(NEW)->>'id')::uuid;
  SELECT COALESCE(sum(gross_mg), 0), COALESCE(sum(net_mg), 0), COALESCE(sum(jewel_count), 0) INTO g, n, j FROM gold_lot_opening_lines WHERE opening_id = o.id;
  IF g <> o.gross_mg OR n <> o.net_mg OR j <> o.jewel_count THEN
    RAISE EXCEPTION 'gold_lot_openings: the purity lines must add up to the registered gross, net and jewel count' USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER gold_lot_openings_lines_add_up AFTER INSERT ON gold_lot_openings
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION gold_lot_openings_lines_add_up();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER gold_lot_opening_lines_add_up AFTER INSERT ON gold_lot_opening_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION gold_lot_openings_lines_add_up();
--> statement-breakpoint
-- (D11) Insurance policies: an edit is withdraw + a new row; the file is attached once.
CREATE FUNCTION insurance_policies_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.status::text = 'WITHDRAWN' THEN
    RAISE EXCEPTION 'insurance_policies: a withdrawn policy never changes' USING ERRCODE = 'P0001';
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'withdrawn_by' - 'withdrawn_at' - 'withdraw_reason' - 'file_key' - 'version')
     <> (to_jsonb(OLD) - 'status' - 'withdrawn_by' - 'withdrawn_at' - 'withdraw_reason' - 'file_key' - 'version')
     OR (OLD.file_key IS NOT NULL AND NEW.file_key IS DISTINCT FROM OLD.file_key) THEN
    RAISE EXCEPTION 'insurance_policies: withdraw the policy and save a new one to change it' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER insurance_policies_guard BEFORE UPDATE ON insurance_policies FOR EACH ROW EXECUTE FUNCTION insurance_policies_guard();
--> statement-breakpoint
-- (D12) loans.gold_lot_id: set (on insert or from NULL) only with the lot's INTAKE / OPENING event in the same
-- transaction; re-pointed (3b renewal: a new loan on an existing lot, or a change of lot) only with a RENEWAL_REPOINT
-- lot change naming this loan in the same transaction; never cleared. Deferred: booking writes the INTAKE after the loan.
CREATE FUNCTION loans_gold_lot_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  me xid8 := pg_current_xact_id();
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.gold_lot_id IS NOT DISTINCT FROM OLD.gold_lot_id THEN
    RETURN NULL;
  END IF;
  IF NEW.gold_lot_id IS NULL THEN
    IF TG_OP = 'UPDATE' THEN
      RAISE EXCEPTION 'loans: a loan''s gold lot is never removed' USING ERRCODE = 'P0001';
    END IF;
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM gold_lot_changes WHERE lot_id = NEW.gold_lot_id AND kind = 'RENEWAL_REPOINT' AND loan_to_id = NEW.id AND created_txid = me) THEN
    RETURN NULL;
  END IF;
  IF (TG_OP = 'INSERT' OR OLD.gold_lot_id IS NULL)
     AND EXISTS (SELECT 1 FROM custody_events WHERE lot_id = NEW.gold_lot_id AND kind IN ('INTAKE', 'OPENING') AND created_txid = me) THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'loans: a loan''s gold lot is set with its INTAKE / OPENING event, or re-pointed by a renewal, in the same transaction' USING ERRCODE = 'P0001';
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER loans_gold_lot_guard AFTER INSERT OR UPDATE OF gold_lot_id ON loans
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION loans_gold_lot_guard();
--> statement-breakpoint
-- (E) "Every gram traceable": at commit, every lot touched (inserted, moved, frozen or unfrozen, or given an event) has
-- seq 1 of kind INTAKE / OPENING / COLLECTION, last_event_seq = its last event, its place = the to-side of that event,
-- and frozen ⇔ an open freeze. custodyConsistencyViolations (@mmgc/custody) runs the same rules as a query.
CREATE FUNCTION custody_assert_lot_consistent(p_lot uuid) RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  l gold_lots%ROWTYPE;
  first_kind text;
  e custody_events%ROWTYPE;
  loc_kind text;
  ok boolean;
BEGIN
  SELECT * INTO l FROM gold_lots WHERE id = p_lot;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT kind::text INTO first_kind FROM custody_events WHERE lot_id = p_lot AND seq = 1;
  IF first_kind IS NULL OR first_kind NOT IN ('INTAKE', 'OPENING', 'COLLECTION') THEN
    RAISE EXCEPTION 'custody: lot % has no INTAKE / OPENING / COLLECTION event (every gram traceable from the first gram)', l.lot_no USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO e FROM custody_events WHERE lot_id = p_lot ORDER BY seq DESC LIMIT 1;
  IF e.seq <> l.last_event_seq THEN
    RAISE EXCEPTION 'custody: lot % says its last event is %, but it is %', l.lot_no, l.last_event_seq, e.seq USING ERRCODE = 'P0001';
  END IF;
  ok := CASE e.to_kind::text
    WHEN 'LOCATION' THEN l.location::text = (SELECT kind::text FROM custody_locations WHERE id = e.to_location_id)
                     AND l.location_id = e.to_location_id AND l.holder_staff_id IS NOT DISTINCT FROM e.to_staff_id
    WHEN 'STAFF' THEN l.location::text = 'STAFF' AND l.location_id IS NULL AND l.holder_staff_id = e.to_staff_id
    ELSE l.location::text = e.to_kind::text AND l.location_id IS NULL AND l.holder_staff_id IS NULL
  END;
  IF NOT ok THEN
    RAISE EXCEPTION 'custody: lot % is not where its last event put it', l.lot_no USING ERRCODE = 'P0001';
  END IF;
  IF l.frozen <> EXISTS (SELECT 1 FROM gold_lot_freezes WHERE lot_id = p_lot AND unfrozen_at IS NULL) THEN
    RAISE EXCEPTION 'custody: lot %''s frozen flag does not match its freezes', l.lot_no USING ERRCODE = 'P0001';
  END IF;
END
$$;
--> statement-breakpoint
CREATE FUNCTION custody_consistent_trigger() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM custody_assert_lot_consistent(COALESCE(to_jsonb(NEW)->>'lot_id', to_jsonb(NEW)->>'id')::uuid);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER gold_lots_consistent AFTER INSERT OR UPDATE ON gold_lots
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION custody_consistent_trigger();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER custody_events_consistent AFTER INSERT ON custody_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION custody_consistent_trigger();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER gold_lot_freezes_consistent AFTER INSERT OR UPDATE ON gold_lot_freezes
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION custody_consistent_trigger();
