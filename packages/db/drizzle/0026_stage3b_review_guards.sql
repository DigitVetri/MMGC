CREATE UNIQUE INDEX "payments_one_per_backdate_request" ON "payments" USING btree ("backdate_request_id") WHERE "payments"."backdate_request_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_policy_step" CHECK ("approvals"."decided_by" IS NOT NULL OR "approvals"."step_kind" IN ('CHECK', 'APPROVE'));
--> statement-breakpoint
-- ===== Stage 3b contracts — review fixes (s3b-contracts-p1-review.md I2, I3, I4, I5, I8, C1), hand-written =====
-- (A) Helpers.
-- The kind of a request's current step in its pinned chain (null when it has none).
CREATE FUNCTION request_current_step_kind(request_id uuid) RETURNS text LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT st->>'kind' FROM requests r JOIN approval_chain_versions v ON v.request_type = r.type AND v.version = r.chain_version,
         jsonb_array_elements(v.definition->'steps') st
   WHERE r.id = request_id AND st->>'code' = r.current_step
$$;
--> statement-breakpoint
-- The ACTIVE, latest version of policy `code` of type `ptype` exists and is `pversion`.
CREATE FUNCTION policy_version_is_current(code text, pversion integer, ptype text) RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM policies p JOIN policy_versions v ON v.policy_id = p.id
     WHERE p.code = policy_version_is_current.code AND p.type::text = ptype AND v.version = pversion AND v.status::text = 'ACTIVE'
       AND v.version = (SELECT max(w.version) FROM policy_versions w WHERE w.policy_id = p.id))
$$;
--> statement-breakpoint
-- (I2) Assigning a scheme to an imported loan (3a money M-1): NULL → value once, only with its COMPLETED
-- IMPORTED_SCHEME_ASSIGN request naming the same scheme version and anchor, decided by a person other than its raiser,
-- under a bookable v2 version (no assumed rules).
CREATE FUNCTION loans_imported_scheme_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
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
  IF NOT EXISTS (
    SELECT 1 FROM requests r
     WHERE r.type = 'IMPORTED_SCHEME_ASSIGN' AND r.loan_id = NEW.id AND r.status = 'COMPLETED'
       AND r.data->>'schemeId' = NEW.scheme_id::text AND r.data->>'schemeVersion' = NEW.scheme_version::text
       AND r.data->>'openingAnchor' = NEW.opening_anchor::text
       AND EXISTS (SELECT 1 FROM approvals a WHERE a.request_id = r.id AND a.decided_by IS NOT NULL AND a.decided_by <> r.raised_by
                     AND a.step_kind::text = 'APPROVE' AND a.decision::text = 'APPROVED')) THEN
    RAISE EXCEPTION 'loans: a scheme is assigned to an imported loan only by its approved scheme-assignment request (two people)' USING ERRCODE = 'P0001';
  END IF;
  SELECT config INTO cfg FROM scheme_versions WHERE scheme_id = NEW.scheme_id AND version = NEW.scheme_version;
  IF cfg IS NULL OR cfg->>'schemaVersion' IS DISTINCT FROM '2' OR cfg ? 'assumed' THEN
    RAISE EXCEPTION 'loans: an imported loan needs a scheme version saved with the full interest rules (scheme settings v2)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER loans_imported_scheme_guard BEFORE UPDATE OF scheme_id, scheme_version, opening_anchor ON loans FOR EACH ROW EXECUTE FUNCTION loans_imported_scheme_guard();
