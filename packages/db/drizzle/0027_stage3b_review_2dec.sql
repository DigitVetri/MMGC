-- Stage 3b contracts, 2 Dec 2026 — re-check of the 2 Dec changes (s3b-contracts-2dec-review.md) + product owner.
-- (R1) Review C1: partMonthAfterByDays (I-2) is required for EVERY scheme that charges a part month as exactly one month
--      at the monthly rate — on any settlement or only at closing (under CLOSING_ONLY each payment before the closing
--      charges its part month by days, and the closing then counts it as one month). Mirrors the domain's widened
--      needsPartMonthAfterByDays; 0026's trigger keeps calling this function.
-- (R2) Product owner (2 Dec): request type OPENING_CORRECTION with a PLACEHOLDER chain (raise: Accounts or an MD;
--      approve: an MD other than the raiser) — awaiting MMGC's answer (client sheet Stage 3 Q46).
-- (R3) Review m6: the copied value is the approved one. A RENEWAL IN names the COMPLETED LOAN_RENEWAL request of the loan it
--      renews and repeats its renewalDayInterest; an OPENING_CORRECTION adjustment names a COMPLETED OPENING_CORRECTION
--      request of its loan and repeats its correctionInterest.

-- (R1)
CREATE OR REPLACE FUNCTION scheme_config_missing_engine_rule(cfg jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
  SELECT cfg IS NOT NULL
     AND cfg->>'schemaVersion' = '2'
     AND jsonb_typeof(cfg->'partMonthAsFull') = 'object'
     AND cfg->>'partMonthCharge' = 'ONE_MONTH_AT_MONTHLY_RATE'
     AND COALESCE(cfg->>'partMonthAfterByDays', '') NOT IN ('MONTH_COSTS_ONE_MONTH', 'DAYS_KEPT_PLUS_MONTHLY_SHARE')
$$;
--> statement-breakpoint
-- (R2) = domain DEFAULT_STAGE3B_CHAINS.OPENING_CORRECTION (tested equal).
INSERT INTO request_types (code) VALUES ('OPENING_CORRECTION');
--> statement-breakpoint
INSERT INTO approval_chain_versions (request_type, version, definition, note) VALUES
  ('OPENING_CORRECTION', 1, '{"schemaVersion":1,"steps":[{"code":"MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":null,"differentFrom":["RAISER","APPRAISER_OF_RECORD"]}]}'::jsonb,
   'Placeholder chain (product owner, 2 Dec 2026) until MMGC answers who approves an opening-balance correction (client sheet Stage 3 Q46). An MD may change it.');
--> statement-breakpoint
-- (R3) Replaces 0026's function (same trigger): the presence checks as before, plus the link to the approved request.
CREATE OR REPLACE FUNCTION loan_events_engine_rules() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  p jsonb := NEW.payload;
  needs boolean;
  renewed_from uuid;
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
      IF needs THEN
        SELECT renewed_from_loan_id INTO renewed_from FROM loans WHERE id = NEW.loan_id;
        IF NOT EXISTS (
          SELECT 1 FROM requests r
           WHERE r.id::text = p->>'requestId' AND r.type = 'LOAN_RENEWAL' AND r.status = 'COMPLETED' AND r.loan_id = renewed_from
             AND r.data->>'renewalDayInterest' = p->>'renewalDayInterest') THEN
          RAISE EXCEPTION 'loan_events: a renewed loan starts only by its approved renewal request, with the renewal-day rule that was approved'
            USING ERRCODE = 'P0001';
        END IF;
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
      IF needs AND NOT EXISTS (
        SELECT 1 FROM requests r
         WHERE r.id::text = p->>'requestId' AND r.type = 'OPENING_CORRECTION' AND r.status = 'COMPLETED' AND r.loan_id = NEW.loan_id
           AND r.data->>'correctionInterest' = p->>'correctionInterest'
           AND r.data->>'direction' = CASE NEW.kind::text WHEN 'ADJUSTMENT_OUT' THEN 'UP' ELSE 'DOWN' END) THEN
        RAISE EXCEPTION 'loan_events: an opening-balance correction is written only by its approved correction request, with the rule that was approved'
          USING ERRCODE = 'P0001';
      END IF;
    ELSE
      NULL;
  END CASE;
  RETURN NEW;
END
$$;
