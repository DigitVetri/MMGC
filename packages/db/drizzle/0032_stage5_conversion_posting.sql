-- Stage 5 C (3 Dec): a loan conversion posts ONE transaction — the loan's DISBURSAL naming the takeover (Dr loan principal /
-- Cr takeover receivable + fee + GST + the extra-cash source). Two postings (DISBURSAL + TAKEOVER_CONVERSION) cannot
-- both be non-empty when there is no fee and no extra cash, so the conversion may name the loan's DISBURSAL posting.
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
  IF NEW.ledger_transaction_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM ledger_transactions WHERE id = NEW.ledger_transaction_id AND takeover_id = t.id AND created_txid = me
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
