-- Stage 5 contracts (takeovers & takeover funding): guards, grants, seeds (plan §3.1). Hand-written.
-- Provisional number — renumber at integration to follow the last migration on main (3b AM-14).
--
-- Every rule here is repeated by the Stage 5 services; the DB is the backstop. New enum values (0030) are compared as
-- ::text inside function bodies only (they run in later transactions); no seed row here uses a value added in 0030
-- (drizzle runs every pending migration in one transaction — "unsafe use of new value"): TAKEOVER_RECEIVABLE accounts
-- are created on first use by ensureTakeoverReceivableAccount (@mmgc/ledger).
--
-- Contents
--  (1) append-only / never-deleted tables (forbid_mutation → the app user's revokes, appendOnlyGuards)
--  (2) helpers: customer_kyc_verified, takeover_receivable_paise
--  (3) lenders, lender payment accounts (two people, set-once)
--  (4) takeovers: status graph, submit checks, snapshot, gold lot set once, lines kept open/closed
--  (5) lender lines, receipts, receipt jewels (frozen after DRAFT)
--  (6) payouts: paid_txid, unavailable source account, lender account / line / KYC hard block, one live per line
--  (7) ledger: takeover_id on postings (required for takeover kinds and TAKEOVER_RECEIVABLE lines; reversals inherit)
--  (8) money at risk: opened only with a PAID lender payout (or a confirmed opening) in the same transaction; amount,
--      escalation and status only with their event; CLOSED only with a conversion / final repayment in the same
--      transaction and — deferred, at COMMIT — no gold still owned by the takeover and TAKEOVER_RECEIVABLE = 0
--  (9) conversions, fundings, repayments, payout failures, openings
-- (10) custody: TAKEOVER lots (COLLECTION first, by the runner who holds it), TAKEOVER_CONVERSION lot changes, RELEASE_TO_LENDER,
--      loans.gold_lot_id from a takeover conversion, gold purchases of a takeover lot
-- (11) seeds: counter takeover.ref, request types + placeholder chains (= domain DEFAULT_STAGE5_CHAINS, tested equal)

-- (1) ----------------------------------------------------------------------------------------------------------------
CREATE TRIGGER money_at_risk_events_no_change BEFORE UPDATE OR DELETE ON money_at_risk_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER money_at_risk_events_no_truncate BEFORE TRUNCATE ON money_at_risk_events FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER takeover_conversions_no_change BEFORE UPDATE OR DELETE ON takeover_conversions FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER takeover_conversions_no_truncate BEFORE TRUNCATE ON takeover_conversions FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER takeover_funding_repayments_no_change BEFORE UPDATE OR DELETE ON takeover_funding_repayments FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER takeover_funding_repayments_no_truncate BEFORE TRUNCATE ON takeover_funding_repayments FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER takeover_enquiries_no_change BEFORE UPDATE OR DELETE ON takeover_enquiries FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER takeover_enquiries_no_truncate BEFORE TRUNCATE ON takeover_enquiries FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER takeover_payout_failures_no_change BEFORE UPDATE OR DELETE ON takeover_payout_failures FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER takeover_payout_failures_no_truncate BEFORE TRUNCATE ON takeover_payout_failures FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER lenders_no_delete BEFORE DELETE ON lenders FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER lenders_no_truncate BEFORE TRUNCATE ON lenders FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER lender_payment_accounts_no_delete BEFORE DELETE ON lender_payment_accounts FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER lender_payment_accounts_no_truncate BEFORE TRUNCATE ON lender_payment_accounts FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER takeovers_no_delete BEFORE DELETE ON takeovers FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER takeovers_no_truncate BEFORE TRUNCATE ON takeovers FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER takeover_receipts_no_delete BEFORE DELETE ON takeover_receipts FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER takeover_receipts_no_truncate BEFORE TRUNCATE ON takeover_receipts FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER money_at_risk_no_delete BEFORE DELETE ON money_at_risk FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER money_at_risk_no_truncate BEFORE TRUNCATE ON money_at_risk FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER takeover_fundings_no_delete BEFORE DELETE ON takeover_fundings FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER takeover_fundings_no_truncate BEFORE TRUNCATE ON takeover_fundings FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER takeover_openings_no_delete BEFORE DELETE ON takeover_openings FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER takeover_openings_no_truncate BEFORE TRUNCATE ON takeover_openings FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
-- Lender lines and receipt jewels may be deleted while their takeover is a DRAFT (guards below); never truncated.
CREATE TRIGGER takeover_lender_loans_no_truncate BEFORE TRUNCATE ON takeover_lender_loans FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER takeover_receipt_jewels_no_truncate BEFORE TRUNCATE ON takeover_receipt_jewels FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER money_at_risk_txid BEFORE INSERT ON money_at_risk FOR EACH ROW EXECUTE FUNCTION custody_set_created_txid();
--> statement-breakpoint
CREATE TRIGGER takeover_payout_failures_txid BEFORE INSERT ON takeover_payout_failures FOR EACH ROW EXECUTE FUNCTION custody_set_created_txid();
--> statement-breakpoint

-- (2) ----------------------------------------------------------------------------------------------------------------
-- KYC verified (decision 28 Nov hard block; the same test as 3b F-8 / customers.flaggedLoanPolicy): none of the
-- identity flags AADHAAR_UNVERIFIED / IMPORTED_UNCHECKED (= domain FLAGGED_LOAN_RISK_FLAGS) is set.
CREATE FUNCTION customer_kyc_verified(p_customer uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM customers c WHERE c.id = p_customer AND NOT (c.risk_flags && ARRAY['AADHAAR_UNVERIFIED', 'IMPORTED_UNCHECKED']::text[]));
$$;
--> statement-breakpoint
-- The takeover's TAKEOVER_RECEIVABLE balance: Σ DR − Σ CR on TAKEOVER_RECEIVABLE accounts of its postings.
CREATE FUNCTION takeover_receivable_paise(p_takeover uuid) RETURNS bigint LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT coalesce(sum(CASE WHEN e.side::text = 'DR' THEN e.amount_paise ELSE -e.amount_paise END), 0)::bigint
    FROM ledger_entries e JOIN ledger_transactions x ON x.id = e.transaction_id JOIN ledger_accounts a ON a.id = e.account_id
   WHERE x.takeover_id = p_takeover AND a.kind::text = 'TAKEOVER_RECEIVABLE';
$$;
--> statement-breakpoint

-- (3) ----------------------------------------------------------------------------------------------------------------
CREATE FUNCTION lenders_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text <> 'NEW_UNCHECKED' OR NEW.approved_by IS NOT NULL THEN
      RAISE EXCEPTION 'lenders: a lender is added as new — not checked; an OH or MD other than the adder approves it' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.added_by IS DISTINCT FROM OLD.added_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'lenders: who added a lender never changes' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.approved_by IS NOT NULL AND (NEW.approved_by IS DISTINCT FROM OLD.approved_by OR NEW.approved_at IS DISTINCT FROM OLD.approved_at) THEN
    RAISE EXCEPTION 'lenders: a lender is approved once' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.approved_by IS NULL AND NEW.approved_by IS NOT NULL THEN
    IF OLD.status::text <> 'NEW_UNCHECKED' OR NEW.status::text <> 'ACTIVE' OR NOT custody_staff_has_role(NEW.approved_by, ARRAY['OH', 'MD']) THEN
      RAISE EXCEPTION 'lenders: an OH or MD (not the adder) approves a new lender, which makes it active' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF OLD.approved_by IS NOT NULL AND (NEW.kind, NEW.name, NEW.branch_name, NEW.town) IS DISTINCT FROM (OLD.kind, OLD.name, OLD.branch_name, OLD.town) THEN
    RAISE EXCEPTION 'lenders: an approved lender''s kind, name and branch never change (add a new lender instead)' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status::text = 'NEW_UNCHECKED' AND NEW.status::text IN ('ACTIVE', 'INACTIVE'))
    OR (OLD.status::text = 'ACTIVE' AND NEW.status::text = 'INACTIVE')
    OR (OLD.status::text = 'INACTIVE' AND NEW.status::text = 'ACTIVE' AND NEW.approved_by IS NOT NULL)) THEN
    RAISE EXCEPTION 'lenders: a lender cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER lenders_guard BEFORE INSERT OR UPDATE ON lenders FOR EACH ROW EXECUTE FUNCTION lenders_guard();
