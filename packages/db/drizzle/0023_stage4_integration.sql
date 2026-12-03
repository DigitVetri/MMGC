-- Stage 4 · E integration (contract amendment, controller-approved item N2 from b-rereview.md / b-lockers-report §13):
-- the DB backstop for "a weighed surprise-audit result is at the audit's branch". Until now only the service
-- (audits.ts auditPlace) refused an AUDIT_WEIGH for a lot outside the audit's branch; the guard checked the branch for
-- MISSING and MOVED only. Each line below replaces locker_audit_items_guard() (0022's body, unchanged) with one added
-- rule: when event_id is set (MATCH / MISMATCH), the event's to-location is a COUNTER / LOCKER of the audit's branch.
-- No table, column or grant changes.
CREATE OR REPLACE FUNCTION locker_audit_items_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  a locker_audits%ROWTYPE;
  e custody_events%ROWTYPE;
  m custody_events%ROWTYPE;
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
  IF (NEW.result, NEW.event_id, NEW.moved_event_id, NEW.note, NEW.recorded_by, NEW.recorded_at)
     IS DISTINCT FROM (OLD.result, OLD.event_id, OLD.moved_event_id, OLD.note, OLD.recorded_by, OLD.recorded_at) THEN
    IF OLD.result IS NOT NULL OR a.status::text <> 'IN_PROGRESS' OR NEW.recorded_by IS DISTINCT FROM a.started_by THEN
      RAISE EXCEPTION 'locker_audit_items: the auditor records each lot once, during the audit' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.event_id IS NOT NULL THEN
      SELECT * INTO e FROM custody_events WHERE id = NEW.event_id;
      IF e.audit_item_id IS DISTINCT FROM NEW.id OR e.kind::text <> 'AUDIT_WEIGH' OR e.created_txid <> pg_current_xact_id()
         OR (NEW.result::text = 'MATCH') <> (e.within_tolerance AND NOT e.photo_mismatch) THEN
        RAISE EXCEPTION 'locker_audit_items: the result is this lot''s audit weigh, recorded in the same transaction' USING ERRCODE = 'P0001';
      END IF;
      -- N2 (integration 0023): a weighed result (MATCH / MISMATCH) is a weighing at a counter or locker of the audit's branch.
      IF NOT EXISTS (SELECT 1 FROM custody_locations c WHERE c.id = e.to_location_id AND c.branch_id = a.branch_id AND c.kind::text IN ('COUNTER', 'LOCKER')) THEN
        RAISE EXCEPTION 'locker_audit_items: audit weigh outside the audit''s branch; record a lot that left it as MOVED' USING ERRCODE = 'P0001';
      END IF;
    END IF;
    -- MOVED (decision 1 Dec): the lot's last custody event, and it left the counters / lockers of the audit's branch.
    IF NEW.moved_event_id IS NOT NULL THEN
      SELECT * INTO m FROM custody_events WHERE id = NEW.moved_event_id;
      IF m.lot_id IS DISTINCT FROM NEW.lot_id
         OR m.seq IS DISTINCT FROM (SELECT g.last_event_seq FROM gold_lots g WHERE g.id = NEW.lot_id)
         OR EXISTS (SELECT 1 FROM gold_lots g JOIN custody_locations c ON c.id = g.location_id
                     WHERE g.id = NEW.lot_id AND c.branch_id = a.branch_id AND c.kind::text IN ('COUNTER', 'LOCKER')) THEN
        RAISE EXCEPTION 'locker_audit_items: MOVED names the lot''s last custody event, which took it out of this branch''s counters and lockers' USING ERRCODE = 'P0001';
      END IF;
    END IF;
    -- "Not found" (MISSING) is for a lot whose record puts it here (a counter / locker of the audit's branch): a lot the
    -- record shows elsewhere is MOVED, and must never be frozen as AUDIT_MISSING (contracts review of the amendment).
    IF NEW.result::text = 'MISSING' AND NOT EXISTS (
      SELECT 1 FROM gold_lots g JOIN custody_locations c ON c.id = g.location_id
       WHERE g.id = NEW.lot_id AND c.branch_id = a.branch_id AND c.kind::text IN ('COUNTER', 'LOCKER')) THEN
      RAISE EXCEPTION 'locker_audit_items: "Not found" is for a lot whose record puts it at this branch''s counters or lockers; record a lot that left them as MOVED' USING ERRCODE = 'P0001';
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
-- Final review minor 4 (fixer, 3 Dec): the DB backstop for "a mismatch always freezes". custody_assert_lot_consistent()
-- (0021, the deferred "every gram traceable" check) is replaced with its 0021 body plus one rule: a custody event of this
-- transaction that is out of tolerance or photo-flagged leaves its lot frozen at commit. Guards Stage 3b / 5 / 7 writers.
-- No table, column or grant changes.
CREATE OR REPLACE FUNCTION custody_assert_lot_consistent(p_lot uuid) RETURNS void LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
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
  -- Final review minor 4: "a mismatch always freezes" — a weighing of this transaction beyond its tolerance (either
  -- sign) or with a photo-mismatch note leaves the lot frozen (by this weighing's freeze, or one already open).
  IF NOT l.frozen AND EXISTS (SELECT 1 FROM custody_events WHERE lot_id = p_lot AND created_txid = pg_current_xact_id()
                                AND (NOT within_tolerance OR photo_mismatch)) THEN
    RAISE EXCEPTION 'custody: lot % was weighed out of tolerance (or its photos did not match) but is not frozen', l.lot_no USING ERRCODE = 'P0001';
  END IF;
END
$$;