--> statement-breakpoint
-- (I3) A policy approval (decided_by NULL; CHECK approvals_policy_step keeps it off payout steps) names the ACTIVE,
-- latest version of a policy that approves this request type: TOP_UP → LOAN_TOPUP, RENEWAL → LOAN_RENEWAL.
-- (REPEAT_CUSTOMER_GOLD_LOAN only routes; INTEREST_UPI_POSTING waits for Stage 11.)
CREATE FUNCTION approvals_policy_version() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  rtype text;
BEGIN
  IF NEW.policy_version IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT type INTO rtype FROM requests WHERE id = NEW.request_id;
  IF NOT policy_version_is_current(NEW.policy_code, NEW.policy_version, CASE rtype WHEN 'LOAN_TOPUP' THEN 'TOP_UP' WHEN 'LOAN_RENEWAL' THEN 'RENEWAL' END) THEN
    RAISE EXCEPTION 'approvals: a step is approved by policy only under the current, active version of a policy for this kind of request' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER approvals_policy_version BEFORE INSERT ON approvals FOR EACH ROW EXECUTE FUNCTION approvals_policy_version();
--> statement-breakpoint
-- (I3) requests.policy_route: only for the step the request is now on, in this round, an MD APPROVE step of its chain,
-- sent to the OH, by the ACTIVE latest version of a REPEAT_CUSTOMER_GOLD_LOAN policy (a GOLD_LOAN request).
CREATE FUNCTION requests_policy_route_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  route jsonb := NEW.policy_route;
BEGIN
  IF route IS NULL OR (TG_OP = 'UPDATE' AND route IS NOT DISTINCT FROM OLD.policy_route) THEN
    RETURN NEW;
  END IF;
  IF NEW.type <> 'GOLD_LOAN' OR route->>'stepCode' IS DISTINCT FROM NEW.current_step OR route->>'round' IS DISTINCT FROM NEW.round::text
     OR route->>'role' IS DISTINCT FROM 'OH' OR NEW.assignee_role::text IS DISTINCT FROM 'OH'
     OR NOT EXISTS (SELECT 1 FROM approval_chain_versions v, jsonb_array_elements(v.definition->'steps') st
                     WHERE v.request_type = NEW.type AND v.version = NEW.chain_version AND st->>'code' = NEW.current_step
                       AND st->>'kind' = 'APPROVE' AND st->>'assigneeRole' = 'MD')
     OR (route->>'policyVersion') !~ '^[1-9][0-9]{0,8}$'
     OR NOT policy_version_is_current(route->>'policyCode', (route->>'policyVersion')::integer, 'REPEAT_CUSTOMER_GOLD_LOAN') THEN
    RAISE EXCEPTION 'requests: a policy may only send a gold loan''s MD approval step to the OH, under its current, active version' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER requests_policy_route_guard BEFORE INSERT OR UPDATE OF policy_route ON requests FOR EACH ROW EXECUTE FUNCTION requests_policy_route_guard();