--> statement-breakpoint
-- Recorded unverified by one Accounts person; verified once by another Accounts person (CHECK + role); retired once
-- (a change of account = a new row). Nothing else ever changes.
CREATE FUNCTION lender_payment_accounts_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.verified_by IS NOT NULL OR NEW.retired_at IS NOT NULL THEN
      RAISE EXCEPTION 'lender_payment_accounts: an account is recorded unverified; another Accounts person verifies it' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'verified_by' - 'verified_at' - 'retired_by' - 'retired_at' - 'retire_reason' - 'version')
     <> (to_jsonb(OLD) - 'verified_by' - 'verified_at' - 'retired_by' - 'retired_at' - 'retire_reason' - 'version') THEN
    RAISE EXCEPTION 'lender_payment_accounts: an account never changes; record a new one and retire this one' USING ERRCODE = 'P0001';
  END IF;
  IF (OLD.verified_by IS NOT NULL AND (NEW.verified_by, NEW.verified_at) IS DISTINCT FROM (OLD.verified_by, OLD.verified_at))
     OR (OLD.retired_at IS NOT NULL AND (NEW.retired_by, NEW.retired_at, NEW.retire_reason) IS DISTINCT FROM (OLD.retired_by, OLD.retired_at, OLD.retire_reason)) THEN
    RAISE EXCEPTION 'lender_payment_accounts: verify and retire are recorded once' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.verified_by IS NULL AND NEW.verified_by IS NOT NULL
     AND (OLD.retired_at IS NOT NULL OR NOT custody_staff_has_role(NEW.verified_by, ARRAY['ACCOUNTS'])) THEN
    RAISE EXCEPTION 'lender_payment_accounts: a second Accounts person verifies a live account' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER lender_payment_accounts_guard BEFORE INSERT OR UPDATE ON lender_payment_accounts FOR EACH ROW EXECUTE FUNCTION lender_payment_accounts_guard();
--> statement-breakpoint

-- (4) ----------------------------------------------------------------------------------------------------------------
-- = domain TAKEOVER_STATUS_GRAPH (tested equal).
CREATE FUNCTION takeover_status_move_allowed(p_from text, p_to text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT (p_from || '>' || p_to) = ANY (ARRAY[
    'DRAFT>SUBMITTED', 'DRAFT>CANCELLED',
    'SUBMITTED>DRAFT', 'SUBMITTED>APPROVED', 'SUBMITTED>CANCELLED',
    'APPROVED>PAYING', 'APPROVED>PAID', 'APPROVED>CANCELLED',
    'PAYING>PAID', 'PAYING>BACKED_OUT', 'PAYING>IN_RECOVERY',
    'PAID>COLLECTED', 'PAID>BACKED_OUT', 'PAID>IN_RECOVERY',
    'COLLECTED>REAPPRAISED', 'COLLECTED>CONVERTING', 'COLLECTED>BACKED_OUT', 'COLLECTED>IN_RECOVERY',
    'REAPPRAISED>CONVERTING', 'REAPPRAISED>CLOSED', 'REAPPRAISED>BACKED_OUT', 'REAPPRAISED>IN_RECOVERY',
    'CONVERTING>CLOSED', 'CONVERTING>IN_RECOVERY',
    'BACKED_OUT>CLOSED', 'BACKED_OUT>IN_RECOVERY',
    'IN_RECOVERY>CLOSED']);
$$;
--> statement-breakpoint
CREATE FUNCTION takeovers_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  me xid8 := pg_current_xact_id();
  l gold_lots%ROWTYPE;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.gold_lot_id IS NOT NULL OR NEW.request_id IS NOT NULL THEN
      RAISE EXCEPTION 'takeovers: a takeover starts with no request and no gold lot' USING ERRCODE = 'P0001';
    END IF;
    IF NOT NEW.is_opening AND NEW.status::text <> 'DRAFT' THEN
      RAISE EXCEPTION 'takeovers: a takeover starts as a draft' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.is_opening AND NEW.status::text NOT IN ('PAID', 'COLLECTED') THEN
      RAISE EXCEPTION 'takeovers: a takeover running at go-live starts paid (gold at the lender) or collected (gold with MMGC)' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.ref, NEW.customer_id, NEW.branch_id, NEW.concern_id, NEW.raised_by, NEW.is_opening, NEW.created_at)
     IS DISTINCT FROM (OLD.ref, OLD.customer_id, OLD.branch_id, OLD.concern_id, OLD.raised_by, OLD.is_opening, OLD.created_at) THEN
    RAISE EXCEPTION 'takeovers: a takeover''s number, customer, branch, concern and raiser never change' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.request_id IS NOT NULL AND NEW.request_id IS DISTINCT FROM OLD.request_id THEN
    RAISE EXCEPTION 'takeovers: a takeover''s request never changes' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT takeover_status_move_allowed(OLD.status::text, NEW.status::text) THEN
    RAISE EXCEPTION 'takeovers: a takeover cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'P0001';
  END IF;
  -- The money settings are copied at each submit and never change otherwise (plan §0).
  IF (NEW.settings_snapshot, NEW.submitted_at, NEW.estimate) IS DISTINCT FROM (OLD.settings_snapshot, OLD.submitted_at, OLD.estimate)
     AND NOT (OLD.status::text = 'DRAFT' AND NEW.status::text = 'SUBMITTED') THEN
    RAISE EXCEPTION 'takeovers: the settings snapshot and estimate are copied only when the takeover is submitted' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status::text <> 'DRAFT' AND (NEW.expected_outcome, NEW.referral_partner_id, NEW.switch_reason_code, NEW.switch_reason_note)
     IS DISTINCT FROM (OLD.expected_outcome, OLD.referral_partner_id, OLD.switch_reason_code, OLD.switch_reason_note) THEN
    RAISE EXCEPTION 'takeovers: the expected outcome, referral partner and switch reason change only while it is a draft' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status::text = 'SUBMITTED' AND OLD.status::text = 'DRAFT' THEN
    IF NEW.request_id IS NULL OR NOT EXISTS (SELECT 1 FROM takeover_lender_loans WHERE takeover_id = NEW.id) THEN
      RAISE EXCEPTION 'takeovers: a takeover is submitted with its request and at least one lender loan' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (SELECT 1 FROM takeover_lender_loans WHERE takeover_id = NEW.id
                AND (lender_loan_no IS NULL OR loan_date IS NULL OR gross_mg IS NULL OR item_count IS NULL OR closing_paise IS NULL)) THEN
      RAISE EXCEPTION 'takeovers: every lender loan needs its loan number, date, gross weight, item count and closing amount before submit' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (SELECT 1 FROM takeover_receipts r JOIN takeover_lender_loans x ON x.id = r.lender_loan_id
                WHERE x.takeover_id = NEW.id AND r.source::text = 'AI' AND r.confirmed_by IS NULL) THEN
      RAISE EXCEPTION 'takeovers: a receipt read by the AI must be confirmed by a person before submit' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (SELECT 1 FROM takeover_lender_loans x JOIN lenders d ON d.id = x.lender_id WHERE x.takeover_id = NEW.id AND d.status::text = 'INACTIVE') THEN
      RAISE EXCEPTION 'takeovers: a lender of this takeover is inactive' USING ERRCODE = 'P0001';
    END IF;
    IF NOT customer_kyc_verified(NEW.customer_id) THEN
      RAISE EXCEPTION 'takeovers: the customer''s KYC must be verified before a takeover is raised (hard block)' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF NEW.status::text = 'APPROVED' AND OLD.status::text <> 'APPROVED' THEN
    IF NOT EXISTS (SELECT 1 FROM requests WHERE id = NEW.request_id AND status::text = 'COMPLETED')
       OR NOT EXISTS (SELECT 1 FROM takeover_lender_loans WHERE takeover_id = NEW.id AND approved IS TRUE)
       OR EXISTS (SELECT 1 FROM takeover_lender_loans WHERE takeover_id = NEW.id AND approved IS NULL) THEN
      RAISE EXCEPTION 'takeovers: approved means its request is approved and every lender loan was decided, at least one approved' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF NEW.status::text IN ('PAYING', 'PAID') AND NEW.status IS DISTINCT FROM OLD.status
     AND NOT EXISTS (SELECT 1 FROM takeover_lender_loans WHERE takeover_id = NEW.id AND paid_paise IS NOT NULL) THEN
    RAISE EXCEPTION 'takeovers: no lender of this takeover has been paid yet' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status::text = 'PAID' AND OLD.status::text <> 'PAID'
     AND EXISTS (SELECT 1 FROM takeover_lender_loans WHERE takeover_id = NEW.id AND approved IS TRUE AND paid_paise IS NULL) THEN
    RAISE EXCEPTION 'takeovers: paid means every approved lender loan is paid' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status::text = 'CANCELLED' AND OLD.status::text <> 'CANCELLED' AND EXISTS (
       SELECT 1 FROM payouts p JOIN takeover_lender_loans x ON x.id = p.takeover_lender_loan_id
        WHERE x.takeover_id = NEW.id AND p.status::text <> 'CANCELLED') THEN
    RAISE EXCEPTION 'takeovers: cancel the lender payouts first; a takeover with money paid out is never cancelled' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.gold_lot_id IS DISTINCT FROM OLD.gold_lot_id THEN
    IF OLD.gold_lot_id IS NOT NULL THEN
      RAISE EXCEPTION 'takeovers: a takeover''s gold lot never changes' USING ERRCODE = 'P0001';
    END IF;
    SELECT * INTO l FROM gold_lots WHERE id = NEW.gold_lot_id;
    IF l.owner_kind::text <> 'TAKEOVER' OR l.customer_id IS DISTINCT FROM NEW.customer_id OR NOT EXISTS (
         SELECT 1 FROM custody_events WHERE lot_id = l.id AND seq = 1 AND kind::text IN ('COLLECTION', 'OPENING') AND created_txid = me) THEN
      RAISE EXCEPTION 'takeovers: the gold lot is the customer''s takeover lot, set with its first custody event in the same transaction' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF NEW.status::text = 'COLLECTED' AND OLD.status::text <> 'COLLECTED' AND NEW.gold_lot_id IS NULL THEN
    RAISE EXCEPTION 'takeovers: collected means the runner recorded the gold lot' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.reappraisal_id IS DISTINCT FROM OLD.reappraisal_id
     AND NOT EXISTS (SELECT 1 FROM appraisals WHERE id = NEW.reappraisal_id AND customer_id = NEW.customer_id) THEN
    RAISE EXCEPTION 'takeovers: the re-appraisal must be of this customer''s gold' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.collection_difference_request_id IS DISTINCT FROM OLD.collection_difference_request_id AND (OLD.collection_difference_request_id IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM requests WHERE id = NEW.collection_difference_request_id AND type = 'TAKEOVER_EXCEPTION'
                     AND status::text = 'COMPLETED' AND data->>'takeoverId' = NEW.id::text)) THEN
    RAISE EXCEPTION 'takeovers: a collection difference is accepted once, by its approved TAKEOVER_EXCEPTION request' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER takeovers_guard BEFORE INSERT OR UPDATE ON takeovers FOR EACH ROW EXECUTE FUNCTION takeovers_guard();
