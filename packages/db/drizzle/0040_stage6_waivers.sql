ALTER TYPE "public"."account_kind" ADD VALUE 'INTEREST_WAIVED';--> statement-breakpoint
ALTER TABLE "ledger_accounts" DROP CONSTRAINT "ledger_accounts_kind_type";--> statement-breakpoint
ALTER TABLE "ledger_accounts" DROP CONSTRAINT "ledger_accounts_loan_dims";--> statement-breakpoint
DROP INDEX "ledger_transactions_one_posting_per_source";--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_transactions_one_posting_per_source" ON "ledger_transactions" USING btree ("kind","source_type","source_id") WHERE "ledger_transactions"."source_id" IS NOT NULL AND "ledger_transactions"."kind" NOT IN ('DISBURSAL', 'REVERSAL', 'ADJUSTMENT', 'OPENING_BALANCE');--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_kind_type" CHECK ("ledger_accounts"."kind"::text = 'OTHER'
      OR ("ledger_accounts"."kind"::text IN ('CASH', 'BANK', 'LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE', 'STOCK_GOLD', 'PENAL_RECEIVABLE', 'FEE_RECEIVABLE', 'TAKEOVER_RECEIVABLE') AND "ledger_accounts"."type"::text = 'ASSET')
      OR ("ledger_accounts"."kind"::text IN ('IPM', 'SUSPENSE') AND "ledger_accounts"."type"::text IN ('ASSET', 'LIABILITY'))
      OR ("ledger_accounts"."kind"::text IN ('INTEREST_INCOME', 'PENAL_INCOME', 'FEE_INCOME', 'INTEREST_WAIVED') AND "ledger_accounts"."type"::text = 'INCOME')
      OR ("ledger_accounts"."kind"::text IN ('CUSTOMER_PAYABLE', 'GST_PAYABLE') AND "ledger_accounts"."type"::text = 'LIABILITY')
      OR ("ledger_accounts"."kind"::text = 'ROUNDING' AND "ledger_accounts"."type"::text IN ('INCOME', 'EXPENSE')));--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_loan_dims" CHECK ("ledger_accounts"."kind"::text NOT IN ('LOAN_PRINCIPAL', 'INTEREST_RECEIVABLE', 'INTEREST_INCOME', 'PENAL_INCOME', 'PENAL_RECEIVABLE', 'FEE_RECEIVABLE', 'INTEREST_WAIVED')
      OR ("ledger_accounts"."concern_id" IS NOT NULL AND "ledger_accounts"."loan_type" IS NOT NULL));--> statement-breakpoint
-- Stage 6 · F (hand-written). The WAIVER request type and its placeholder chain: the OH up to waivers.approvals (a REQUIRED
-- setting, refused while unset), an MD above. An MD may change it (a new version).
INSERT INTO request_types (code) VALUES ('WAIVER');--> statement-breakpoint
INSERT INTO approval_chain_versions (request_type, version, definition, note) VALUES
  ('WAIVER', 1, '{"schemaVersion":1,"steps":[{"code":"OH_APPROVAL","kind":"APPROVE","permission":"requests.approve.oh","assigneeRole":"OH","slaKey":"approvalOh","when":{"field":"amountPaise","op":"LTE","setting":"waivers.approvals.ohMaxPaise"},"differentFrom":["RAISER"]},{"code":"MD_APPROVAL","kind":"APPROVE","permission":"requests.approve.md","assigneeRole":"MD","slaKey":"approvalMd","when":{"field":"amountPaise","op":"GT","setting":"waivers.approvals.ohMaxPaise"},"differentFrom":["RAISER"]}]}'::jsonb,
   'Placeholder chain (Stage 6, 3 Dec 2026): the OH up to waivers.approvals, an MD above (MMGC 6.194 may add a department-head level). An MD may change it.');--> statement-breakpoint
-- A WAIVER loan event: principal 0, interest = the payload's; it names the loan's COMPLETED WAIVER request; once per request.
CREATE UNIQUE INDEX loan_events_one_waiver_per_request ON loan_events ((payload->>'requestId')) WHERE kind = 'WAIVER';--> statement-breakpoint
CREATE FUNCTION loan_events_waiver_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.kind::text <> 'WAIVER' THEN RETURN NEW; END IF;
  IF NEW.principal_paise <> 0 OR NEW.interest_paise::text <> COALESCE(NEW.payload->>'interestPaise', '') THEN
    RAISE EXCEPTION 'loan_events: a waiver''s amounts do not match its details' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM requests r WHERE r.id::text = NEW.payload->>'requestId' AND r.type = 'WAIVER' AND r.status::text = 'COMPLETED'
                 AND r.loan_id = NEW.loan_id AND r.withdrawn_at IS NULL) THEN
    RAISE EXCEPTION 'loan_events: a waiver is posted only with its approved WAIVER request' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER loan_events_waiver_guard BEFORE INSERT ON loan_events FOR EACH ROW EXECUTE FUNCTION loan_events_waiver_guard();
