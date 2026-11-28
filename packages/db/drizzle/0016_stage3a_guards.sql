-- ===== Stage 3a hand-written guards (append-only tables, two-person, cash limit, balanced ledger) and seed rows =====
-- Append-only: no UPDATE / DELETE / TRUNCATE.
CREATE TRIGGER request_history_no_change BEFORE UPDATE OR DELETE ON request_history FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER request_history_no_truncate BEFORE TRUNCATE ON request_history FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER approvals_no_change BEFORE UPDATE OR DELETE ON approvals FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER approvals_no_truncate BEFORE TRUNCATE ON approvals FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER approval_chain_versions_no_change BEFORE UPDATE OR DELETE ON approval_chain_versions FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER approval_chain_versions_no_truncate BEFORE TRUNCATE ON approval_chain_versions FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER document_template_versions_no_change BEFORE UPDATE OR DELETE ON document_template_versions FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER document_template_versions_no_truncate BEFORE TRUNCATE ON document_template_versions FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER generated_documents_no_change BEFORE UPDATE OR DELETE ON generated_documents FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER generated_documents_no_truncate BEFORE TRUNCATE ON generated_documents FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER ledger_transactions_no_change BEFORE UPDATE OR DELETE ON ledger_transactions FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER ledger_transactions_no_truncate BEFORE TRUNCATE ON ledger_transactions FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER ledger_entries_no_change BEFORE UPDATE OR DELETE ON ledger_entries FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER ledger_entries_no_truncate BEFORE TRUNCATE ON ledger_entries FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER loan_gold_rates_no_change BEFORE UPDATE OR DELETE ON loan_gold_rates FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER loan_gold_rates_no_truncate BEFORE TRUNCATE ON loan_gold_rates FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
-- Never deleted or truncated (rows may be updated through their services).
CREATE TRIGGER gold_lots_no_delete BEFORE DELETE ON gold_lots FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER gold_lots_no_truncate BEFORE TRUNCATE ON gold_lots FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER requests_no_delete BEFORE DELETE ON requests FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER requests_no_truncate BEFORE TRUNCATE ON requests FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER payouts_no_delete BEFORE DELETE ON payouts FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER payouts_no_truncate BEFORE TRUNCATE ON payouts FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER ledger_accounts_no_delete BEFORE DELETE ON ledger_accounts FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER ledger_accounts_no_truncate BEFORE TRUNCATE ON ledger_accounts FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER appraisals_no_delete BEFORE DELETE ON appraisals FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER appraisals_no_truncate BEFORE TRUNCATE ON appraisals FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER jewels_no_truncate BEFORE TRUNCATE ON jewels FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER request_types_no_truncate BEFORE TRUNCATE ON request_types FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
-- An appraisal that is USED or CANCELLED never changes.
CREATE FUNCTION appraisals_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.status IN ('USED', 'CANCELLED') THEN
    RAISE EXCEPTION 'appraisals: a % appraisal cannot be changed', OLD.status USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER appraisals_guard BEFORE UPDATE ON appraisals FOR EACH ROW EXECUTE FUNCTION appraisals_guard();
--> statement-breakpoint
-- Jewels change only while their appraisal is DRAFT. The one exception: booking sets gold_lot_id once (appraisal USED).
-- Once a jewel is in a gold lot it never changes and is never deleted.
CREATE FUNCTION jewels_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  s appraisal_status;
BEGIN
  SELECT status INTO s FROM appraisals WHERE id = (CASE WHEN TG_OP = 'INSERT' THEN NEW.appraisal_id ELSE OLD.appraisal_id END);
  IF TG_OP = 'INSERT' THEN
    IF s IS DISTINCT FROM 'DRAFT' OR NEW.gold_lot_id IS NOT NULL THEN
      RAISE EXCEPTION 'jewels: add jewels only to a draft appraisal' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.gold_lot_id IS NOT NULL THEN
    RAISE EXCEPTION 'jewels: a jewel in a gold lot cannot be changed or deleted' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF s <> 'DRAFT' THEN
      RAISE EXCEPTION 'jewels: remove jewels only from a draft appraisal' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.gold_lot_id IS NOT NULL THEN
    IF s <> 'USED' OR NEW.appraisal_id IS DISTINCT FROM OLD.appraisal_id
       OR (to_jsonb(NEW) - 'gold_lot_id' - 'updated_at' - 'version') <> (to_jsonb(OLD) - 'gold_lot_id' - 'updated_at' - 'version') THEN
      RAISE EXCEPTION 'jewels: booking may only put the jewels of a used appraisal into a gold lot' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF s <> 'DRAFT' OR NEW.appraisal_id IS DISTINCT FROM OLD.appraisal_id THEN
    RAISE EXCEPTION 'jewels: change jewels only on a draft appraisal' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER jewels_guard BEFORE INSERT OR UPDATE OR DELETE ON jewels FOR EACH ROW EXECUTE FUNCTION jewels_guard();