--> statement-breakpoint
-- A closed / cancelled takeover's lender loan numbers are free again (DV 5.029 — the duplicate rule is among open ones).
CREATE FUNCTION takeovers_close_lines() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.status::text IN ('CLOSED', 'CANCELLED') AND OLD.status IS DISTINCT FROM NEW.status THEN
    UPDATE takeover_lender_loans SET takeover_open = false WHERE takeover_id = NEW.id AND takeover_open;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER takeovers_close_lines AFTER UPDATE OF status ON takeovers FOR EACH ROW EXECUTE FUNCTION takeovers_close_lines();
--> statement-breakpoint
-- At COMMIT: a CLOSED takeover's money at risk is CLOSED; an IN_RECOVERY takeover's is IN_RECOVERY; an opening
-- takeover is created by its confirmed opening in the same transaction.
CREATE FUNCTION takeovers_consistent() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  t takeovers%ROWTYPE;
BEGIN
  SELECT * INTO t FROM takeovers WHERE id = NEW.id;
  IF t.status::text = 'CLOSED' AND NOT EXISTS (SELECT 1 FROM money_at_risk WHERE takeover_id = t.id AND status::text = 'CLOSED') THEN
    RAISE EXCEPTION 'takeovers: % closes only with its money at risk closed (the gold secured)', t.ref USING ERRCODE = 'P0001';
  END IF;
  IF t.status::text = 'IN_RECOVERY' AND NOT EXISTS (SELECT 1 FROM money_at_risk WHERE takeover_id = t.id AND status::text = 'IN_RECOVERY') THEN
    RAISE EXCEPTION 'takeovers: % is in recovery only with its money at risk in recovery (approved loss)', t.ref USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' AND t.is_opening AND NOT EXISTS (
       SELECT 1 FROM takeover_openings WHERE takeover_id = t.id AND status::text = 'CONFIRMED' AND confirmed_txid = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'takeovers: a takeover running at go-live is created only by confirming its opening record' USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER takeovers_consistent AFTER INSERT OR UPDATE ON takeovers DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION takeovers_consistent();
--> statement-breakpoint

-- (5) ----------------------------------------------------------------------------------------------------------------
CREATE FUNCTION takeover_lender_loans_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  me xid8 := pg_current_xact_id();
  t takeovers%ROWTYPE;
  p payouts%ROWTYPE;
BEGIN
  SELECT * INTO t FROM takeovers WHERE id = (CASE WHEN TG_OP = 'DELETE' THEN OLD.takeover_id ELSE NEW.takeover_id END);
  IF TG_OP = 'DELETE' THEN
    IF t.status::text <> 'DRAFT' THEN
      RAISE EXCEPTION 'takeover_lender_loans: a lender loan is removed only while the takeover is a draft' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT NEW.takeover_open OR NEW.payout_id IS NOT NULL OR NEW.lender_confirmed_by IS NOT NULL THEN
      RAISE EXCEPTION 'takeover_lender_loans: a lender loan starts open and unpaid' USING ERRCODE = 'P0001';
    END IF;
    IF t.is_opening THEN
      -- an opening takeover's lines are created with it, approved and paid before go-live (no payout)
      IF NEW.approved IS NOT TRUE OR NEW.paid_paise IS NULL THEN
        RAISE EXCEPTION 'takeover_lender_loans: a takeover running at go-live records each lender loan as approved and paid' USING ERRCODE = 'P0001';
      END IF;
    ELSIF t.status::text <> 'DRAFT' OR NEW.approved IS NOT NULL OR NEW.paid_paise IS NOT NULL THEN
      RAISE EXCEPTION 'takeover_lender_loans: lender loans are added only while the takeover is a draft' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.takeover_id, NEW.line_no, NEW.lender_id, NEW.created_at) IS DISTINCT FROM (OLD.takeover_id, OLD.line_no, OLD.lender_id, OLD.created_at) THEN
    RAISE EXCEPTION 'takeover_lender_loans: a line''s takeover, number and lender never change' USING ERRCODE = 'P0001';
  END IF;
  IF t.status::text <> 'DRAFT' AND (NEW.lender_loan_no, NEW.loan_date, NEW.rate_bps_per_month, NEW.gross_mg, NEW.net_mg, NEW.item_count, NEW.closing_paise,
       NEW.lender_charges_paise, NEW.buffer_paise) IS DISTINCT FROM (OLD.lender_loan_no, OLD.loan_date, OLD.rate_bps_per_month, OLD.gross_mg, OLD.net_mg,
       OLD.item_count, OLD.closing_paise, OLD.lender_charges_paise, OLD.buffer_paise) THEN
    RAISE EXCEPTION 'takeover_lender_loans: the figures are frozen once the takeover is submitted (send it back to change them)' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.approved, NEW.decided_at) IS DISTINCT FROM (OLD.approved, OLD.decided_at)
     AND (OLD.approved IS NOT NULL OR t.status::text <> 'SUBMITTED') THEN
    RAISE EXCEPTION 'takeover_lender_loans: each lender loan is approved or rejected once, while the takeover waits for approval' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.payout_id, NEW.paid_paise, NEW.paid_at) IS DISTINCT FROM (OLD.payout_id, OLD.paid_paise, OLD.paid_at) THEN
    IF NEW.payout_id IS NOT NULL AND OLD.payout_id IS NULL THEN
      SELECT * INTO p FROM payouts WHERE id = NEW.payout_id;
      IF p.takeover_lender_loan_id IS DISTINCT FROM NEW.id OR p.status::text <> 'PAID' OR p.paid_txid IS DISTINCT FROM me OR p.amount_paise <> NEW.paid_paise THEN
        RAISE EXCEPTION 'takeover_lender_loans: a line is marked paid by its own payout, checked in the same transaction, for its amount' USING ERRCODE = 'P0001';
      END IF;
    ELSIF NEW.payout_id IS NULL AND OLD.payout_id IS NOT NULL THEN
      IF NEW.paid_paise IS NOT NULL OR NOT EXISTS (SELECT 1 FROM takeover_payout_failures WHERE payout_id = OLD.payout_id AND created_txid = me) THEN
        RAISE EXCEPTION 'takeover_lender_loans: a paid line is unpaid only by recording its failed transfer' USING ERRCODE = 'P0001';
      END IF;
    ELSE
      RAISE EXCEPTION 'takeover_lender_loans: a line''s payment is set by its payout check only' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF OLD.lender_confirmed_by IS NOT NULL AND (NEW.lender_confirmed_by, NEW.lender_confirmed_at) IS DISTINCT FROM (OLD.lender_confirmed_by, OLD.lender_confirmed_at)
     AND NEW.payout_id IS NOT DISTINCT FROM OLD.payout_id THEN
    RAISE EXCEPTION 'takeover_lender_loans: the lender''s confirmation is recorded once' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.closure_slip_document_id IS NOT NULL AND NEW.closure_slip_document_id IS DISTINCT FROM OLD.closure_slip_document_id THEN
    RAISE EXCEPTION 'takeover_lender_loans: the closure slip is filed once' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.takeover_open IS DISTINCT FROM OLD.takeover_open AND (NEW.takeover_open OR t.status::text NOT IN ('CLOSED', 'CANCELLED')) THEN
    RAISE EXCEPTION 'takeover_lender_loans: a line closes with its takeover only' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER takeover_lender_loans_guard BEFORE INSERT OR UPDATE OR DELETE ON takeover_lender_loans FOR EACH ROW EXECUTE FUNCTION takeover_lender_loans_guard();
