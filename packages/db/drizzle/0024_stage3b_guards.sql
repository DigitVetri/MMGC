-- ===== Stage 3b (servicing, gold purchase, EMI loans, policies) contracts: hand-written guards and seeds (plan §2) =====
-- Runs after Stage 4 (0020 / 0021 / 0022). Comparisons with enum values added in 0023 use ::text (a value added in the same
-- migration transaction cannot be used as an enum literal). Order: (A) seeds; (B) append-only / never-deleted triggers
-- (the app user's grants follow them: apps/worker ops/app-db-user.ts appendOnlyGuards); (C) per-table guards; (D) the
-- deferred checks. Every RAISE is P0001 with a plain message.
--
-- (A1) Counters: purchase refs (PUR000001). Receipt counters receipt.<CONCERN> are created on first use (as loan.series).
INSERT INTO counters (name, next_value) VALUES ('purchase.ref', 1);
--> statement-breakpoint
-- (A2) Request types + placeholder chains (version 1 each = domain DEFAULT_STAGE3B_CHAINS, tested equal).
INSERT INTO request_types (code) VALUES ('LOAN_TOPUP'), ('LOAN_PART_RELEASE'), ('LOAN_RENEWAL'), ('GOLD_PURCHASE'), ('EMI_LOAN'),
  ('PAYMENT_REVERSAL'), ('PAYMENT_BACKDATE'), ('CREDIT_ADJUSTMENT'), ('CREDIT_REFUND'), ('IMPORTED_SCHEME_ASSIGN');
--> statement-breakpoint
INSERT INTO approval_chain_versions (request_type, version, definition, note) VALUES
  ('LOAN_TOPUP', 1, '{"schemaVersion":1,"steps":[{"code":"OH_APPROVAL","kind":"APPROVE","permission":"requests.approve.oh","assigneeRole":"OH","slaKey":"approvalOh","when":{"field":"amountPaise","op":"LTE","setting":"approval.limits.ohMaxPaise"},"differentFrom":["RAISER","APPRAISER_OF_RECORD"]},{"code":"MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"approval.limits.ohMaxPaise"},"differentFrom":["RAISER","APPRAISER_OF_RECORD"]},{"code":"PAYOUT_PREPARE","kind":"PAYOUT_PREPARE","permission":"payout.prepare","assigneeRole":"ACCOUNTS","slaKey":"payoutPrepare","when":null,"differentFrom":["RAISER"]},{"code":"PAYOUT_CHECK","kind":"PAYOUT_CHECK","permission":"payout.check","assigneeRole":"ACCOUNTS","slaKey":"payoutCheck","when":null,"differentFrom":["RAISER","PAYOUT_PREPARE"]}]}'::jsonb, 'Placeholder chain (Stage 3b plan §2) until MMGC''s approval screenshots arrive. An MD may change it.'),
  ('LOAN_PART_RELEASE', 1, '{"schemaVersion":1,"steps":[{"code":"OH_APPROVAL","kind":"APPROVE","permission":"requests.approve.oh","assigneeRole":"OH","slaKey":"approvalOh","when":null,"differentFrom":["RAISER","APPRAISER_OF_RECORD"]}]}'::jsonb, 'Placeholder chain (Stage 3b plan §2) until MMGC''s approval screenshots arrive. An MD may change it.'),
  ('LOAN_RENEWAL', 1, '{"schemaVersion":1,"steps":[{"code":"OH_APPROVAL","kind":"APPROVE","permission":"requests.approve.oh","assigneeRole":"OH","slaKey":"approvalOh","when":{"field":"amountPaise","op":"LTE","setting":"approval.limits.ohMaxPaise"},"differentFrom":["RAISER","APPRAISER_OF_RECORD"]},{"code":"MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"approval.limits.ohMaxPaise"},"differentFrom":["RAISER","APPRAISER_OF_RECORD"]}]}'::jsonb, 'Placeholder chain (Stage 3b plan §2) until MMGC''s approval screenshots arrive. An MD may change it.'),
  ('GOLD_PURCHASE', 1, '{"schemaVersion":1,"steps":[{"code":"MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":null,"differentFrom":["RAISER","APPRAISER_OF_RECORD"]},{"code":"PAYOUT_PREPARE","kind":"PAYOUT_PREPARE","permission":"payout.prepare","assigneeRole":"ACCOUNTS","slaKey":"payoutPrepare","when":null,"differentFrom":["RAISER"]},{"code":"PAYOUT_CHECK","kind":"PAYOUT_CHECK","permission":"payout.check","assigneeRole":"ACCOUNTS","slaKey":"payoutCheck","when":null,"differentFrom":["RAISER","PAYOUT_PREPARE"]}]}'::jsonb, 'Placeholder chain (Stage 3b plan §2) until MMGC''s approval screenshots arrive. An MD may change it.'),
  ('EMI_LOAN', 1, '{"schemaVersion":1,"steps":[{"code":"OH_APPROVAL","kind":"APPROVE","permission":"requests.approve.oh","assigneeRole":"OH","slaKey":"approvalOh","when":{"field":"amountPaise","op":"LTE","setting":"approval.limits.ohMaxPaise"},"differentFrom":["RAISER","APPRAISER_OF_RECORD"]},{"code":"MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"approval.limits.ohMaxPaise"},"differentFrom":["RAISER","APPRAISER_OF_RECORD"]},{"code":"PAYOUT_PREPARE","kind":"PAYOUT_PREPARE","permission":"payout.prepare","assigneeRole":"ACCOUNTS","slaKey":"payoutPrepare","when":null,"differentFrom":["RAISER"]},{"code":"PAYOUT_CHECK","kind":"PAYOUT_CHECK","permission":"payout.check","assigneeRole":"ACCOUNTS","slaKey":"payoutCheck","when":null,"differentFrom":["RAISER","PAYOUT_PREPARE"]}]}'::jsonb, 'Placeholder chain (Stage 3b plan §2) until MMGC''s approval screenshots arrive. An MD may change it.'),
  ('PAYMENT_REVERSAL', 1, '{"schemaVersion":1,"steps":[{"code":"MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":null,"differentFrom":["RAISER","APPRAISER_OF_RECORD"]}]}'::jsonb, 'Placeholder chain (Stage 3b plan §2) until MMGC''s approval screenshots arrive. An MD may change it.'),
  ('PAYMENT_BACKDATE', 1, '{"schemaVersion":1,"steps":[{"code":"OH_APPROVAL","kind":"APPROVE","permission":"requests.approve.oh","assigneeRole":"OH","slaKey":"approvalOh","when":null,"differentFrom":["RAISER","APPRAISER_OF_RECORD"]}]}'::jsonb, 'Placeholder chain (Stage 3b plan §2) until MMGC''s approval screenshots arrive. An MD may change it.'),
  ('CREDIT_ADJUSTMENT', 1, '{"schemaVersion":1,"steps":[{"code":"OH_APPROVAL","kind":"APPROVE","permission":"requests.approve.oh","assigneeRole":"OH","slaKey":"approvalOh","when":null,"differentFrom":["RAISER","APPRAISER_OF_RECORD"]}]}'::jsonb, 'Placeholder chain (Stage 3b plan §2) until MMGC''s approval screenshots arrive. An MD may change it.'),
  ('CREDIT_REFUND', 1, '{"schemaVersion":1,"steps":[{"code":"OH_APPROVAL","kind":"APPROVE","permission":"requests.approve.oh","assigneeRole":"OH","slaKey":"approvalOh","when":null,"differentFrom":["RAISER","APPRAISER_OF_RECORD"]},{"code":"PAYOUT_PREPARE","kind":"PAYOUT_PREPARE","permission":"payout.prepare","assigneeRole":"ACCOUNTS","slaKey":"payoutPrepare","when":null,"differentFrom":["RAISER"]},{"code":"PAYOUT_CHECK","kind":"PAYOUT_CHECK","permission":"payout.check","assigneeRole":"ACCOUNTS","slaKey":"payoutCheck","when":null,"differentFrom":["RAISER","PAYOUT_PREPARE"]}]}'::jsonb, 'Placeholder chain (Stage 3b plan §2) until MMGC''s approval screenshots arrive. An MD may change it.'),
  ('IMPORTED_SCHEME_ASSIGN', 1, '{"schemaVersion":1,"steps":[{"code":"MD_CONFIRM","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":null,"differentFrom":["RAISER","APPRAISER_OF_RECORD"]}]}'::jsonb, 'Placeholder chain (Stage 3b plan §2) until MMGC''s approval screenshots arrive. An MD may change it.');
--> statement-breakpoint
-- (B) Append-only tables: no UPDATE / DELETE / TRUNCATE. Never-deleted tables: no DELETE / TRUNCATE.
CREATE TRIGGER customer_credit_entries_no_change BEFORE UPDATE OR DELETE ON customer_credit_entries FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER customer_credit_entries_no_truncate BEFORE TRUNCATE ON customer_credit_entries FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER emi_schedules_no_change BEFORE UPDATE OR DELETE ON emi_schedules FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER emi_schedules_no_truncate BEFORE TRUNCATE ON emi_schedules FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER emi_instalments_no_change BEFORE UPDATE OR DELETE ON emi_instalments FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER emi_instalments_no_truncate BEFORE TRUNCATE ON emi_instalments FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER vehicle_events_no_change BEFORE UPDATE OR DELETE ON vehicle_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER vehicle_events_no_truncate BEFORE TRUNCATE ON vehicle_events FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER policies_no_change BEFORE UPDATE OR DELETE ON policies FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER policies_no_truncate BEFORE TRUNCATE ON policies FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER policy_versions_no_change BEFORE UPDATE OR DELETE ON policy_versions FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER policy_versions_no_truncate BEFORE TRUNCATE ON policy_versions FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER payments_no_delete BEFORE DELETE ON payments FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER payments_no_truncate BEFORE TRUNCATE ON payments FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER gold_purchases_no_delete BEFORE DELETE ON gold_purchases FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER gold_purchases_no_truncate BEFORE TRUNCATE ON gold_purchases FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER vehicles_no_delete BEFORE DELETE ON vehicles FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER vehicles_no_truncate BEFORE TRUNCATE ON vehicles FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER document_jobs_no_delete BEFORE DELETE ON document_jobs FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER document_jobs_no_truncate BEFORE TRUNCATE ON document_jobs FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
-- (C2) Payments: what the row records is the loan's, the event is this payment's PAYMENT event, a payment dated before
-- today (IST) carries its approved back-date request, and CASH at or above cash.limits.receiptBlockAtPaise is refused
-- (hard block; fails closed when the stored setting cannot be read — as payouts_cash_limit).
CREATE FUNCTION payments_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  l loans%ROWTYPE;
  e loan_events%ROWTYPE;
  stored jsonb;
  raw text;
  lim bigint;
  r requests%ROWTYPE;
BEGIN
  SELECT * INTO l FROM loans WHERE id = NEW.loan_id;
  IF NOT FOUND OR l.concern_id <> NEW.concern_id OR l.customer_id <> NEW.customer_id THEN
    RAISE EXCEPTION 'payments: the concern and customer must be the loan''s' USING ERRCODE = 'P0001';
  END IF;
  IF l.status = 'CLOSED' THEN
    RAISE EXCEPTION 'payments: loan % is closed', l.sub_head USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO e FROM loan_events WHERE id = NEW.loan_event_id;
  IF NOT FOUND OR e.loan_id <> NEW.loan_id OR e.kind::text <> 'PAYMENT' OR e.event_date <> NEW.business_date
     OR e.payload->>'paymentId' IS DISTINCT FROM NEW.id::text THEN
    RAISE EXCEPTION 'payments: the loan event must be this payment''s PAYMENT event on its business date' USING ERRCODE = 'P0001';
  END IF;
  -- The receipt repeats its event's payload: mode, amount, split (fees: EMI loans only), excess and the customer's choice.
  IF e.payload->>'mode' IS DISTINCT FROM NEW.mode::text OR e.payload->>'amountPaise' IS DISTINCT FROM NEW.amount_paise::text
     OR e.payload#>>'{split,interestPaise}' IS DISTINCT FROM NEW.interest_paise::text
     OR e.payload#>>'{split,principalPaise}' IS DISTINCT FROM NEW.principal_paise::text
     OR coalesce(e.payload#>>'{split,penalPaise}', '0') IS DISTINCT FROM NEW.penal_paise::text
     OR coalesce(e.payload#>>'{split,feesPaise}', '0') IS DISTINCT FROM NEW.fees_paise::text
     OR e.payload->>'excessPaise' IS DISTINCT FROM NEW.excess_paise::text
     OR e.payload->>'excessHandling' IS DISTINCT FROM coalesce(NEW.excess_handling, 'NONE') THEN
    RAISE EXCEPTION 'payments: the receipt must repeat its PAYMENT event (mode, amount, split, excess and what the customer chose)' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.business_date > (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
    RAISE EXCEPTION 'payments: a payment cannot be dated in the future' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.business_date < (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
    SELECT * INTO r FROM requests WHERE id = NEW.backdate_request_id;
    IF NOT FOUND OR r.type <> 'PAYMENT_BACKDATE' OR r.loan_id IS DISTINCT FROM NEW.loan_id OR r.data->>'businessDate' IS DISTINCT FROM NEW.business_date::text
       OR r.status IN ('REJECTED', 'CANCELLED', 'RETURNED') THEN
      RAISE EXCEPTION 'payments: a payment dated before today needs its approved back-date request' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.backdate_request_id IS NOT NULL THEN
    RAISE EXCEPTION 'payments: a payment dated today needs no back-date request' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.mode = 'CASH' THEN
    SELECT value INTO stored FROM settings WHERE key = 'cash.limits' ORDER BY version DESC LIMIT 1;
    IF NOT FOUND THEN
      lim := 20000000;
    ELSE
      raw := stored->>'receiptBlockAtPaise';
      IF raw IS NULL OR raw !~ '^[1-9][0-9]{0,14}$' THEN
        RAISE EXCEPTION 'payments: the cash limit setting cannot be read; cash receipts are blocked until an MD saves it' USING ERRCODE = 'P0001';
      END IF;
      lim := raw::bigint;
    END IF;
    IF NEW.amount_paise >= lim THEN
      RAISE EXCEPTION 'payments: a cash receipt of % paise is at or above the cash limit of % paise', NEW.amount_paise, lim USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payments_before_insert BEFORE INSERT ON payments FOR EACH ROW EXECUTE FUNCTION payments_before_insert();
--> statement-breakpoint
-- A payment never changes, except that its approved PAYMENT_REVERSAL request marks it reversed, once.
CREATE FUNCTION payments_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  r requests%ROWTYPE;
BEGIN
  IF (to_jsonb(NEW) - 'reversed_by_request_id' - 'reversed_at') <> (to_jsonb(OLD) - 'reversed_by_request_id' - 'reversed_at')
     OR OLD.reversed_by_request_id IS NOT NULL OR NEW.reversed_by_request_id IS NULL THEN
    RAISE EXCEPTION 'payments: a payment never changes; it is only marked reversed, once, by its approved reversal' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO r FROM requests WHERE id = NEW.reversed_by_request_id;
  IF NOT FOUND OR r.type <> 'PAYMENT_REVERSAL' OR r.data->>'paymentId' IS DISTINCT FROM NEW.id::text OR r.status IN ('REJECTED', 'CANCELLED', 'RETURNED') THEN
    RAISE EXCEPTION 'payments: only this payment''s approved reversal request can mark it reversed' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payments_guard BEFORE UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION payments_guard();
--> statement-breakpoint
-- (C3) Loan events (3b kinds). The money columns of a servicing event repeat its payload, by the engine's one mapping
-- (domain eventColumnsFor): PAYMENT / ADJUSTMENT_IN split.principalPaise / split.interestPaise; ADJUSTMENT_OUT
-- principalPaise / interestPaise; TOP_UP amountPaise / settled.interestPaise; RENEWAL principalPaise / 0; PART_RELEASE,
-- CLOSURE, REVERSAL, FEE_CHARGE 0 / 0. A loan starts with its DISBURSAL, its OPENING_BALANCE or (a renewed loan) its
-- RENEWAL IN at seq 1, naming the loan it renews; every other servicing event comes after the start; nothing follows a
-- CLOSURE except a REVERSAL of it. A REVERSAL reverses an earlier event of the same loan that is not a REVERSAL,
-- DISBURSAL, OPENING_BALANCE or RENEWAL IN (one per event: index loan_events_one_reversal_per_event). FEE_CHARGE only
-- on non-gold (EMI) loans.
CREATE FUNCTION loan_event_paise(v text, what text) RETURNS bigint LANGUAGE plpgsql IMMUTABLE SET search_path = public, pg_temp AS $$
BEGIN
  IF v IS NULL OR v !~ '^(0|[1-9][0-9]{0,17})$' THEN
    RAISE EXCEPTION 'loan_events: the payload''s % must be paise written as a whole number', what USING ERRCODE = 'P0001';
  END IF;
  RETURN v::bigint;
END
$$;
--> statement-breakpoint
CREATE FUNCTION loan_events_3b_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  target loan_events%ROWTYPE;
  l loans%ROWTYPE;
  k text := NEW.kind::text;
  p jsonb := NEW.payload;
  exp_principal bigint;
  exp_interest bigint;
  renewal_in boolean := NEW.kind::text = 'RENEWAL' AND NEW.payload->>'direction' = 'IN';
BEGIN
  IF k IN ('OPENING_BALANCE', 'DISBURSAL', 'INTEREST_CHARGE', 'PENAL_CHARGE', 'WAIVER') THEN
    IF p ? 'reversesEventId' THEN
      RAISE EXCEPTION 'loan_events: only a reversal names an event it reverses' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  -- The payload → columns mapping (eventColumnsFor).
  CASE k
    WHEN 'PAYMENT', 'ADJUSTMENT_IN' THEN
      exp_principal := loan_event_paise(p #>> '{split,principalPaise}', 'split.principalPaise');
      exp_interest := loan_event_paise(p #>> '{split,interestPaise}', 'split.interestPaise');
    WHEN 'ADJUSTMENT_OUT' THEN
      exp_principal := loan_event_paise(p ->> 'principalPaise', 'principalPaise');
      exp_interest := loan_event_paise(p ->> 'interestPaise', 'interestPaise');
    WHEN 'TOP_UP' THEN
      exp_principal := loan_event_paise(p ->> 'amountPaise', 'amountPaise');
      exp_interest := loan_event_paise(p #>> '{settled,interestPaise}', 'settled.interestPaise');
    WHEN 'RENEWAL' THEN
      IF p->>'direction' IS NULL OR p->>'direction' NOT IN ('OUT', 'IN') THEN
        RAISE EXCEPTION 'loan_events: a renewal is OUT (the old loan) or IN (the new loan)' USING ERRCODE = 'P0001';
      END IF;
      exp_principal := loan_event_paise(p ->> 'principalPaise', 'principalPaise');
      exp_interest := 0;
    ELSE
      exp_principal := 0;
      exp_interest := 0;
  END CASE;
  IF NEW.principal_paise <> exp_principal OR NEW.interest_paise <> exp_interest THEN
    RAISE EXCEPTION 'loan_events: a % event''s amounts (% / % paise) must be its payload''s (% / % paise)', k, NEW.principal_paise, NEW.interest_paise,
      exp_principal, exp_interest USING ERRCODE = 'P0001';
  END IF;
  -- The start of the loan.
  IF renewal_in THEN
    SELECT * INTO l FROM loans WHERE id = NEW.loan_id;
    IF NEW.seq <> 1 OR l.renewed_from_loan_id IS NULL OR p->>'otherLoanId' IS DISTINCT FROM l.renewed_from_loan_id::text THEN
      RAISE EXCEPTION 'loan_events: a renewal IN is the first event of the new loan and names the loan it renews' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM loan_events WHERE loan_id = NEW.loan_id
                      AND (kind::text IN ('DISBURSAL', 'OPENING_BALANCE') OR (kind::text = 'RENEWAL' AND payload->>'direction' = 'IN'))) THEN
    RAISE EXCEPTION 'loan_events: a % needs the loan''s disbursal, opening balance or renewal first', k USING ERRCODE = 'P0001';
  END IF;
  IF k <> 'REVERSAL' AND EXISTS (
    SELECT 1 FROM loan_events c WHERE c.loan_id = NEW.loan_id AND c.kind::text = 'CLOSURE'
      AND NOT EXISTS (SELECT 1 FROM loan_events x WHERE x.loan_id = NEW.loan_id AND x.payload->>'reversesEventId' = c.id::text)) THEN
    RAISE EXCEPTION 'loan_events: the loan is closed; only a reversal of its closure may follow' USING ERRCODE = 'P0001';
  END IF;
  IF k = 'REVERSAL' THEN
    IF NOT (p ? 'reversesEventId') OR (p->>'reversesEventId') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'loan_events: a reversal names the event it reverses' USING ERRCODE = 'P0001';
    END IF;
    SELECT * INTO target FROM loan_events WHERE id = (p->>'reversesEventId')::uuid;
    IF NOT FOUND OR target.loan_id <> NEW.loan_id OR target.seq >= NEW.seq THEN
      RAISE EXCEPTION 'loan_events: a reversal reverses an earlier event of the same loan' USING ERRCODE = 'P0001';
    END IF;
    IF target.kind::text IN ('REVERSAL', 'DISBURSAL', 'OPENING_BALANCE') OR (target.kind::text = 'RENEWAL' AND target.payload->>'direction' = 'IN') THEN
      RAISE EXCEPTION 'loan_events: a % cannot be reversed', CASE WHEN target.kind::text = 'RENEWAL' THEN 'renewed loan''s start' ELSE target.kind::text END USING ERRCODE = 'P0001';
    END IF;
  ELSIF p ? 'reversesEventId' THEN
    RAISE EXCEPTION 'loan_events: only a reversal names an event it reverses' USING ERRCODE = 'P0001';
  END IF;
  IF k = 'FEE_CHARGE' AND (SELECT type::text FROM loans WHERE id = NEW.loan_id) = 'GOLD' THEN
    RAISE EXCEPTION 'loan_events: fee charges are for EMI loans; a gold loan charges interest and penal' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER loan_events_3b_before_insert BEFORE INSERT ON loan_events FOR EACH ROW EXECUTE FUNCTION loan_events_3b_before_insert();
--> statement-breakpoint
-- (C3b) A booked loan's terms never change (0019) — now also for a renewed loan, whose start is its RENEWAL IN.
CREATE OR REPLACE FUNCTION loans_booked_terms_frozen() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.source = 'NATIVE'
     AND (NEW.source IS DISTINCT FROM OLD.source OR NEW.concern_id IS DISTINCT FROM OLD.concern_id
       OR NEW.scheme_id IS DISTINCT FROM OLD.scheme_id OR NEW.scheme_version IS DISTINCT FROM OLD.scheme_version
       OR NEW.principal_paise IS DISTINCT FROM OLD.principal_paise OR NEW.loan_date IS DISTINCT FROM OLD.loan_date
       OR NEW.appraisal_id IS DISTINCT FROM OLD.appraisal_id OR NEW.agreement_template_id IS DISTINCT FROM OLD.agreement_template_id)
     AND EXISTS (SELECT 1 FROM loan_events WHERE loan_id = OLD.id
                   AND (kind::text = 'DISBURSAL' OR (kind::text = 'RENEWAL' AND payload->>'direction' = 'IN'))) THEN
    RAISE EXCEPTION 'loans: a booked loan''s concern, scheme, principal, loan date, appraisal and agreement version cannot be changed' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- (C4) loans_native_scheme (as 0019 for gold) + Stage 3b: a non-gold native loan needs an EMI scheme version
-- (schemaVersion 3, kind EMI); an EMI config never lends gold.
CREATE OR REPLACE FUNCTION loans_native_scheme() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  cfg jsonb;
  part_month boolean;
BEGIN
  IF NEW.source <> 'NATIVE' THEN
    RETURN NEW;
  END IF;
  SELECT config INTO cfg FROM scheme_versions WHERE scheme_id = NEW.scheme_id AND version = NEW.scheme_version;
  IF cfg IS NULL THEN
    RAISE EXCEPTION 'loans: a new loan needs a saved scheme version' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.type <> 'GOLD' THEN
    IF cfg->>'schemaVersion' IS DISTINCT FROM '3' OR cfg->>'kind' IS DISTINCT FROM 'EMI' THEN
      RAISE EXCEPTION 'loans: a non-gold loan needs a scheme version saved with EMI settings' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF cfg->>'schemaVersion' IS DISTINCT FROM '2' OR cfg ? 'assumed' THEN
    RAISE EXCEPTION 'loans: a new loan needs a scheme version saved with the full interest rules (scheme settings v2)' USING ERRCODE = 'P0001';
  END IF;
  part_month := cfg ? 'partMonthAsFull' AND jsonb_typeof(cfg->'partMonthAsFull') <> 'null';
  IF NOT cfg ? 'dayCount'
     OR (part_month AND NOT cfg ? 'partMonthCharge' AND cfg->>'monthlyToDaily' IS DISTINCT FROM 'CALENDAR_MONTH_THEN_DAILY')
     OR (part_month AND NOT cfg ? 'partMonthAppliesOn')
     OR (cfg->'interestDueCycle'->>'kind' = 'CALENDAR_MONTH_END' AND NOT cfg ? 'firstStubCycle') THEN
    RAISE EXCEPTION 'loans: this scheme version was saved before every interest rule existed; an MD must save the scheme again before lending under it' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- (C5) Renewal link: set only when the new loan is created, to another loan of the same customer that is closed by the
-- end of the transaction (deferred), and never changed.
CREATE FUNCTION loans_renewal_link() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  old_loan loans%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.renewed_from_loan_id IS DISTINCT FROM OLD.renewed_from_loan_id THEN
    RAISE EXCEPTION 'loans: a renewal link is set when the new loan is created and never changes' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.renewed_from_loan_id IS NOT NULL THEN
    SELECT * INTO old_loan FROM loans WHERE id = NEW.renewed_from_loan_id;
    IF NOT FOUND OR old_loan.customer_id <> NEW.customer_id OR old_loan.type <> NEW.type THEN
      RAISE EXCEPTION 'loans: a renewal renews a loan of the same customer and loan type' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER loans_renewal_link BEFORE INSERT OR UPDATE OF renewed_from_loan_id ON loans FOR EACH ROW EXECUTE FUNCTION loans_renewal_link();
--> statement-breakpoint
CREATE FUNCTION loans_renewal_old_closed() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.renewed_from_loan_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM loans WHERE id = NEW.renewed_from_loan_id AND status = 'CLOSED') THEN
    RAISE EXCEPTION 'loans: the renewed loan must be closed in the same transaction' USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER loans_renewal_old_closed AFTER INSERT ON loans DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION loans_renewal_old_closed();
--> statement-breakpoint
-- (C6) Gold purchases: the consent photo is a PURCHASE_CONSENT document of the purchase's customer uploaded by the
-- person recorded as its uploader; identity, source and figures never change after submit; a COMPLETED or CANCELLED
-- purchase never changes; status moves forward only.
CREATE FUNCTION gold_purchases_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  d documents%ROWTYPE;
  ord constant text[] := ARRAY['DRAFT', 'CONSENT_UPLOADED', 'CONSENT_CONFIRMED', 'SUBMITTED', 'COMPLETED'];
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IN ('COMPLETED', 'CANCELLED') THEN
      RAISE EXCEPTION 'gold_purchases: a % purchase never changes', OLD.status USING ERRCODE = 'P0001';
    END IF;
    IF NEW.ref <> OLD.ref OR NEW.customer_id <> OLD.customer_id OR NEW.branch_id <> OLD.branch_id OR NEW.source <> OLD.source
       OR NEW.appraisal_id IS DISTINCT FROM OLD.appraisal_id OR NEW.source_loan_id IS DISTINCT FROM OLD.source_loan_id
       OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
      RAISE EXCEPTION 'gold_purchases: the reference, customer, branch, source and creator never change' USING ERRCODE = 'P0001';
    END IF;
    IF OLD.status::text IN ('SUBMITTED') AND (NEW.gold_value_paise, NEW.deductions_paise, NEW.loan_settlement_paise, NEW.net_payable_paise, NEW.shortfall_paise, NEW.deduction_lines, NEW.valuation)
       IS DISTINCT FROM (OLD.gold_value_paise, OLD.deductions_paise, OLD.loan_settlement_paise, OLD.net_payable_paise, OLD.shortfall_paise, OLD.deduction_lines, OLD.valuation) THEN
      RAISE EXCEPTION 'gold_purchases: a submitted purchase''s figures never change (cancel and start again)' USING ERRCODE = 'P0001';
    END IF;
    IF (OLD.consent_confirmed_by IS NOT NULL AND NEW.consent_confirmed_by IS DISTINCT FROM OLD.consent_confirmed_by)
       OR (OLD.request_id IS NOT NULL AND NEW.request_id IS DISTINCT FROM OLD.request_id)
       OR (OLD.payout_id IS NOT NULL AND NEW.payout_id IS DISTINCT FROM OLD.payout_id)
       OR (OLD.lot_change_id IS NOT NULL AND NEW.lot_change_id IS DISTINCT FROM OLD.lot_change_id) THEN
      RAISE EXCEPTION 'gold_purchases: the consent confirmation, request, payout and lot change are set once' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.status <> 'CANCELLED' AND array_position(ord, NEW.status::text) < array_position(ord, OLD.status::text) THEN
      RAISE EXCEPTION 'gold_purchases: a purchase moves forward only' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF NEW.consent_document_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.consent_document_id IS DISTINCT FROM OLD.consent_document_id
       OR NEW.consent_uploaded_by IS DISTINCT FROM OLD.consent_uploaded_by) THEN
    SELECT * INTO d FROM documents WHERE id = NEW.consent_document_id;
    IF NOT FOUND OR d.type::text <> 'PURCHASE_CONSENT' OR d.customer_id <> NEW.customer_id OR d.uploaded_by <> NEW.consent_uploaded_by THEN
      RAISE EXCEPTION 'gold_purchases: the consent is a PURCHASE_CONSENT photo of this customer, uploaded by the person recorded as its uploader' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER gold_purchases_guard BEFORE INSERT OR UPDATE ON gold_purchases FOR EACH ROW EXECUTE FUNCTION gold_purchases_guard();
--> statement-breakpoint
-- (C7) EMI schedules: only for non-gold loans; versions consecutive; version 1 lends the loan's principal. Instalments
-- are added only in the transaction that created their schedule version, and add up to its principal (deferred, D2).
CREATE FUNCTION emi_schedules_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  l loans%ROWTYPE;
BEGIN
  NEW.created_txid := pg_current_xact_id();
  SELECT * INTO l FROM loans WHERE id = NEW.loan_id;
  IF NOT FOUND OR l.type = 'GOLD' THEN
    RAISE EXCEPTION 'emi_schedules: an EMI schedule is for a non-gold loan' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.version <> coalesce((SELECT max(version) FROM emi_schedules WHERE loan_id = NEW.loan_id), 0) + 1 THEN
    RAISE EXCEPTION 'emi_schedules: schedule versions follow each other (1, 2, 3 …)' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.version = 1 AND NEW.principal_paise <> l.principal_paise THEN
    RAISE EXCEPTION 'emi_schedules: the first schedule lends the loan''s principal' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER emi_schedules_before_insert BEFORE INSERT ON emi_schedules FOR EACH ROW EXECUTE FUNCTION emi_schedules_before_insert();
--> statement-breakpoint
CREATE FUNCTION emi_instalments_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM emi_schedules WHERE loan_id = NEW.loan_id AND version = NEW.schedule_version AND created_txid = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'emi_instalments: instalments are written with their schedule version, in the same transaction' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER emi_instalments_before_insert BEFORE INSERT ON emi_instalments FOR EACH ROW EXECUTE FUNCTION emi_instalments_before_insert();
--> statement-breakpoint
-- (C8) Vehicles: a registration number once among vehicles whose loan is not closed (serialised per number); the loan
-- link is set once; every other change comes with a vehicle event of this vehicle in the same transaction.
CREATE FUNCTION vehicles_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.loan_id IS NOT NULL AND NEW.loan_id IS DISTINCT FROM OLD.loan_id OR NEW.request_id IS DISTINCT FROM OLD.request_id
       OR NEW.customer_id <> OLD.customer_id OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
      RAISE EXCEPTION 'vehicles: the request, customer and creator never change and the loan is set once' USING ERRCODE = 'P0001';
    END IF;
    IF (to_jsonb(NEW) - 'loan_id' - 'updated_at' - 'version') <> (to_jsonb(OLD) - 'loan_id' - 'updated_at' - 'version')
       AND NOT EXISTS (SELECT 1 FROM vehicle_events WHERE vehicle_id = NEW.id AND created_txid = pg_current_xact_id()) THEN
      RAISE EXCEPTION 'vehicles: a vehicle changes only with a vehicle event recorded in the same transaction' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.reg_no <> OLD.reg_no THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('vehicle.reg:' || NEW.reg_no, 0));
    IF EXISTS (
      SELECT 1 FROM vehicles v LEFT JOIN loans l ON l.id = v.loan_id LEFT JOIN requests r ON r.id = v.request_id
       WHERE v.reg_no = NEW.reg_no AND v.id <> NEW.id
         AND (l.status IS DISTINCT FROM 'CLOSED')
         AND NOT (v.loan_id IS NULL AND r.status IN ('REJECTED', 'CANCELLED'))) THEN
      RAISE EXCEPTION 'vehicles: registration % is already on an open loan or request', NEW.reg_no USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER vehicles_guard BEFORE INSERT OR UPDATE ON vehicles FOR EACH ROW EXECUTE FUNCTION vehicles_guard();
--> statement-breakpoint
CREATE TRIGGER vehicle_events_txid BEFORE INSERT ON vehicle_events FOR EACH ROW EXECUTE FUNCTION custody_set_created_txid();
--> statement-breakpoint
-- (C9) Policy versions: consecutive versions, written by an MD, conditions of the policy's own type; INTEREST_UPI_POSTING
-- cannot be made ACTIVE before the Stage 11 payment gateway (plan §5 conflict 1).
CREATE FUNCTION policy_versions_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  p policies%ROWTYPE;
BEGIN
  SELECT * INTO p FROM policies WHERE id = NEW.policy_id;
  IF NEW.version <> coalesce((SELECT max(version) FROM policy_versions WHERE policy_id = NEW.policy_id), 0) + 1 THEN
    RAISE EXCEPTION 'policy_versions: versions follow each other (1, 2, 3 …)' USING ERRCODE = 'P0001';
  END IF;
  IF NOT custody_staff_has_role(NEW.created_by, ARRAY['MD']) THEN
    RAISE EXCEPTION 'policy_versions: only an MD creates, changes or pauses a policy' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.conditions->>'type' IS DISTINCT FROM p.type::text THEN
    RAISE EXCEPTION 'policy_versions: the conditions must be those of a % policy', p.type USING ERRCODE = 'P0001';
  END IF;
  IF p.type::text = 'INTEREST_UPI_POSTING' AND NEW.status = 'ACTIVE' THEN
    RAISE EXCEPTION 'policy_versions: UPI interest posting by policy waits for the payment gateway (Stage 11)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER policy_versions_before_insert BEFORE INSERT ON policy_versions FOR EACH ROW EXECUTE FUNCTION policy_versions_before_insert();
--> statement-breakpoint
-- (C10) Stage 4 lot changes made by 3b (a second BEFORE INSERT trigger; Stage 4's gold_lot_changes_before_insert keeps
-- its rules): PART_RELEASE = jewels of the request's approved part release; TO_STOCK = a gold purchase's lot to stock
-- (owner STOCK, status FOR_SALE); RENEWAL_REPOINT = a renewal's; CLOSURE_RELEASE = a closed loan's. The physical release
-- (status RELEASED) is the RETURN_TO_CUSTOMER hand-over (Stage 4); a frozen lot is refused by Stage 4's guards.
CREATE FUNCTION gold_lot_changes_3b_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  r requests%ROWTYPE;
BEGIN
  IF NEW.kind::text NOT IN ('PART_RELEASE', 'CLOSURE_RELEASE', 'TO_STOCK', 'RENEWAL_REPOINT')
     -- a malformed re-point is refused by Stage 4's CHECK gold_lot_changes_repoint
     OR (NEW.kind::text = 'RENEWAL_REPOINT' AND (NEW.loan_from_id IS NULL OR NEW.loan_to_id IS NULL OR NEW.loan_from_id = NEW.loan_to_id)) THEN
    RETURN NEW;
  END IF;
  IF NEW.kind::text = 'CLOSURE_RELEASE' THEN
    IF NEW.loan_from_id IS NULL OR NOT EXISTS (SELECT 1 FROM loans WHERE id = NEW.loan_from_id AND status = 'CLOSED' AND gold_lot_id = NEW.lot_id) THEN
      RAISE EXCEPTION 'gold_lot_changes: a closure release names the closed loan of this lot' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO r FROM requests WHERE id = NEW.request_id;
  IF NOT FOUND OR r.status IN ('REJECTED', 'CANCELLED', 'RETURNED') THEN
    RAISE EXCEPTION 'gold_lot_changes: a % needs its approved request', NEW.kind USING ERRCODE = 'P0001';
  END IF;
  IF NEW.kind::text = 'PART_RELEASE' THEN
    IF r.type <> 'LOAN_PART_RELEASE' OR r.data->>'lotId' IS DISTINCT FROM NEW.lot_id::text OR coalesce(cardinality(NEW.jewel_ids), 0) = 0
       OR NOT (to_jsonb(NEW.jewel_ids) <@ (r.data->'jewelIds')) OR NEW.reference_gross_after_mg IS NULL THEN
      RAISE EXCEPTION 'gold_lot_changes: a part release takes out the jewels its request approved and records the new reference' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.kind::text = 'TO_STOCK' THEN
    IF r.type <> 'GOLD_PURCHASE' OR NEW.owner_kind_after IS DISTINCT FROM 'STOCK' OR NEW.status_after::text IS DISTINCT FROM 'FOR_SALE'
       OR NOT EXISTS (SELECT 1 FROM gold_purchases g WHERE g.request_id = r.id AND (g.lot_id IS NULL OR g.lot_id = NEW.lot_id)) THEN
      RAISE EXCEPTION 'gold_lot_changes: a lot goes to stock (owner STOCK, for sale) only by its gold purchase' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.kind::text = 'RENEWAL_REPOINT' THEN
    IF r.type <> 'LOAN_RENEWAL' OR r.loan_id IS DISTINCT FROM NEW.loan_from_id OR r.data->>'lotId' IS DISTINCT FROM NEW.lot_id::text THEN
      RAISE EXCEPTION 'gold_lot_changes: a renewal re-points its own lot from the renewed loan' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER gold_lot_changes_3b_before_insert BEFORE INSERT ON gold_lot_changes FOR EACH ROW EXECUTE FUNCTION gold_lot_changes_3b_before_insert();
--> statement-breakpoint
-- (D1) Customer credit never goes below zero per (customer, concern), checked at COMMIT.
CREATE FUNCTION customer_credit_non_negative() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF (SELECT coalesce(sum(delta_paise), 0) FROM customer_credit_entries WHERE customer_id = NEW.customer_id AND concern_id = NEW.concern_id) < 0 THEN
    RAISE EXCEPTION 'customer_credit_entries: a customer''s credit cannot go below zero' USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER customer_credit_non_negative AFTER INSERT ON customer_credit_entries DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION customer_credit_non_negative();
--> statement-breakpoint
-- (D2) An EMI schedule version has at least one instalment, and its instalments' principal adds up to its principal.
CREATE FUNCTION emi_schedules_add_up() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  n int;
  total bigint;
BEGIN
  SELECT count(*), coalesce(sum(principal_paise), 0) INTO n, total FROM emi_instalments WHERE loan_id = NEW.loan_id AND schedule_version = NEW.version;
  IF n = 0 OR total <> NEW.principal_paise THEN
    RAISE EXCEPTION 'emi_schedules: the instalments of schedule % must add up to its principal (% paise; they add up to %)', NEW.version, NEW.principal_paise, total USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER emi_schedules_add_up AFTER INSERT ON emi_schedules DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION emi_schedules_add_up();
