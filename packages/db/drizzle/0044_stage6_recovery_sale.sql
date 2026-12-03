CREATE TYPE "public"."recovery_sale_method" AS ENUM('AUCTION', 'QUOTES', 'OWN_STOCK');--> statement-breakpoint
CREATE TYPE "public"."recovery_sale_status" AS ENUM('AWAITING_DELIVERY', 'DELIVERED', 'IN_STOCK');--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'RECOVERY_SALE';--> statement-breakpoint
ALTER TYPE "public"."lot_change_kind" ADD VALUE 'RECOVERY_SALE';--> statement-breakpoint
ALTER TYPE "public"."credit_entry_source" ADD VALUE 'RECOVERY_SURPLUS';--> statement-breakpoint
CREATE TABLE "recovery_sales" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"case_id" uuid NOT NULL,
	"loan_id" uuid NOT NULL,
	"lot_id" uuid NOT NULL,
	"method" "recovery_sale_method" NOT NULL,
	"buyer_name" text NOT NULL,
	"buyer_id_ref" text,
	"buyer_phone" text,
	"connected_buyer" boolean NOT NULL,
	"bidders" integer NOT NULL,
	"price_paise" bigint NOT NULL,
	"reserve_paise" bigint NOT NULL,
	"sold_on" date NOT NULL,
	"proceeds_account_id" uuid,
	"reference" text,
	"interest_paise" bigint NOT NULL,
	"penal_paise" bigint NOT NULL,
	"principal_paise" bigint NOT NULL,
	"surplus_paise" bigint NOT NULL,
	"shortfall_paise" bigint NOT NULL,
	"ledger_transaction_id" uuid NOT NULL,
	"status" "recovery_sale_status" NOT NULL,
	"note" text,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_txid" "xid8" DEFAULT pg_current_xact_id() NOT NULL,
	CONSTRAINT "recovery_sales_price" CHECK ("recovery_sales"."price_paise" > 0 AND "recovery_sales"."price_paise" >= "recovery_sales"."reserve_paise" AND "recovery_sales"."bidders" >= 1),
	CONSTRAINT "recovery_sales_adds_up" CHECK ("recovery_sales"."price_paise" = "recovery_sales"."interest_paise" + "recovery_sales"."penal_paise" + "recovery_sales"."principal_paise" + "recovery_sales"."surplus_paise"
      AND "recovery_sales"."interest_paise" >= 0 AND "recovery_sales"."penal_paise" >= 0 AND "recovery_sales"."principal_paise" >= 0 AND "recovery_sales"."surplus_paise" >= 0 AND "recovery_sales"."shortfall_paise" >= 0
      AND ("recovery_sales"."surplus_paise" = 0 OR "recovery_sales"."shortfall_paise" = 0)),
	CONSTRAINT "recovery_sales_proceeds" CHECK (("recovery_sales"."method" = 'OWN_STOCK') = ("recovery_sales"."proceeds_account_id" IS NULL)),
	CONSTRAINT "recovery_sales_stock" CHECK (("recovery_sales"."method" = 'OWN_STOCK') = ("recovery_sales"."status" = 'IN_STOCK'))
);
--> statement-breakpoint
ALTER TABLE "customer_credit_entries" DROP CONSTRAINT "customer_credit_entries_sign";--> statement-breakpoint
ALTER TABLE "recovery_sales" ADD CONSTRAINT "recovery_sales_case_id_recovery_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."recovery_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_sales" ADD CONSTRAINT "recovery_sales_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_sales" ADD CONSTRAINT "recovery_sales_lot_id_gold_lots_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."gold_lots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_sales" ADD CONSTRAINT "recovery_sales_proceeds_account_id_ledger_accounts_id_fk" FOREIGN KEY ("proceeds_account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_sales" ADD CONSTRAINT "recovery_sales_ledger_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("ledger_transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_sales" ADD CONSTRAINT "recovery_sales_recorded_by_staff_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recovery_sales_one_per_case" ON "recovery_sales" USING btree ("case_id");--> statement-breakpoint
ALTER TABLE "customer_credit_entries" ADD CONSTRAINT "customer_credit_entries_sign" CHECK ("customer_credit_entries"."source"::text = 'REVERSAL' OR ("customer_credit_entries"."delta_paise" > 0) = ("customer_credit_entries"."source"::text IN ('PAYMENT_EXCESS', 'RECOVERY_SURPLUS')));--> statement-breakpoint
-- Stage 6 · E2 (hand-written). A recovery sale is never deleted and its figures never change (only AWAITING_DELIVERY →
-- DELIVERED, with the hand-over); a lot leaves its loan by RECOVERY_SALE only with its sale recorded in the same
-- transaction (owner STOCK, FOR_SALE); a case's SALE step needs its sale.
CREATE FUNCTION recovery_sales_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'recovery_sales: a recovery sale is never deleted' USING ERRCODE = 'P0001';
  END IF;
  IF (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status')
     OR NOT (NEW.status = OLD.status OR (OLD.status::text = 'AWAITING_DELIVERY' AND NEW.status::text = 'DELIVERED')) THEN
    RAISE EXCEPTION 'recovery_sales: a recorded sale does not change (only its delivery to the buyer is recorded)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER recovery_sales_guard BEFORE UPDATE OR DELETE ON recovery_sales FOR EACH ROW EXECUTE FUNCTION recovery_sales_guard();--> statement-breakpoint
CREATE TRIGGER recovery_sales_no_truncate BEFORE TRUNCATE ON recovery_sales FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();--> statement-breakpoint
CREATE FUNCTION gold_lot_changes_recovery_before_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.kind::text <> 'RECOVERY_SALE' THEN
    RETURN NEW;
  END IF;
  IF NEW.owner_kind_after IS DISTINCT FROM 'STOCK' OR NEW.status_after::text IS DISTINCT FROM 'FOR_SALE' OR NOT EXISTS (
       SELECT 1 FROM recovery_sales WHERE lot_id = NEW.lot_id AND created_txid = pg_current_xact_id()) THEN
    RAISE EXCEPTION 'gold_lot_changes: a lot leaves its loan by a recovery sale only with the sale recorded (owner STOCK, for sale)' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER gold_lot_changes_recovery_before_insert BEFORE INSERT ON gold_lot_changes FOR EACH ROW EXECUTE FUNCTION gold_lot_changes_recovery_before_insert();--> statement-breakpoint
CREATE FUNCTION recovery_steps_sale_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.kind::text = 'SALE' AND NOT EXISTS (SELECT 1 FROM recovery_sales WHERE case_id = NEW.case_id) THEN
    RAISE EXCEPTION 'recovery_steps: the SALE step is recorded with the sale' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER recovery_steps_sale_guard BEFORE INSERT ON recovery_steps FOR EACH ROW EXECUTE FUNCTION recovery_steps_sale_guard();
--> statement-breakpoint
CREATE FUNCTION loan_events_recovery_sale() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.kind::text = 'ADJUSTMENT_IN' AND NEW.payload->>'reason' = 'RECOVERY_SALE' AND NOT EXISTS (
    SELECT 1 FROM recovery_sales s WHERE s.id::text = NEW.payload->>'recoverySaleId' AND s.loan_id = NEW.loan_id AND s.id::text = NEW.payload->>'requestId') THEN
    RAISE EXCEPTION 'loan_events: a recovery-sale settlement names the recovery sale of this loan' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER loan_events_recovery_sale BEFORE INSERT ON loan_events FOR EACH ROW EXECUTE FUNCTION loan_events_recovery_sale();