--> statement-breakpoint
-- Receipts and their jewels belong to a draft: added (and a receipt confirmed once) only while the takeover is a DRAFT.
CREATE FUNCTION takeover_receipts_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  s text;
BEGIN
  SELECT t.status::text INTO s FROM takeover_lender_loans x JOIN takeovers t ON t.id = x.takeover_id WHERE x.id = NEW.lender_loan_id;
  IF s IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'takeover_receipts: receipts are added and confirmed only while the takeover is a draft' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND ((to_jsonb(NEW) - 'confirmed_by' - 'confirmed_at' - 'version') <> (to_jsonb(OLD) - 'confirmed_by' - 'confirmed_at' - 'version')
     OR (OLD.confirmed_by IS NOT NULL AND (NEW.confirmed_by, NEW.confirmed_at) IS DISTINCT FROM (OLD.confirmed_by, OLD.confirmed_at))) THEN
    RAISE EXCEPTION 'takeover_receipts: only the confirmation of a receipt is recorded, once' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' AND NOT EXISTS (
       SELECT 1 FROM documents d JOIN takeover_lender_loans x ON x.id = NEW.lender_loan_id JOIN takeovers t ON t.id = x.takeover_id
        WHERE d.id = NEW.document_id AND d.customer_id = t.customer_id AND d.type::text IN ('LENDER_RECEIPT', 'LENDER_CLOSURE_SLIP')) THEN
    RAISE EXCEPTION 'takeover_receipts: the receipt is a lender receipt document of this customer' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER takeover_receipts_guard BEFORE INSERT OR UPDATE ON takeover_receipts FOR EACH ROW EXECUTE FUNCTION takeover_receipts_guard();
--> statement-breakpoint
CREATE FUNCTION takeover_receipt_jewels_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  s text;
BEGIN
  SELECT t.status::text INTO s FROM takeover_lender_loans x JOIN takeovers t ON t.id = x.takeover_id
   WHERE x.id = (CASE WHEN TG_OP = 'DELETE' THEN OLD.lender_loan_id ELSE NEW.lender_loan_id END);
  IF s IS DISTINCT FROM 'DRAFT' OR (TG_OP = 'UPDATE' AND NEW.lender_loan_id IS DISTINCT FROM OLD.lender_loan_id) THEN
    RAISE EXCEPTION 'takeover_receipt_jewels: the jewels on a receipt are frozen once the takeover is submitted' USING ERRCODE = 'P0001';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
--> statement-breakpoint
CREATE TRIGGER takeover_receipt_jewels_guard BEFORE INSERT OR UPDATE OR DELETE ON takeover_receipt_jewels FOR EACH ROW EXECUTE FUNCTION takeover_receipt_jewels_guard();
--> statement-breakpoint

-- (6) ----------------------------------------------------------------------------------------------------------------
-- paid_txid: set by the DB in the transaction that marks the payout PAID (money at risk and the lender line check it).
CREATE FUNCTION payouts_paid_txid() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.paid_txid := CASE WHEN NEW.status::text = 'PAID' THEN pg_current_xact_id() ELSE NULL END;
  ELSIF NEW.status::text = 'PAID' AND OLD.status::text <> 'PAID' THEN
    NEW.paid_txid := pg_current_xact_id();
  ELSE
    NEW.paid_txid := OLD.paid_txid;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payouts_paid_txid BEFORE INSERT OR UPDATE ON payouts FOR EACH ROW EXECUTE FUNCTION payouts_paid_txid();
--> statement-breakpoint
-- PO (v6 stage5 Q1): money never leaves from an account Accounts marked unavailable — refused when a payout is prepared
-- from it and when it is marked PAID (every purpose). Cancelling is always allowed (that is how Accounts switch).
CREATE FUNCTION payouts_source_available() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.status::text = 'CANCELLED' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.status::text <> 'PAID' AND NEW.source_account_id IS NOT DISTINCT FROM OLD.source_account_id THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM ledger_accounts WHERE id = NEW.source_account_id AND unavailable) THEN
    RAISE EXCEPTION 'payouts: the paying account is marked unavailable; cancel this payout and prepare it from another account' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payouts_source_available BEFORE INSERT OR UPDATE ON payouts FOR EACH ROW EXECUTE FUNCTION payouts_source_available();
--> statement-breakpoint
-- Lender payouts (spec §4.4): to the lender's own verified, live account; for an approved line of an approved takeover
-- whose request is COMPLETED; KYC verified (hard block, no override) at prepare and at check; one live payout per line
-- (a PAID one blocks another unless its transfer failed); marked PAID with its TAKEOVER_PAYOUT posting.
CREATE FUNCTION payouts_lender_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  x takeover_lender_loans%ROWTYPE;
  t takeovers%ROWTYPE;
  a lender_payment_accounts%ROWTYPE;
  checking boolean := TG_OP = 'INSERT';
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.beneficiary_lender_account_id, NEW.takeover_lender_loan_id) IS DISTINCT FROM (OLD.beneficiary_lender_account_id, OLD.takeover_lender_loan_id) THEN
      RAISE EXCEPTION 'payouts: prepare a new payout instead of changing the lender account or line' USING ERRCODE = 'P0001';
    END IF;
    checking := NEW.status::text = 'PAID' AND OLD.status::text <> 'PAID';
  END IF;
  IF NEW.status::text = 'CANCELLED' OR NOT checking THEN
    RETURN NEW;
  END IF;
  IF NEW.beneficiary_lender_account_id IS NOT NULL THEN
    SELECT * INTO a FROM lender_payment_accounts WHERE id = NEW.beneficiary_lender_account_id;
    IF a.verified_by IS NULL OR a.retired_at IS NOT NULL OR a.kind::text <> NEW.mode::text
       OR NOT EXISTS (SELECT 1 FROM lenders WHERE id = a.lender_id AND status::text = 'ACTIVE') THEN
      RAISE EXCEPTION 'payouts: a lender is paid only into its own verified, current % account (and the lender must be approved)', NEW.mode USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF NEW.takeover_lender_loan_id IS NULL THEN
    RETURN NEW;
  END IF;
  -- lock order: payout → request → takeover → lender lines
  SELECT * INTO x FROM takeover_lender_loans WHERE id = NEW.takeover_lender_loan_id;
  SELECT * INTO t FROM takeovers WHERE id = x.takeover_id;
  IF a.id IS NOT NULL AND a.lender_id IS DISTINCT FROM x.lender_id THEN
    RAISE EXCEPTION 'payouts: the payment account belongs to another lender' USING ERRCODE = 'P0001';
  END IF;
  IF x.approved IS NOT TRUE OR t.status::text NOT IN ('APPROVED', 'PAYING', 'PAID') OR t.request_id IS DISTINCT FROM NEW.request_id
     OR NOT EXISTS (SELECT 1 FROM requests WHERE id = NEW.request_id AND status::text = 'COMPLETED') OR NEW.customer_id IS DISTINCT FROM t.customer_id THEN
    RAISE EXCEPTION 'payouts: a lender payout pays an approved lender loan of an approved takeover, for its customer' USING ERRCODE = 'P0001';
  END IF;
  IF NOT customer_kyc_verified(t.customer_id) THEN
    RAISE EXCEPTION 'payouts: the customer''s KYC is not verified; no lender is paid until it is (hard block)' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM 1 FROM takeover_lender_loans WHERE id = x.id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM payouts p WHERE p.takeover_lender_loan_id = x.id AND p.status::text = 'PAID'
                AND NOT EXISTS (SELECT 1 FROM takeover_payout_failures f WHERE f.payout_id = p.id)) THEN
      RAISE EXCEPTION 'payouts: this lender loan is already paid' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM ledger_transactions WHERE id = NEW.ledger_transaction_id AND kind::text = 'TAKEOVER_PAYOUT' AND takeover_id = t.id) THEN
    RAISE EXCEPTION 'payouts: a lender payout is marked paid with its TAKEOVER_PAYOUT posting for its takeover' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payouts_lender_guard BEFORE INSERT OR UPDATE ON payouts FOR EACH ROW EXECUTE FUNCTION payouts_lender_guard();
--> statement-breakpoint
-- Marking an MMGC account unavailable is an Accounts job (PO); the reason and who / when are kept (CHECK).
CREATE FUNCTION ledger_accounts_unavailable_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.unavailable AND (NEW.unavailable_by, NEW.unavailable_at, NEW.unavailable_reason) IS DISTINCT FROM (OLD.unavailable_by, OLD.unavailable_at, OLD.unavailable_reason)
     AND NOT custody_staff_has_role(NEW.unavailable_by, ARRAY['ACCOUNTS']) THEN
    RAISE EXCEPTION 'ledger_accounts: an Accounts person marks an account unavailable' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ledger_accounts_unavailable_guard BEFORE UPDATE OF unavailable, unavailable_by, unavailable_at, unavailable_reason ON ledger_accounts
  FOR EACH ROW EXECUTE FUNCTION ledger_accounts_unavailable_guard();