--> statement-breakpoint
-- (I4) A back-dated payment needs its COMPLETED request and is the payment it approved (amount, mode, reference); one
-- payment per request (index payments_one_per_backdate_request).
CREATE OR REPLACE FUNCTION payments_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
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
       OR r.status <> 'COMPLETED' THEN
      RAISE EXCEPTION 'payments: a payment dated before today needs its approved back-date request' USING ERRCODE = 'P0001';
    END IF;
    IF r.amount_paise IS DISTINCT FROM NEW.amount_paise OR r.data->>'mode' IS DISTINCT FROM NEW.mode::text
       OR upper(trim(coalesce(r.data->>'reference', ''))) <> upper(trim(coalesce(NEW.reference, ''))) THEN
      RAISE EXCEPTION 'payments: a back-dated payment must be the one its request approved (amount, mode and reference)' USING ERRCODE = 'P0001';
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
-- (I4 + I5) A payment is marked reversed only by its COMPLETED PAYMENT_REVERSAL, together with the REVERSAL of its
-- PAYMENT event naming that request.
CREATE OR REPLACE FUNCTION payments_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  r requests%ROWTYPE;
BEGIN
  IF (to_jsonb(NEW) - 'reversed_by_request_id' - 'reversed_at') <> (to_jsonb(OLD) - 'reversed_by_request_id' - 'reversed_at')
     OR OLD.reversed_by_request_id IS NOT NULL OR NEW.reversed_by_request_id IS NULL THEN
    RAISE EXCEPTION 'payments: a payment never changes; it is only marked reversed, once, by its approved reversal' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO r FROM requests WHERE id = NEW.reversed_by_request_id;
  IF NOT FOUND OR r.type <> 'PAYMENT_REVERSAL' OR r.data->>'paymentId' IS DISTINCT FROM NEW.id::text OR r.status <> 'COMPLETED' THEN
    RAISE EXCEPTION 'payments: only this payment''s approved reversal request can mark it reversed' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM loan_events x WHERE x.loan_id = NEW.loan_id AND x.kind::text = 'REVERSAL'
                   AND x.payload->>'reversesEventId' = NEW.loan_event_id::text AND x.payload->>'requestId' = r.id::text) THEN
    RAISE EXCEPTION 'payments: write the REVERSAL of the payment''s event first, naming the same reversal request' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- (I4) Lot changes of 3b kinds need their COMPLETED request (a purchase's TO_STOCK: at its PAYOUT_CHECK step).
CREATE OR REPLACE FUNCTION gold_lot_changes_3b_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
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
  -- Approved = COMPLETED; a gold purchase completes inside checkPayout, before its PAYOUT_CHECK step closes (review I4).
  IF NOT FOUND OR NOT (r.status = 'COMPLETED' OR (NEW.kind::text = 'TO_STOCK' AND r.status = 'PENDING' AND request_current_step_kind(r.id) = 'PAYOUT_CHECK')) THEN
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
-- (I5) A PAYMENT event always has its receipt, and a REVERSAL of a PAYMENT event always marks the receipt reversed by
-- the same request (checked at COMMIT). The receipt's postings are its own, and an excess is held as credit.
CREATE FUNCTION loan_events_payment_receipt() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  target loan_events%ROWTYPE;
BEGIN
  IF NEW.kind::text = 'PAYMENT' AND NOT EXISTS (SELECT 1 FROM payments WHERE loan_event_id = NEW.id) THEN
    RAISE EXCEPTION 'loan_events: a PAYMENT event needs its receipt (payments row) in the same transaction' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.kind::text = 'REVERSAL' THEN
    SELECT * INTO target FROM loan_events WHERE id = (NEW.payload->>'reversesEventId')::uuid;
    IF target.kind::text = 'PAYMENT' AND NOT EXISTS (
      SELECT 1 FROM payments WHERE loan_event_id = target.id AND reversed_by_request_id::text = NEW.payload->>'requestId') THEN
      RAISE EXCEPTION 'loan_events: reversing a payment marks its receipt reversed by the same request' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER loan_events_payment_receipt AFTER INSERT ON loan_events DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION loan_events_payment_receipt();
--> statement-breakpoint
CREATE FUNCTION payments_postings() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  x ledger_transactions%ROWTYPE;
  dr bigint;
BEGIN
  SELECT * INTO x FROM ledger_transactions WHERE id = NEW.ledger_transaction_id;
  SELECT coalesce(sum(amount_paise), 0) INTO dr FROM ledger_entries WHERE transaction_id = NEW.ledger_transaction_id AND side::text = 'DR';
  IF x.kind::text <> 'PAYMENT' OR x.source_type IS DISTINCT FROM 'payment' OR x.source_id IS DISTINCT FROM NEW.id::text OR dr <> NEW.amount_paise THEN
    RAISE EXCEPTION 'payments: the receipt''s posting is a PAYMENT for this payment, of its amount' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.recognition_transaction_id IS NOT NULL THEN
    SELECT * INTO x FROM ledger_transactions WHERE id = NEW.recognition_transaction_id;
    IF x.kind::text NOT IN ('INTEREST_CHARGE', 'PENAL_CHARGE') OR x.source_type IS DISTINCT FROM 'payment' OR x.source_id IS DISTINCT FROM NEW.id::text THEN
      RAISE EXCEPTION 'payments: the interest recognised first is posted for this payment' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF NEW.excess_paise > 0 AND NOT EXISTS (
    SELECT 1 FROM customer_credit_entries c
     WHERE c.source::text = 'PAYMENT_EXCESS' AND c.source_id = NEW.id AND c.delta_paise = NEW.excess_paise
       AND c.customer_id = NEW.customer_id AND c.concern_id = NEW.concern_id) THEN
    RAISE EXCEPTION 'payments: an amount paid above what is owed is held as the customer''s credit (PAYMENT_EXCESS) first' USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER payments_postings AFTER INSERT ON payments DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION payments_postings();
--> statement-breakpoint
-- (C1) A purchase settlement (ADJUSTMENT_IN reason PURCHASE_SETTLEMENT) names a gold purchase of this loan.
CREATE FUNCTION loan_events_purchase_settlement() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.kind::text = 'ADJUSTMENT_IN' AND NEW.payload->>'reason' = 'PURCHASE_SETTLEMENT' AND NOT EXISTS (
    SELECT 1 FROM gold_purchases g WHERE g.id::text = NEW.payload->>'purchaseId' AND g.source_loan_id = NEW.loan_id
       AND g.request_id::text = NEW.payload->>'requestId') THEN
    RAISE EXCEPTION 'loan_events: a purchase settlement names the gold purchase of this loan and its request' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER loan_events_purchase_settlement BEFORE INSERT ON loan_events FOR EACH ROW EXECUTE FUNCTION loan_events_purchase_settlement();
--> statement-breakpoint
-- (I8) Customer credit never below zero, safe under concurrency: the check takes the same per (customer, concern)
-- advisory lock the services take first (key 'credit:<customer>:<concern>'), so two commits cannot both pass.
CREATE OR REPLACE FUNCTION customer_credit_non_negative() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('credit:' || NEW.customer_id::text || ':' || NEW.concern_id::text, 0));
  IF (SELECT coalesce(sum(delta_paise), 0) FROM customer_credit_entries WHERE customer_id = NEW.customer_id AND concern_id = NEW.concern_id) < 0 THEN
    RAISE EXCEPTION 'customer_credit_entries: a customer''s credit cannot go below zero' USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- (m11, m12) Vehicles: the registration number is not repeated in the error (it can reach logs); a vehicle belongs to a
