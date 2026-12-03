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