--> statement-breakpoint

-- (7) ----------------------------------------------------------------------------------------------------------------
CREATE FUNCTION ledger_transactions_takeover() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  orig uuid;
BEGIN
  IF NEW.reverses_id IS NOT NULL THEN
    SELECT takeover_id INTO orig FROM ledger_transactions WHERE id = NEW.reverses_id;
    IF NEW.takeover_id IS NULL THEN
      NEW.takeover_id := orig;
    ELSIF NEW.takeover_id IS DISTINCT FROM orig THEN
      RAISE EXCEPTION 'ledger_transactions: a reversal belongs to the takeover of the posting it reverses' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ledger_transactions_takeover BEFORE INSERT ON ledger_transactions FOR EACH ROW EXECUTE FUNCTION ledger_transactions_takeover();
--> statement-breakpoint
CREATE FUNCTION ledger_entries_takeover_receivable() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM ledger_accounts WHERE id = NEW.account_id AND kind::text = 'TAKEOVER_RECEIVABLE')
     AND NOT EXISTS (SELECT 1 FROM ledger_transactions WHERE id = NEW.transaction_id AND takeover_id IS NOT NULL) THEN
    RAISE EXCEPTION 'ledger_entries: a takeover receivable line belongs to a posting that names its takeover' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ledger_entries_takeover_receivable BEFORE INSERT ON ledger_entries FOR EACH ROW EXECUTE FUNCTION ledger_entries_takeover_receivable();
--> statement-breakpoint

-- (8) ----------------------------------------------------------------------------------------------------------------
CREATE FUNCTION money_at_risk_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  me xid8 := pg_current_xact_id();
  added bigint;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text <> 'OPEN' OR NEW.escalation_level <> 0 THEN
      RAISE EXCEPTION 'money_at_risk: a record opens OPEN, with no escalation' USING ERRCODE = 'P0001';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM payouts p JOIN takeover_lender_loans x ON x.id = p.takeover_lender_loan_id
                    WHERE x.takeover_id = NEW.takeover_id AND p.purpose::text = 'TAKEOVER_LENDER' AND p.status::text = 'PAID' AND p.paid_txid = me)
       AND NOT EXISTS (SELECT 1 FROM takeover_openings WHERE takeover_id = NEW.takeover_id AND status::text = 'CONFIRMED' AND confirmed_txid = me) THEN
      RAISE EXCEPTION 'money_at_risk: money at risk opens only in the transaction that pays the takeover''s first lender' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status::text = 'CLOSED' THEN
    RAISE EXCEPTION 'money_at_risk: a closed record never changes' USING ERRCODE = 'P0001';
  END IF;
  IF (NEW.takeover_id, NEW.kind, NEW.opened_at, NEW.created_txid) IS DISTINCT FROM (OLD.takeover_id, OLD.kind, OLD.opened_at, OLD.created_txid) THEN
    RAISE EXCEPTION 'money_at_risk: the takeover, kind and opening time never change' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.amount_paise IS DISTINCT FROM OLD.amount_paise THEN
    SELECT coalesce(sum(amount_paise), 0) INTO added FROM money_at_risk_events
     WHERE money_at_risk_id = NEW.id AND kind::text = 'AMOUNT_ADDED' AND created_txid = me;
    IF NEW.amount_paise <> OLD.amount_paise + added OR added = 0 THEN
      RAISE EXCEPTION 'money_at_risk: the amount grows only with an AMOUNT_ADDED event of the same transaction' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF (NEW.escalation_level, NEW.last_escalated_at) IS DISTINCT FROM (OLD.escalation_level, OLD.last_escalated_at) THEN
    IF NEW.escalation_level < OLD.escalation_level OR NOT EXISTS (
         SELECT 1 FROM money_at_risk_events WHERE money_at_risk_id = NEW.id AND kind::text = 'ESCALATED' AND level = NEW.escalation_level AND created_txid = me) THEN
      RAISE EXCEPTION 'money_at_risk: escalation only rises, with its ESCALATED event of the same transaction' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status::text = 'IN_RECOVERY' THEN
      IF OLD.status::text <> 'OPEN' OR NOT EXISTS (SELECT 1 FROM money_at_risk_events WHERE money_at_risk_id = NEW.id AND kind::text = 'LOSS_APPROVED' AND created_txid = me) THEN
        RAISE EXCEPTION 'money_at_risk: a record goes into recovery only with its approved loss (it is never closed by a loss)' USING ERRCODE = 'P0001';
      END IF;
    ELSIF NEW.status::text = 'CLOSED' THEN
      IF NOT EXISTS (SELECT 1 FROM money_at_risk_events WHERE money_at_risk_id = NEW.id AND kind::text = 'CLOSED' AND created_txid = me)
         OR NOT (EXISTS (SELECT 1 FROM takeover_conversions WHERE id = NEW.closing_conversion_id AND takeover_id = NEW.takeover_id AND created_txid = me)
              OR EXISTS (SELECT 1 FROM takeover_funding_repayments r JOIN takeover_fundings f ON f.id = r.funding_id
                          WHERE r.id = NEW.closing_repayment_id AND f.takeover_id = NEW.takeover_id AND r.is_final AND r.created_txid = me)) THEN
        RAISE EXCEPTION 'money_at_risk: money at risk closes only in the transaction of the takeover''s final conversion or final funding repayment' USING ERRCODE = 'P0001';
      END IF;
    ELSE
      RAISE EXCEPTION 'money_at_risk: a record cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER money_at_risk_guard BEFORE INSERT OR UPDATE ON money_at_risk FOR EACH ROW EXECUTE FUNCTION money_at_risk_guard();
--> statement-breakpoint
-- The gate (PDF §7.2, parent spec §5): at COMMIT a CLOSED record's takeover has its gold secured — its lot exists and no
-- longer belongs to the takeover (converted to a loan / stock, or released to the customer / the new lender) — and its
-- TAKEOVER_RECEIVABLE balance is 0, and the takeover itself is CLOSED. A new record has its OPENED event.
CREATE FUNCTION money_at_risk_close_secured() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  m money_at_risk%ROWTYPE;
  t takeovers%ROWTYPE;
  bal bigint;
BEGIN
  SELECT * INTO m FROM money_at_risk WHERE id = NEW.id;
  SELECT * INTO t FROM takeovers WHERE id = m.takeover_id;
  IF TG_OP = 'INSERT' AND NOT EXISTS (SELECT 1 FROM money_at_risk_events WHERE money_at_risk_id = m.id AND kind::text = 'OPENED') THEN
    RAISE EXCEPTION 'money_at_risk: % opened without its OPENED event', t.ref USING ERRCODE = 'P0001';
  END IF;
  IF m.status::text <> 'CLOSED' THEN
    RETURN NULL;
  END IF;
  IF t.gold_lot_id IS NULL OR EXISTS (SELECT 1 FROM gold_lots WHERE id = t.gold_lot_id AND owner_kind::text = 'TAKEOVER' AND status::text <> 'RELEASED') THEN
    RAISE EXCEPTION 'money_at_risk: % cannot close — gold of the takeover is not yet converted or handed over', t.ref USING ERRCODE = 'P0001';
  END IF;
  bal := takeover_receivable_paise(t.id);
  IF bal <> 0 THEN
    RAISE EXCEPTION 'money_at_risk: % cannot close — % paise of the takeover receivable is not cleared', t.ref, bal USING ERRCODE = 'P0001';
  END IF;
  IF t.status::text <> 'CLOSED' THEN
    RAISE EXCEPTION 'money_at_risk: % closes together with its takeover', t.ref USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER money_at_risk_close_secured AFTER INSERT OR UPDATE ON money_at_risk DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION money_at_risk_close_secured();
--> statement-breakpoint
CREATE FUNCTION money_at_risk_events_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  me xid8 := pg_current_xact_id();
  m money_at_risk%ROWTYPE;
BEGIN
  NEW.created_txid := me;
  SELECT * INTO m FROM money_at_risk WHERE id = NEW.money_at_risk_id;
  IF NEW.kind::text = 'OPENED' AND (m.created_txid <> me OR EXISTS (SELECT 1 FROM money_at_risk_events WHERE money_at_risk_id = m.id AND kind::text = 'OPENED')) THEN
    RAISE EXCEPTION 'money_at_risk_events: OPENED is written once, with the record' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.kind::text = 'AMOUNT_ADDED' AND NOT EXISTS (
       SELECT 1 FROM payouts p JOIN takeover_lender_loans x ON x.id = p.takeover_lender_loan_id
        WHERE p.id = NEW.payout_id AND x.takeover_id = m.takeover_id AND p.status::text = 'PAID' AND p.paid_txid = me) THEN
    RAISE EXCEPTION 'money_at_risk_events: an amount is added by a lender payout of the takeover paid in the same transaction' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.kind::text = 'LOSS_APPROVED' AND NOT EXISTS (
       SELECT 1 FROM requests WHERE type = 'TAKEOVER_LOSS' AND status::text = 'COMPLETED' AND data->>'takeoverId' = m.takeover_id::text) THEN
    RAISE EXCEPTION 'money_at_risk_events: a loss is recorded with its approved TAKEOVER_LOSS request' USING ERRCODE = 'P0001';
  END IF;
  IF m.status::text = 'CLOSED' THEN
    RAISE EXCEPTION 'money_at_risk_events: the record is closed' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER money_at_risk_events_before_insert BEFORE INSERT ON money_at_risk_events FOR EACH ROW EXECUTE FUNCTION money_at_risk_events_before_insert();
