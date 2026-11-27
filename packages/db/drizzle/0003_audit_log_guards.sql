CREATE SEQUENCE IF NOT EXISTS audit_chain_seq;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_row_digest(
  p_prev text, p_at timestamptz, p_actor uuid, p_action text, p_entity_type text,
  p_entity_id text, p_before jsonb, p_after jsonb, p_reason text
) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT encode(digest(concat_ws('|',
    coalesce(p_prev, ''),
    to_char(p_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'),
    coalesce(p_actor::text, ''),
    p_action,
    p_entity_type,
    coalesce(p_entity_id, ''),
    coalesce(p_before::text, ''),
    coalesce(p_after::text, ''),
    coalesce(p_reason, '')
  ), 'sha256'), 'hex')
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_log_chain() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  last_hash text;
BEGIN
  -- Serialise writers so the chain has exactly one order.
  PERFORM pg_advisory_xact_lock(727360001);
  SELECT hash INTO last_hash FROM audit_log ORDER BY seq DESC LIMIT 1;
  NEW.seq := nextval('audit_chain_seq');
  NEW.at := coalesce(NEW.at, now());
  NEW.prev_hash := last_hash;
  NEW.hash := audit_row_digest(last_hash, NEW.at, NEW.actor_staff_id, NEW.action, NEW.entity_type,
                               NEW.entity_id, NEW.before, NEW.after, NEW.reason);
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER audit_log_chain BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_chain();
--> statement-breakpoint
CREATE TRIGGER audit_log_no_change BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION audit_verify() RETURNS bigint LANGUAGE plpgsql STABLE AS $$
DECLARE
  r record;
  expected_prev text := NULL;
BEGIN
  FOR r IN SELECT * FROM audit_log ORDER BY seq LOOP
    IF r.prev_hash IS DISTINCT FROM expected_prev
       OR r.hash <> audit_row_digest(r.prev_hash, r.at, r.actor_staff_id, r.action, r.entity_type,
                                     r.entity_id, r.before, r.after, r.reason) THEN
      RETURN r.seq;
    END IF;
    expected_prev := r.hash;
  END LOOP;
  RETURN NULL;
END
$$;