--> statement-breakpoint
-- Two-person on approvals: the raiser comes from the request itself, so CHECK approvals_two_person cannot be bypassed.
CREATE FUNCTION approvals_fill_raiser() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  SELECT raised_by INTO NEW.raiser_staff_id FROM requests WHERE id = NEW.request_id;
  IF NEW.raiser_staff_id IS NULL THEN
    RAISE EXCEPTION 'approvals: request % not found', NEW.request_id USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER approvals_fill_raiser BEFORE INSERT ON approvals FOR EACH ROW EXECUTE FUNCTION approvals_fill_raiser();
--> statement-breakpoint
-- The raiser of a request never changes.
CREATE FUNCTION requests_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.raised_by IS DISTINCT FROM OLD.raised_by OR NEW.type IS DISTINCT FROM OLD.type OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
     OR NEW.ref IS DISTINCT FROM OLD.ref THEN
    RAISE EXCEPTION 'requests: ref, type, customer and raiser cannot change' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status IN ('COMPLETED', 'REJECTED', 'CANCELLED') AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'requests: a closed request cannot be reopened' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER requests_guard BEFORE UPDATE ON requests FOR EACH ROW EXECUTE FUNCTION requests_guard();
--> statement-breakpoint
-- Cash hard block (spec §2.4, parent §7.1): a CASH payout at or above cash.limits.loanCashBlockAtPaise is refused.
-- The limit is the latest stored setting, or the registry default (2000000 = ₹20,000, same as SETTINGS['cash.limits'],
-- tested) when it was never saved. An unreadable stored value fails closed (D6).
CREATE FUNCTION payouts_cash_limit() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  stored jsonb;
  raw text;
  lim bigint;
BEGIN
  IF NEW.mode <> 'CASH' THEN
    RETURN NEW;
  END IF;
  SELECT value INTO stored FROM settings WHERE key = 'cash.limits' ORDER BY version DESC LIMIT 1;
  IF NOT FOUND THEN
    lim := 2000000;
  ELSE
    raw := stored->>'loanCashBlockAtPaise';
    IF raw IS NULL OR raw !~ '^[1-9][0-9]{0,14}$' THEN
      RAISE EXCEPTION 'payouts: the cash limit setting cannot be read; cash payouts are blocked until an MD saves it' USING ERRCODE = 'P0001';
    END IF;
    lim := raw::bigint;
  END IF;
  IF NEW.amount_paise >= lim THEN
    RAISE EXCEPTION 'payouts: a cash payout of % paise is at or above the cash limit of % paise', NEW.amount_paise, lim USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payouts_cash_limit BEFORE INSERT OR UPDATE OF amount_paise, mode ON payouts FOR EACH ROW EXECUTE FUNCTION payouts_cash_limit();
--> statement-breakpoint
-- A PAID or CANCELLED payout never changes; the preparer, request and amount never change.
CREATE FUNCTION payouts_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.status <> 'PREPARED' THEN
    RAISE EXCEPTION 'payouts: a % payout cannot be changed', OLD.status USING ERRCODE = 'P0001';
  END IF;
  IF NEW.prepared_by IS DISTINCT FROM OLD.prepared_by OR NEW.request_id IS DISTINCT FROM OLD.request_id
     OR NEW.amount_paise IS DISTINCT FROM OLD.amount_paise OR NEW.mode IS DISTINCT FROM OLD.mode THEN
    RAISE EXCEPTION 'payouts: prepare a new payout instead of changing who prepared it, the request, amount or mode' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payouts_guard BEFORE UPDATE ON payouts FOR EACH ROW EXECUTE FUNCTION payouts_guard();
--> statement-breakpoint
-- An account's code, type, kind and dimensions never change (postings would change meaning).
CREATE FUNCTION ledger_accounts_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.code IS DISTINCT FROM OLD.code OR NEW.type IS DISTINCT FROM OLD.type OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.concern_id IS DISTINCT FROM OLD.concern_id OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.loan_type IS DISTINCT FROM OLD.loan_type THEN
    RAISE EXCEPTION 'ledger_accounts: only the name and active flag of an account can change' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ledger_accounts_guard BEFORE UPDATE ON ledger_accounts FOR EACH ROW EXECUTE FUNCTION ledger_accounts_guard();
