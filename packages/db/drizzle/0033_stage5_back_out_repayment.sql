-- Stage 5 C (3 Dec): the customer's repayment after a back-out (SL 5#20). The money comes in first (a TAKEOVER_CONVERSION
-- posting naming the takeover); the gold, when MMGC collected it, goes back by the RETURN_TO_CUSTOMER hand-over, whose
-- receipt writes the CUSTOMER_REPAID conversion naming that earlier posting and closes money at risk. Gold never collected:
-- the repayment closes it at once.
CREATE OR REPLACE FUNCTION takeover_conversions_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  me xid8 := pg_current_xact_id();
  t takeovers%ROWTYPE;
BEGIN
  NEW.created_txid := me;
  SELECT * INTO t FROM takeovers WHERE id = NEW.takeover_id;
  IF t.status::text NOT IN ('COLLECTED', 'REAPPRAISED', 'CONVERTING', 'BACKED_OUT', 'IN_RECOVERY') THEN
    RAISE EXCEPTION 'takeover_conversions: % has no collected gold to convert', t.ref USING ERRCODE = 'P0001';
  END IF;
  -- 0033: a customer repayment after a back-out names the repayment's posting, made when the money came in (the gold may
  -- go back to the customer later, and that hand-back writes this row).
  IF NEW.ledger_transaction_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM ledger_transactions WHERE id = NEW.ledger_transaction_id AND takeover_id = t.id
          AND (created_txid = me OR (NEW.kind::text = 'CUSTOMER_REPAID' AND kind::text = 'TAKEOVER_CONVERSION'))
          AND kind::text IN ('TAKEOVER_CONVERSION', 'GOLD_PURCHASE', 'DISBURSAL')) THEN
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
CREATE OR REPLACE FUNCTION money_at_risk_close_secured() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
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
  -- 0033: a backed-out takeover whose gold MMGC never collected closes on the customer's repayment (CUSTOMER_REPAID):
  -- the money is back, and the gold never left the lender for MMGC.
  IF (t.gold_lot_id IS NULL AND NOT EXISTS (SELECT 1 FROM takeover_conversions WHERE takeover_id = t.id AND kind::text = 'CUSTOMER_REPAID'))
     OR EXISTS (SELECT 1 FROM gold_lots WHERE id = t.gold_lot_id AND owner_kind::text = 'TAKEOVER' AND status::text <> 'RELEASED') THEN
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
