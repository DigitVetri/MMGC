-- Stage 4 · B (product decision 1 Dec): a sampled lot that is no longer at a counter / locker of the audit's branch is
-- recorded MOVED — no freeze; the item names the custody event that put the lot where it now is (its last event: ids
-- only). "Not found" (MISSING) stays for a lot whose record says it is here but is not — the guard now enforces both
-- sides: MOVED only for a lot outside the branch's counters / lockers, MISSING only for one inside. MOVED counts as recorded.
-- The CHECK compares result::text: the new enum value may not be used in the transaction that adds it.
ALTER TYPE "public"."audit_item_result" ADD VALUE 'MOVED';--> statement-breakpoint
ALTER TABLE "locker_audit_items" ADD COLUMN "moved_event_id" uuid;--> statement-breakpoint
ALTER TABLE "locker_audit_items" ADD CONSTRAINT "locker_audit_items_moved_event_id_custody_events_id_fk" FOREIGN KEY ("moved_event_id") REFERENCES "public"."custody_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "locker_audit_items" ADD CONSTRAINT "locker_audit_items_moved" CHECK (("locker_audit_items"."result"::text = 'MOVED') = ("locker_audit_items"."moved_event_id" IS NOT NULL));--> statement-breakpoint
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