--> statement-breakpoint

-- (9) ----------------------------------------------------------------------------------------------------------------
CREATE FUNCTION takeover_conversions_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  me xid8 := pg_current_xact_id();
  t takeovers%ROWTYPE;
BEGIN
  NEW.created_txid := me;
  SELECT * INTO t FROM takeovers WHERE id = NEW.takeover_id;
  IF t.status::text NOT IN ('COLLECTED', 'REAPPRAISED', 'CONVERTING', 'BACKED_OUT', 'IN_RECOVERY') THEN
    RAISE EXCEPTION 'takeover_conversions: % has no collected gold to convert', t.ref USING ERRCODE = 'P0001';
  END IF;
  IF NEW.ledger_transaction_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM ledger_transactions WHERE id = NEW.ledger_transaction_id AND takeover_id = t.id AND created_txid = me
          AND kind::text IN ('TAKEOVER_CONVERSION', 'GOLD_PURCHASE')) THEN
    RAISE EXCEPTION 'takeover_conversions: a conversion names its own posting for this takeover, made in the same transaction' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.kind::text = 'LOAN' THEN
    IF NOT EXISTS (SELECT 1 FROM loans WHERE id = NEW.loan_id AND takeover_id = t.id AND customer_id = t.customer_id)
       OR NOT EXISTS (SELECT 1 FROM ledger_transactions WHERE loan_id = NEW.loan_id AND kind::text = 'DISBURSAL' AND created_txid = me)
       OR NOT EXISTS (SELECT 1 FROM gold_lot_changes WHERE id = NEW.lot_change_id AND lot_id = t.gold_lot_id AND kind::text = 'TAKEOVER_CONVERSION' AND created_txid = me) THEN
      RAISE EXCEPTION 'takeover_conversions: a loan conversion books its loan from this takeover, with its lot change, in the same transaction' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.kind::text = 'SALE' THEN
    IF NOT EXISTS (SELECT 1 FROM gold_purchases WHERE id = NEW.purchase_id AND takeover_id = t.id)
       OR NOT EXISTS (SELECT 1 FROM gold_lot_changes WHERE id = NEW.lot_change_id AND lot_id = t.gold_lot_id
                       AND kind::text IN ('TO_STOCK', 'TAKEOVER_CONVERSION') AND created_txid = me) THEN
      RAISE EXCEPTION 'takeover_conversions: a sale conversion completes its takeover-lot purchase, with its lot change, in the same transaction' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.kind::text = 'FUNDING' THEN
    IF NOT EXISTS (SELECT 1 FROM takeover_fundings WHERE id = NEW.funding_id AND takeover_id = t.id) OR NEW.lot_change_id IS NOT NULL THEN
      RAISE EXCEPTION 'takeover_conversions: a funding conversion names this takeover''s funding' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.lot_change_id IS NOT NULL OR t.status::text <> 'BACKED_OUT' THEN
    RAISE EXCEPTION 'takeover_conversions: a customer repayment ends a backed-out takeover' USING ERRCODE = 'P0001';
  END IF;
  IF cardinality(NEW.jewel_ids) > 0 AND EXISTS (
       SELECT 1 FROM unnest(NEW.jewel_ids) j WHERE NOT EXISTS (SELECT 1 FROM jewels WHERE id = j AND appraisal_id = NEW.appraisal_id)) THEN
    RAISE EXCEPTION 'takeover_conversions: the converted jewels are the conversion appraisal''s' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER takeover_conversions_before_insert BEFORE INSERT ON takeover_conversions FOR EACH ROW EXECUTE FUNCTION takeover_conversions_before_insert();
--> statement-breakpoint
-- = domain TAKEOVER_FUNDING_STATUS_GRAPH (tested equal).
CREATE FUNCTION takeover_fundings_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  h custody_handovers%ROWTYPE;
  t takeovers%ROWTYPE;
BEGIN
  SELECT * INTO t FROM takeovers WHERE id = NEW.takeover_id;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text <> 'AWAITING' OR NEW.handover_id IS NOT NULL OR t.status::text IN ('CLOSED', 'CANCELLED', 'IN_RECOVERY')
       OR NOT EXISTS (SELECT 1 FROM lenders WHERE id = NEW.new_lender_id AND is_new_lender AND status::text = 'ACTIVE') THEN
      RAISE EXCEPTION 'takeover_fundings: a funding starts awaiting repayment, from an approved new lender, on an open takeover' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.takeover_id, NEW.new_lender_id, NEW.expected_paise, NEW.expected_on, NEW.charge_snapshot, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.takeover_id, OLD.new_lender_id, OLD.expected_paise, OLD.expected_on, OLD.charge_snapshot, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'takeover_fundings: the new lender, expected repayment and charge never change' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.commitment_document_id IS NOT NULL AND NEW.commitment_document_id IS DISTINCT FROM OLD.commitment_document_id THEN
    RAISE EXCEPTION 'takeover_fundings: the commitment is filed once' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT ((OLD.status::text || '>' || NEW.status::text) = ANY (ARRAY[
       'AWAITING>PART_REPAID', 'AWAITING>REPAID', 'AWAITING>LATE', 'AWAITING>CONVERTED_TO_LOAN', 'AWAITING>IN_RECOVERY',
       'PART_REPAID>REPAID', 'PART_REPAID>LATE', 'PART_REPAID>CONVERTED_TO_LOAN', 'PART_REPAID>IN_RECOVERY',
       'LATE>PART_REPAID', 'LATE>REPAID', 'LATE>CONVERTED_TO_LOAN', 'LATE>IN_RECOVERY',
       'IN_RECOVERY>REPAID'])) THEN
    RAISE EXCEPTION 'takeover_fundings: a funding cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'P0001';
  END IF;
  IF NEW.late_level < OLD.late_level THEN
    RAISE EXCEPTION 'takeover_fundings: the late level only rises' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.handover_id IS DISTINCT FROM OLD.handover_id THEN
    SELECT * INTO h FROM custody_handovers WHERE id = NEW.handover_id;
    IF OLD.handover_id IS NOT NULL OR h.purpose::text <> 'TAKEOVER_FUNDING_DELIVERY' OR h.lot_id IS DISTINCT FROM t.gold_lot_id THEN
      RAISE EXCEPTION 'takeover_fundings: the gold is handed over once, by a delivery hand-over of the takeover''s lot' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER takeover_fundings_guard BEFORE INSERT OR UPDATE ON takeover_fundings FOR EACH ROW EXECUTE FUNCTION takeover_fundings_guard();
--> statement-breakpoint
CREATE FUNCTION takeover_funding_repayments_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  me xid8 := pg_current_xact_id();
  f takeover_fundings%ROWTYPE;
  t takeovers%ROWTYPE;
BEGIN
  NEW.created_txid := me;
  SELECT * INTO f FROM takeover_fundings WHERE id = NEW.funding_id;
  SELECT * INTO t FROM takeovers WHERE id = f.takeover_id;
  IF f.status::text IN ('REPAID', 'CONVERTED_TO_LOAN') THEN
    RAISE EXCEPTION 'takeover_funding_repayments: this funding is already settled' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM ledger_transactions WHERE id = NEW.ledger_transaction_id AND kind::text = 'TAKEOVER_FUNDING_REPAYMENT'
                  AND takeover_id = t.id AND created_txid = me) THEN
    RAISE EXCEPTION 'takeover_funding_repayments: a repayment is posted (TAKEOVER_FUNDING_REPAYMENT for its takeover) in the same transaction' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM documents WHERE id = NEW.proof_document_id AND customer_id = t.customer_id AND type::text = 'PAYMENT_PROOF') THEN
    RAISE EXCEPTION 'takeover_funding_repayments: the proof is a payment proof filed for the takeover''s customer' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER takeover_funding_repayments_before_insert BEFORE INSERT ON takeover_funding_repayments FOR EACH ROW EXECUTE FUNCTION takeover_funding_repayments_before_insert();