--> statement-breakpoint
-- Double entry: at COMMIT every transaction touched has at least two lines and debits = credits.
CREATE FUNCTION ledger_assert_balanced() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  -- ledger_entries rows carry transaction_id; ledger_transactions rows are the transaction.
  txn uuid := COALESCE(to_jsonb(NEW)->>'transaction_id', to_jsonb(NEW)->>'id')::uuid;
  n integer;
  dr numeric;
  cr numeric;
BEGIN
  SELECT count(*), COALESCE(sum(amount_paise) FILTER (WHERE side = 'DR'), 0), COALESCE(sum(amount_paise) FILTER (WHERE side = 'CR'), 0)
    INTO n, dr, cr FROM ledger_entries WHERE transaction_id = txn;
  IF n < 2 OR dr <> cr THEN
    RAISE EXCEPTION 'ledger: transaction % is not balanced (lines %, debits %, credits %)', txn, n, dr, cr USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ledger_transactions_balanced AFTER INSERT ON ledger_transactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ledger_assert_balanced();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ledger_entries_balanced AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ledger_assert_balanced();
--> statement-breakpoint
-- Counters (loan series rows `loan.series:<CONCERN>:<TYPE>` are created on first use from setting loan.series).
INSERT INTO counters (name, next_value) VALUES ('gold.lot', 1), ('request.ref', 1);
--> statement-breakpoint
INSERT INTO request_types (code) VALUES ('GOLD_LOAN');
--> statement-breakpoint
-- = DEFAULT_GOLD_LOAN_CHAIN in @mmgc/domain (tested).
INSERT INTO approval_chain_versions (request_type, version, definition, note) VALUES ('GOLD_LOAN', 1,
  '{"schemaVersion":1,"steps":[{"code":"APPRAISER_CHECK","kind":"CHECK","permission":"requests.check","assigneeRole":"APPRAISER","slaKey":"appraisalCheck","when":null,"differentFrom":["RAISER"]},{"code":"OH_APPROVAL","kind":"APPROVE","permission":"requests.approve.oh","assigneeRole":"OH","slaKey":"approvalOh","when":{"field":"amountPaise","op":"LTE","setting":"approval.limits.ohMaxPaise"},"differentFrom":["RAISER","APPRAISER_CHECK"]},{"code":"MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"approval.limits.ohMaxPaise"},"differentFrom":["RAISER","APPRAISER_CHECK"]},{"code":"PAYOUT_PREPARE","kind":"PAYOUT_PREPARE","permission":"payout.prepare","assigneeRole":"ACCOUNTS","slaKey":"payoutPrepare","when":null,"differentFrom":["RAISER"]},{"code":"PAYOUT_CHECK","kind":"PAYOUT_CHECK","permission":"payout.check","assigneeRole":"ACCOUNTS","slaKey":"payoutCheck","when":null,"differentFrom":["RAISER","PAYOUT_PREPARE"]}]}'::jsonb,
  'Default chain from the Stage 3a spec; replace with MMGC''s real chain.');
--> statement-breakpoint
-- A clearly marked DRAFT agreement until MMGC's lawyer supplies the wording (renders with a DRAFT watermark).
INSERT INTO document_template_versions (kind, language, version, is_draft, note, body) VALUES ('LOAN_AGREEMENT', 'en', 1, true,
  'DRAFT placeholder wording — not legal text. Replace with the wording from MMGC''s lawyer.',
  E'## DRAFT — Gold loan agreement (not for use until MMGC''s lawyer approves the wording)\n\n'
  || 'This draft records that {{companyLegalName}} ({{companyName}}), {{companyAddress}}, branch {{branchName}}, has given a gold loan to '
  || E'{{customerName}} (customer {{customerCid}}), {{customerAddress}}.\n\n'
  || E'## Loan\n\nLoan number {{loanNo}} dated {{loanDate}}. Principal {{principal}} ({{principalInWords}}). Scheme {{schemeName}}, '
  || E'interest {{interestRate}}, tenure {{tenure}}.\n\n'
  || E'## Gold pledged\n\n{{jewelTable}}\n\nTotal net weight {{totalNetWeight}}, valued at {{metalValue}} at the approved gold rate of {{goldRateDate}}.\n\n'
  || E'## Terms\n\nThe terms of this loan will be written here by MMGC''s lawyer. Until then this document is a DRAFT and is not an agreement.');
