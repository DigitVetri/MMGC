-- Stage 3b contracts, 2 Dec 2026: the rules the servicing engine's money review made required (TBC with MMGC, NO
-- default — s3b-engine-report.md "Money review fixes (2 Dec)"), held in the database as well as the services.
-- (E1) I-2 scheme field partMonthAfterByDays: no new loan (native gold, renewal) and no imported-loan assignment under a
--      scheme version that counts a part month as ONE month at the monthly rate on every settlement without it.
--      Loans already under such a version are unchanged (the engine refuses only a loan that needs the rule).
-- (E2) The event payloads carry the setting in force when they were written: correctionInterest on every
--      OPENING_CORRECTION adjustment (servicing.openingCorrection, I-3) and renewalDayInterest on RENEWAL IN
--      (servicing.renewal.renewalDayInterest, M-3) — the domain schemas (servicing-events.ts) require exactly this.

-- (E1) Mirrors the domain's missingSchemeRules / needsPartMonthAfterByDays (scheme-v2.ts).
CREATE FUNCTION scheme_config_missing_engine_rule(cfg jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT cfg IS NOT NULL
     AND cfg->>'schemaVersion' = '2'
     AND jsonb_typeof(cfg->'partMonthAsFull') = 'object'
     AND cfg->>'partMonthCharge' = 'ONE_MONTH_AT_MONTHLY_RATE'
     AND cfg->>'partMonthAppliesOn' = 'ANY_SETTLEMENT'
     AND COALESCE(cfg->>'partMonthAfterByDays', '') NOT IN ('MONTH_COSTS_ONE_MONTH', 'DAYS_KEPT_PLUS_MONTHLY_SHARE')
$$;
--> statement-breakpoint
CREATE FUNCTION loans_scheme_engine_rules() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  cfg jsonb;
BEGIN
  IF NEW.type <> 'GOLD' OR NEW.scheme_id IS NULL OR NEW.scheme_version IS NULL THEN
    RETURN NEW;
  END IF;
  -- Only when the loan gets its scheme (a new loan, or an imported loan's one assignment): never re-checks a loan
  -- already under a version.
  IF TG_OP = 'UPDATE' AND NEW.scheme_id IS NOT DISTINCT FROM OLD.scheme_id AND NEW.scheme_version IS NOT DISTINCT FROM OLD.scheme_version THEN
    RETURN NEW;
  END IF;
  SELECT config INTO cfg FROM scheme_versions WHERE scheme_id = NEW.scheme_id AND version = NEW.scheme_version;
  IF scheme_config_missing_engine_rule(cfg) THEN
    RAISE EXCEPTION 'loans: this scheme version is missing a rule MMGC still has to confirm (how the rest of a part month is charged after some of its days were charged by day); an MD must choose it and save the scheme again'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER loans_scheme_engine_rules BEFORE INSERT OR UPDATE OF scheme_id, scheme_version ON loans
  FOR EACH ROW EXECUTE FUNCTION loans_scheme_engine_rules();
--> statement-breakpoint
-- (E2) The payload's copy of the setting: present, one of the engine's values where it applies, JSON null elsewhere.
CREATE FUNCTION loan_events_engine_rules() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  p jsonb := NEW.payload;
  needs boolean;
BEGIN
  CASE NEW.kind::text
    WHEN 'RENEWAL' THEN
      needs := p->>'direction' = 'IN';
      IF needs AND COALESCE(p->>'renewalDayInterest', '') NOT IN ('OLD_LOAN_ONLY', 'BOTH_LOANS') THEN
        RAISE EXCEPTION 'loan_events: a renewed loan (RENEWAL IN) records whether the renewal day is charged on the old loan only or on both (setting servicing.renewal.renewalDayInterest)'
          USING ERRCODE = 'P0001';
      END IF;
      IF NOT needs AND jsonb_typeof(p->'renewalDayInterest') IS DISTINCT FROM 'null' THEN
        RAISE EXCEPTION 'loan_events: only a renewed loan (RENEWAL IN) records the renewal-day rule; the old loan''s RENEWAL OUT has null' USING ERRCODE = 'P0001';
      END IF;
    WHEN 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT' THEN
      needs := p->>'reason' = 'OPENING_CORRECTION';
      IF needs AND COALESCE(p->>'correctionInterest', '') NOT IN ('CATCH_UP_DUE_ON_CORRECTION_DATE', 'REDERIVED_FROM_IMPORT') THEN
        RAISE EXCEPTION 'loan_events: an opening-balance correction records how interest on the corrected amount is charged (setting servicing.openingCorrection)'
          USING ERRCODE = 'P0001';
      END IF;
      IF NOT needs AND jsonb_typeof(p->'correctionInterest') IS DISTINCT FROM 'null' THEN
        RAISE EXCEPTION 'loan_events: only an opening-balance correction records the correction-interest rule; other adjustments have null' USING ERRCODE = 'P0001';
      END IF;
    ELSE
      NULL;
  END CASE;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER loan_events_engine_rules BEFORE INSERT ON loan_events FOR EACH ROW EXECUTE FUNCTION loan_events_engine_rules();