--> statement-breakpoint
CREATE FUNCTION takeover_payout_failures_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  p payouts%ROWTYPE;
BEGIN
  SELECT * INTO p FROM payouts WHERE id = NEW.payout_id;
  IF p.purpose::text <> 'TAKEOVER_LENDER' OR p.status::text <> 'PAID' OR p.takeover_lender_loan_id IS DISTINCT FROM NEW.lender_loan_id
     OR NOT EXISTS (SELECT 1 FROM ledger_transactions WHERE id = NEW.reversal_transaction_id AND reverses_id = p.ledger_transaction_id
                     AND created_txid = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'takeover_payout_failures: a failed transfer names a paid lender payout and reverses its posting in the same transaction' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER takeover_payout_failures_before_insert BEFORE INSERT ON takeover_payout_failures FOR EACH ROW EXECUTE FUNCTION takeover_payout_failures_before_insert();
--> statement-breakpoint
CREATE FUNCTION takeover_openings_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status::text <> 'PENDING_CONFIRMATION' OR NEW.confirmed_txid IS NOT NULL THEN
      RAISE EXCEPTION 'takeover_openings: an opening record starts waiting for the OH''s confirmation' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status::text <> 'PENDING_CONFIRMATION'
     OR (to_jsonb(NEW) - 'status' - 'confirmed_by' - 'confirmed_at' - 'reject_reason' - 'takeover_id' - 'confirmed_txid' - 'version')
        <> (to_jsonb(OLD) - 'status' - 'confirmed_by' - 'confirmed_at' - 'reject_reason' - 'takeover_id' - 'confirmed_txid' - 'version') THEN
    RAISE EXCEPTION 'takeover_openings: an opening record is confirmed or rejected once; nothing else changes' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status::text <> 'PENDING_CONFIRMATION' AND NOT custody_staff_has_role(NEW.confirmed_by, ARRAY['OH']) THEN
    RAISE EXCEPTION 'takeover_openings: an OH (not the person who recorded it) confirms or rejects an opening takeover' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status::text = 'CONFIRMED' THEN
    NEW.confirmed_txid := pg_current_xact_id();
    IF NOT EXISTS (SELECT 1 FROM takeovers WHERE id = NEW.takeover_id AND is_opening AND customer_id = NEW.customer_id) THEN
      RAISE EXCEPTION 'takeover_openings: confirming creates the customer''s takeover (running at go-live)' USING ERRCODE = 'P0001';
    END IF;
  ELSE
    NEW.confirmed_txid := NULL;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER takeover_openings_guard BEFORE INSERT OR UPDATE ON takeover_openings FOR EACH ROW EXECUTE FUNCTION takeover_openings_guard();
--> statement-breakpoint

-- (10) ---------------------------------------------------------------------------------------------------------------
-- gold_lots_custody_guard (0021) + RELEASE_TO_LENDER: a funded takeover's delivery to the new lender also releases a lot.
CREATE OR REPLACE FUNCTION gold_lots_custody_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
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
         SELECT 1 FROM custody_events WHERE lot_id = NEW.id AND created_txid = me AND kind::text IN ('RELEASE_TO_CUSTOMER', 'RELEASE_TO_LENDER'))) THEN
      RAISE EXCEPTION 'gold_lots: the status changes only with a lot change (or the hand-back to the customer / new lender) in the same transaction' USING ERRCODE = 'P0001';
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
-- custody_events_before_insert (0021) + Stage 5: COLLECTION is a takeover lot's first event, recorded by the runner who
-- then holds it (no hand-over: the lender is not staff); a TAKEOVER_FUNDING_DELIVERY receipt writes RELEASE_TO_LENDER.
CREATE OR REPLACE FUNCTION custody_events_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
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
  IF (NEW.kind::text = 'COLLECTION' AND NOT (NEW.seq = 1 AND l.owner_kind::text = 'TAKEOVER'))
     OR (NEW.seq = 1 AND l.owner_kind::text = 'TAKEOVER' AND NEW.kind::text NOT IN ('COLLECTION', 'OPENING')) THEN
    RAISE EXCEPTION 'custody_events: a takeover lot''s first event is its collection from the lender (or its go-live opening), and only then' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.kind::text = 'COLLECTION' AND (NEW.to_staff_id IS DISTINCT FROM NEW.recorded_by OR l.holder_staff_id IS DISTINCT FROM NEW.recorded_by) THEN
    RAISE EXCEPTION 'custody_events: the runner who collects the gold records the collection and holds the lot' USING ERRCODE = 'P0001';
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
                  WHEN 'TAKEOVER_COLLECTION' THEN 'COLLECTION' WHEN 'TAKEOVER_FUNDING_DELIVERY' THEN 'RELEASE_TO_LENDER' ELSE 'HANDOVER' END;
    IF h.lot_id IS DISTINCT FROM NEW.lot_id OR h.status::text <> 'PENDING_RECEIPT' OR NEW.kind::text <> expected THEN
      RAISE EXCEPTION 'custody_events: this receipt does not match an open hand-over of the lot' USING ERRCODE = 'P0001';
    END IF;
    IF h.jewel_ids IS NOT NULL THEN
      -- 3b final review C-3 (0029, kept here): a part release's hand-back — the jewels leave, the lot (the jewels kept)
      -- stays where it is with its holder; the receiver is still another person on another device.
      IF (NEW.from_kind, NEW.from_location_id, NEW.from_staff_id) IS DISTINCT FROM (h.from_kind, h.from_location_id, h.from_staff_id)
         OR NOT (CASE l.location::text
                   WHEN 'STAFF' THEN NEW.to_kind::text = 'STAFF' AND NEW.to_location_id IS NULL AND NEW.to_staff_id IS NOT DISTINCT FROM l.holder_staff_id
                   ELSE NEW.to_kind::text = 'LOCATION' AND NEW.to_location_id IS NOT DISTINCT FROM l.location_id AND NEW.to_staff_id IS NOT DISTINCT FROM l.holder_staff_id
                 END)
         OR (h.to_staff_id IS NOT NULL AND NEW.recorded_by IS DISTINCT FROM h.to_staff_id)
         OR NEW.recorded_by = h.from_staff_id
         OR NEW.device_id IS NOT DISTINCT FROM h.giver_device_id THEN
        RAISE EXCEPTION 'custody_events: a part hand-back keeps the lot where it is; another person on another device records it' USING ERRCODE = 'P0001';
      END IF;
    ELSIF (NEW.from_kind, NEW.from_location_id, NEW.from_staff_id) IS DISTINCT FROM (h.from_kind, h.from_location_id, h.from_staff_id)
       OR (NEW.to_kind, NEW.to_location_id) IS DISTINCT FROM (h.to_kind, h.to_location_id)
       OR (h.to_staff_id IS NOT NULL AND NEW.recorded_by IS DISTINCT FROM h.to_staff_id)
       OR (NEW.to_kind::text IN ('LOCATION', 'STAFF') AND NEW.to_staff_id IS DISTINCT FROM NEW.recorded_by)
       OR NEW.recorded_by = h.from_staff_id
       OR NEW.device_id IS NOT DISTINCT FROM h.giver_device_id THEN
      RAISE EXCEPTION 'custody_events: the receiver (another person, on another device) records the hand-over as it was started' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.kind::text = 'RELEASE_TO_LENDER' THEN
    RAISE EXCEPTION 'custody_events: gold goes to a new lender only through its delivery hand-over' USING ERRCODE = 'P0001';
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
-- A delivery to the new lender is only for a takeover lot whose takeover has its funding (spec §4.8).
CREATE FUNCTION custody_handovers_takeover_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.purpose::text = 'TAKEOVER_FUNDING_DELIVERY' AND NOT EXISTS (
       SELECT 1 FROM gold_lots l JOIN takeovers t ON t.gold_lot_id = l.id JOIN takeover_fundings f ON f.takeover_id = t.id
        WHERE l.id = NEW.lot_id AND l.owner_kind::text = 'TAKEOVER') THEN
    RAISE EXCEPTION 'custody_handovers: only a funded takeover''s lot is delivered to its new lender' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER custody_handovers_takeover_before_insert BEFORE INSERT ON custody_handovers FOR EACH ROW EXECUTE FUNCTION custody_handovers_takeover_before_insert();
--> statement-breakpoint
-- TAKEOVER_CONVERSION lot changes (spec §4.7): only on a TAKEOVER lot (its takeover collected); a part conversion reduces
-- the reference and names the jewels, the owner stays TAKEOVER; the last changes the owner TAKEOVER → LOAN, naming the
-- loan booked from this takeover (loan_to_id). TO_STOCK of a takeover lot needs its takeover-lot purchase (3b guard).
CREATE FUNCTION gold_lot_changes_takeover_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  l gold_lots%ROWTYPE;
  t takeovers%ROWTYPE;
