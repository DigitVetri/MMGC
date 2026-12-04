ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'EXPENSE' BEFORE 'TAKEOVER_PAYOUT';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'TRANSFER' BEFORE 'TAKEOVER_PAYOUT';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'JOURNAL' BEFORE 'TAKEOVER_PAYOUT';--> statement-breakpoint
CREATE TABLE "expenses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"vendor_id" uuid,
	"head_account_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"concern_id" uuid,
	"bill_no" text,
	"bill_date" date NOT NULL,
	"amount_paise" bigint NOT NULL,
	"description" text NOT NULL,
	"bill_file_key" text NOT NULL,
	"status" text DEFAULT 'SUBMITTED' NOT NULL,
	"approver_level" text NOT NULL,
	"submitted_by" uuid NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"rejected_by" uuid,
	"reject_reason" text,
	"paid_by" uuid,
	"paid_at" timestamp with time zone,
	"paid_from_account_id" uuid,
	"payment_ref" text,
	"ledger_transaction_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expenses_amount" CHECK ("expenses"."amount_paise" > 0),
	CONSTRAINT "expenses_status" CHECK ("expenses"."status" IN ('SUBMITTED', 'APPROVED', 'REJECTED', 'PAID')),
	CONSTRAINT "expenses_level" CHECK ("expenses"."approver_level" IN ('ACCOUNTS_HEAD', 'OH', 'MD')),
	CONSTRAINT "expenses_two_person" CHECK (("expenses"."approved_by" IS NULL OR "expenses"."approved_by" <> "expenses"."submitted_by") AND ("expenses"."rejected_by" IS NULL OR "expenses"."rejected_by" <> "expenses"."submitted_by") AND ("expenses"."paid_by" IS NULL OR "expenses"."paid_by" <> "expenses"."submitted_by")),
	CONSTRAINT "expenses_approved" CHECK (("expenses"."status" IN ('APPROVED', 'PAID')) = ("expenses"."approved_by" IS NOT NULL)),
	CONSTRAINT "expenses_paid" CHECK (("expenses"."status" = 'PAID') = ("expenses"."paid_by" IS NOT NULL AND "expenses"."ledger_transaction_id" IS NOT NULL AND "expenses"."paid_from_account_id" IS NOT NULL)),
	CONSTRAINT "expenses_rejected" CHECK (("expenses"."status" = 'REJECTED') = ("expenses"."rejected_by" IS NOT NULL AND length(trim(coalesce("expenses"."reject_reason", ''))) >= 3))
);
--> statement-breakpoint
CREATE TABLE "manual_journals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"business_date" date NOT NULL,
	"branch_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"document_key" text NOT NULL,
	"lines" jsonb NOT NULL,
	"total_paise" bigint NOT NULL,
	"needs_oh" boolean NOT NULL,
	"status" text DEFAULT 'PREPARED' NOT NULL,
	"prepared_by" uuid NOT NULL,
	"checked_by" uuid,
	"checked_at" timestamp with time zone,
	"oh_approved_by" uuid,
	"oh_approved_at" timestamp with time zone,
	"rejected_by" uuid,
	"reject_reason" text,
	"ledger_transaction_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "manual_journals_kind" CHECK ("manual_journals"."kind" IN ('TRANSFER', 'ADJUSTMENT', 'JOURNAL')),
	CONSTRAINT "manual_journals_status" CHECK ("manual_journals"."status" IN ('PREPARED', 'CHECKED', 'POSTED', 'REJECTED')),
	CONSTRAINT "manual_journals_total" CHECK ("manual_journals"."total_paise" > 0),
	CONSTRAINT "manual_journals_reason" CHECK (length(trim("manual_journals"."reason")) >= 3),
	CONSTRAINT "manual_journals_two_person" CHECK (("manual_journals"."checked_by" IS NULL OR "manual_journals"."checked_by" <> "manual_journals"."prepared_by") AND ("manual_journals"."oh_approved_by" IS NULL OR "manual_journals"."oh_approved_by" <> "manual_journals"."prepared_by") AND ("manual_journals"."rejected_by" IS NULL OR "manual_journals"."rejected_by" <> "manual_journals"."prepared_by")),
	CONSTRAINT "manual_journals_posted" CHECK (("manual_journals"."status" = 'POSTED') = ("manual_journals"."ledger_transaction_id" IS NOT NULL) AND ("manual_journals"."status" <> 'POSTED' OR ("manual_journals"."checked_by" IS NOT NULL AND (NOT "manual_journals"."needs_oh" OR "manual_journals"."oh_approved_by" IS NOT NULL)))),
	CONSTRAINT "manual_journals_rejected" CHECK (("manual_journals"."status" = 'REJECTED') = ("manual_journals"."rejected_by" IS NOT NULL AND length(trim(coalesce("manual_journals"."reject_reason", ''))) >= 3))
);
--> statement-breakpoint
CREATE TABLE "vendors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"pan" text,
	"gstin" text,
	"phone" text,
	"added_by" uuid NOT NULL,
	"verified_by" uuid,
	"verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendors_verifier" CHECK (("vendors"."verified_by" IS NULL) = ("vendors"."verified_at" IS NULL) AND ("vendors"."verified_by" IS NULL OR "vendors"."verified_by" <> "vendors"."added_by")),
	CONSTRAINT "vendors_name" CHECK (length(trim("vendors"."name")) >= 2)
);
--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_head_account_id_ledger_accounts_id_fk" FOREIGN KEY ("head_account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_concern_id_concerns_id_fk" FOREIGN KEY ("concern_id") REFERENCES "public"."concerns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_submitted_by_staff_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_approved_by_staff_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_rejected_by_staff_id_fk" FOREIGN KEY ("rejected_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_paid_by_staff_id_fk" FOREIGN KEY ("paid_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_paid_from_account_id_ledger_accounts_id_fk" FOREIGN KEY ("paid_from_account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_ledger_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("ledger_transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_journals" ADD CONSTRAINT "manual_journals_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_journals" ADD CONSTRAINT "manual_journals_prepared_by_staff_id_fk" FOREIGN KEY ("prepared_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_journals" ADD CONSTRAINT "manual_journals_checked_by_staff_id_fk" FOREIGN KEY ("checked_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_journals" ADD CONSTRAINT "manual_journals_oh_approved_by_staff_id_fk" FOREIGN KEY ("oh_approved_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_journals" ADD CONSTRAINT "manual_journals_rejected_by_staff_id_fk" FOREIGN KEY ("rejected_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_journals" ADD CONSTRAINT "manual_journals_ledger_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("ledger_transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_added_by_staff_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_verified_by_staff_id_fk" FOREIGN KEY ("verified_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "expenses_bill_uq" ON "expenses" USING btree ("vendor_id",lower(trim("bill_no")),"amount_paise") WHERE "expenses"."vendor_id" IS NOT NULL AND "expenses"."bill_no" IS NOT NULL AND "expenses"."status" <> 'REJECTED';--> statement-breakpoint
CREATE INDEX "expenses_status_idx" ON "expenses" USING btree ("status","branch_id");--> statement-breakpoint
CREATE INDEX "manual_journals_status_idx" ON "manual_journals" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "vendors_name_uq" ON "vendors" USING btree (lower(trim("name")));--> statement-breakpoint
CREATE FUNCTION expenses_journals_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION '%: never deleted', TG_TABLE_NAME USING ERRCODE = 'P0001'; END IF;
  IF TG_TABLE_NAME = 'expenses' THEN
    IF NOT ((OLD.status, NEW.status) IN (('SUBMITTED', 'APPROVED'), ('SUBMITTED', 'REJECTED'), ('APPROVED', 'PAID'))) THEN
      RAISE EXCEPTION 'expenses: % cannot become %', OLD.status, NEW.status USING ERRCODE = 'P0001';
    END IF;
    IF (NEW.vendor_id, NEW.head_account_id, NEW.branch_id, NEW.concern_id, NEW.bill_no, NEW.bill_date, NEW.amount_paise, NEW.bill_file_key, NEW.submitted_by, NEW.approver_level)
       IS DISTINCT FROM (OLD.vendor_id, OLD.head_account_id, OLD.branch_id, OLD.concern_id, OLD.bill_no, OLD.bill_date, OLD.amount_paise, OLD.bill_file_key, OLD.submitted_by, OLD.approver_level) THEN
      RAISE EXCEPTION 'expenses: the bill never changes once submitted' USING ERRCODE = 'P0001';
    END IF;
  ELSIF TG_TABLE_NAME = 'manual_journals' THEN
    IF NOT ((OLD.status, NEW.status) IN (('PREPARED', 'CHECKED'), ('PREPARED', 'POSTED'), ('CHECKED', 'POSTED'), ('PREPARED', 'REJECTED'), ('CHECKED', 'REJECTED'))) THEN
      RAISE EXCEPTION 'manual_journals: % cannot become %', OLD.status, NEW.status USING ERRCODE = 'P0001';
    END IF;
    IF (NEW.kind, NEW.business_date, NEW.branch_id, NEW.reason, NEW.document_key, NEW.lines, NEW.total_paise, NEW.needs_oh, NEW.prepared_by)
       IS DISTINCT FROM (OLD.kind, OLD.business_date, OLD.branch_id, OLD.reason, OLD.document_key, OLD.lines, OLD.total_paise, OLD.needs_oh, OLD.prepared_by) THEN
      RAISE EXCEPTION 'manual_journals: the entry never changes once prepared' USING ERRCODE = 'P0001';
    END IF;
  ELSIF TG_TABLE_NAME = 'vendors' THEN
    IF (NEW.name, NEW.pan, NEW.gstin, NEW.added_by) IS DISTINCT FROM (OLD.name, OLD.pan, OLD.gstin, OLD.added_by) AND OLD.verified_by IS NOT NULL THEN
      RAISE EXCEPTION 'vendors: a verified vendor''s details never change' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER expenses_guard BEFORE UPDATE OR DELETE ON expenses FOR EACH ROW EXECUTE FUNCTION expenses_journals_guard();
--> statement-breakpoint
CREATE TRIGGER manual_journals_guard BEFORE UPDATE OR DELETE ON manual_journals FOR EACH ROW EXECUTE FUNCTION expenses_journals_guard();
--> statement-breakpoint
CREATE TRIGGER vendors_guard BEFORE UPDATE OR DELETE ON vendors FOR EACH ROW EXECUTE FUNCTION expenses_journals_guard();
