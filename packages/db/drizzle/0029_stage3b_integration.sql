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