BEGIN
  IF NEW.kind::text <> 'TAKEOVER_CONVERSION' THEN
    RETURN NEW;
  END IF;
  SELECT * INTO l FROM gold_lots WHERE id = NEW.lot_id;
  SELECT * INTO t FROM takeovers WHERE gold_lot_id = NEW.lot_id;
  IF l.owner_kind::text <> 'TAKEOVER' OR t.id IS NULL OR t.status::text NOT IN ('COLLECTED', 'REAPPRAISED', 'CONVERTING') OR coalesce(cardinality(NEW.jewel_ids), 0) = 0 THEN
    RAISE EXCEPTION 'gold_lot_changes: a takeover conversion moves named jewels of a collected takeover''s lot' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.owner_kind_after IS NULL THEN
    IF NEW.reference_gross_after_mg IS NULL OR NEW.reference_gross_after_mg >= NEW.reference_gross_before_mg OR NEW.status_after IS NOT NULL THEN
      RAISE EXCEPTION 'gold_lot_changes: a part conversion takes weight out of the takeover lot and leaves it with the takeover' USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.owner_kind_after::text <> 'LOAN' OR NEW.loan_to_id IS NULL
        OR NOT EXISTS (SELECT 1 FROM loans WHERE id = NEW.loan_to_id AND takeover_id = t.id) THEN
    RAISE EXCEPTION 'gold_lot_changes: the last takeover conversion makes the lot the loan''s booked from this takeover' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER gold_lot_changes_takeover_before_insert BEFORE INSERT ON gold_lot_changes FOR EACH ROW EXECUTE FUNCTION gold_lot_changes_takeover_before_insert();
--> statement-breakpoint
-- loans_gold_lot_guard (0021) + Stage 5: a loan booked from a takeover takes the takeover's lot with the last
-- TAKEOVER_CONVERSION lot change naming it, in the same transaction.
CREATE OR REPLACE FUNCTION loans_gold_lot_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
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
  IF EXISTS (SELECT 1 FROM gold_lot_changes WHERE lot_id = NEW.gold_lot_id AND kind::text IN ('RENEWAL_REPOINT', 'TAKEOVER_CONVERSION')
              AND loan_to_id = NEW.id AND created_txid = me) THEN
    RETURN NULL;
  END IF;
  IF (TG_OP = 'INSERT' OR OLD.gold_lot_id IS NULL)
     AND EXISTS (SELECT 1 FROM custody_events WHERE lot_id = NEW.gold_lot_id AND kind IN ('INTAKE', 'OPENING') AND created_txid = me) THEN
    RETURN NULL;
  END IF;
  RAISE EXCEPTION 'loans: a loan''s gold lot is set with its INTAKE / OPENING event, a takeover conversion or a renewal, in the same transaction' USING ERRCODE = 'P0001';
END
$$;
--> statement-breakpoint
-- loans.takeover_id: set at insert only, to a takeover of the same customer whose gold is collected.
CREATE FUNCTION loans_takeover_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.takeover_id IS DISTINCT FROM OLD.takeover_id THEN
      RAISE EXCEPTION 'loans: the takeover a loan was booked from is set when it is booked, never later' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.takeover_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM takeovers WHERE id = NEW.takeover_id AND customer_id = NEW.customer_id
          AND status::text IN ('COLLECTED', 'REAPPRAISED', 'CONVERTING')) THEN
    RAISE EXCEPTION 'loans: a loan is booked from a takeover of the same customer whose gold is collected' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER loans_takeover_guard BEFORE INSERT OR UPDATE OF takeover_id ON loans FOR EACH ROW EXECUTE FUNCTION loans_takeover_guard();
--> statement-breakpoint
-- A takeover-lot purchase buys that takeover's lot, for its customer (3b purchase, source TAKEOVER_LOT).
CREATE FUNCTION gold_purchases_takeover_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.takeover_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM takeovers WHERE id = NEW.takeover_id AND customer_id = NEW.customer_id AND gold_lot_id = NEW.lot_id) THEN
    RAISE EXCEPTION 'gold_purchases: a takeover-lot purchase buys that takeover''s lot, for its customer' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.takeover_id IS DISTINCT FROM OLD.takeover_id THEN
    RAISE EXCEPTION 'gold_purchases: the takeover of a purchase never changes' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER gold_purchases_takeover_guard BEFORE INSERT OR UPDATE OF takeover_id, lot_id, customer_id ON gold_purchases FOR EACH ROW EXECUTE FUNCTION gold_purchases_takeover_guard();
--> statement-breakpoint

-- (11) ---------------------------------------------------------------------------------------------------------------
INSERT INTO counters (name, next_value) VALUES ('takeover.ref', 1);
--> statement-breakpoint
INSERT INTO request_types (code) VALUES ('TAKEOVER'), ('TAKEOVER_FUNDING'), ('TAKEOVER_EXCEPTION'), ('TAKEOVER_LOSS'), ('TAKEOVER_PAYMENT_CORRECTION');
--> statement-breakpoint
-- Placeholder chains (= domain DEFAULT_STAGE5_CHAINS, tested equal). Amount limits come from REQUIRED takeover.* settings
-- (refused while unset). No policy ever approves a takeover (SL 5#3). An MD may change a chain (new version).
INSERT INTO approval_chain_versions (request_type, version, definition, note) VALUES
  ('TAKEOVER', 1, '{"schemaVersion":1,"steps":[{"code":"OH_APPROVAL","kind":"APPROVE","permission":"requests.approve.oh","assigneeRole":"OH","slaKey":"approvalOh","when":{"field":"amountPaise","op":"LTE","setting":"takeover.approvalLimits.ohMaxPaise"},"differentFrom":["RAISER","APPRAISER_OF_RECORD"]},{"code":"MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"takeover.approvalLimits.ohMaxPaise"},"differentFrom":["RAISER","APPRAISER_OF_RECORD"]},{"code":"SECOND_MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"takeover.approvalLimits.oneMdMaxPaise"},"differentFrom":["RAISER","APPRAISER_OF_RECORD","MD_APPROVAL"]}]}'::jsonb,
   'Placeholder chain (Stage 5 contracts, 3 Dec 2026): OH up to takeover.approvalLimits, one MD up to its limit, both MDs above. An MD may change it.'),
  ('TAKEOVER_FUNDING', 1, '{"schemaVersion":1,"steps":[{"code":"OH_APPROVAL","kind":"APPROVE","permission":"requests.approve.oh","assigneeRole":"OH","slaKey":"approvalOh","when":{"field":"amountPaise","op":"LTE","setting":"takeover.approvalLimits.fundedOhMaxPaise"},"differentFrom":["RAISER","APPRAISER_OF_RECORD"]},{"code":"MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"takeover.approvalLimits.fundedOhMaxPaise"},"differentFrom":["RAISER","APPRAISER_OF_RECORD"]},{"code":"SECOND_MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"takeover.approvalLimits.fundedOneMdMaxPaise"},"differentFrom":["RAISER","APPRAISER_OF_RECORD","MD_APPROVAL"]}]}'::jsonb,
   'Placeholder chain (Stage 5 contracts, 3 Dec 2026): as TAKEOVER, with the funded limits of takeover.approvalLimits. An MD may change it.'),
  ('TAKEOVER_EXCEPTION', 1, '{"schemaVersion":1,"steps":[{"code":"OH_APPROVAL","kind":"APPROVE","permission":"requests.approve.oh","assigneeRole":"OH","slaKey":"approvalOh","when":{"field":"amountPaise","op":"LTE","setting":"takeover.collectionTolerance.ohMayAcceptUpToPaise"},"differentFrom":["RAISER","APPRAISER_OF_RECORD"]},{"code":"MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"takeover.collectionTolerance.ohMayAcceptUpToPaise"},"differentFrom":["RAISER","APPRAISER_OF_RECORD"]}]}'::jsonb,
   'Placeholder chain (Stage 5 contracts, 3 Dec 2026): the OH accepts a difference up to takeover.collectionTolerance, an MD above. An MD may change it.'),
  ('TAKEOVER_LOSS', 1, '{"schemaVersion":1,"steps":[{"code":"MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":null,"differentFrom":["RAISER","APPRAISER_OF_RECORD"]},{"code":"SECOND_MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"takeover.lossApproval.secondMdAbovePaise"},"differentFrom":["RAISER","APPRAISER_OF_RECORD","MD_APPROVAL"]}]}'::jsonb,
   'Placeholder chain (Stage 5 contracts, 3 Dec 2026): one MD, and a second MD when takeover.lossApproval is BOTH_MDS. An MD may change it.'),
  ('TAKEOVER_PAYMENT_CORRECTION', 1, '{"schemaVersion":1,"steps":[{"code":"OH_APPROVAL","kind":"APPROVE","permission":"requests.approve.oh","assigneeRole":"OH","slaKey":"approvalOh","when":{"field":"amountPaise","op":"LTE","setting":"takeover.approvalLimits.paymentCorrectionMaxPaise"},"differentFrom":["RAISER","APPRAISER_OF_RECORD"]},{"code":"MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"takeover.approvalLimits.paymentCorrectionMaxPaise"},"differentFrom":["RAISER","APPRAISER_OF_RECORD"]}]}'::jsonb,
   'Placeholder chain (Stage 5 contracts, 3 Dec 2026): raised by Accounts (the Accounts Head), the OH up to takeover.approvalLimits.paymentCorrection, an MD above. An MD may change it.');