-- non-gold (EMI) loan.
CREATE OR REPLACE FUNCTION vehicles_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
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
  IF NEW.loan_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.loan_id IS DISTINCT FROM OLD.loan_id)
     AND (SELECT type::text FROM loans WHERE id = NEW.loan_id) IS DISTINCT FROM 'BIKE' AND (SELECT type::text FROM loans WHERE id = NEW.loan_id) IS DISTINCT FROM 'CAR' THEN
    RAISE EXCEPTION 'vehicles: a vehicle record belongs to a bike or car loan' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' OR NEW.reg_no <> OLD.reg_no THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('vehicle.reg:' || NEW.reg_no, 0));
    IF EXISTS (
      SELECT 1 FROM vehicles v LEFT JOIN loans l ON l.id = v.loan_id LEFT JOIN requests r ON r.id = v.request_id
       WHERE v.reg_no = NEW.reg_no AND v.id <> NEW.id
         AND (l.status IS DISTINCT FROM 'CLOSED')
         AND NOT (v.loan_id IS NULL AND r.status IN ('REJECTED', 'CANCELLED'))) THEN
      RAISE EXCEPTION 'vehicles: this registration number is already on an open loan or request' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- (m12) A policy is created by an MD (its versions already are).
CREATE FUNCTION policies_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT custody_staff_has_role(NEW.created_by, ARRAY['MD']) THEN
    RAISE EXCEPTION 'policies: only an MD creates a policy' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER policies_before_insert BEFORE INSERT ON policies FOR EACH ROW EXECUTE FUNCTION policies_before_insert();
