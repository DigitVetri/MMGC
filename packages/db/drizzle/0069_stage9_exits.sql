ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'STAFF_ADVANCE' BEFORE 'TAKEOVER_PAYOUT';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'FINAL_SETTLEMENT' BEFORE 'TAKEOVER_PAYOUT';--> statement-breakpoint
CREATE TABLE "employee_exits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"last_day" date NOT NULL,
	"reason" text NOT NULL,
	"marked_by" uuid NOT NULL,
	"access_removed_at" timestamp with time zone,
	"status" text DEFAULT 'CLEARING' NOT NULL,
	"settlement_items" jsonb,
	"settlement_net_paise" bigint,
	"prepared_by" uuid,
	"approved_by" uuid,
	"pay_prepared_by" uuid,
	"pay_checked_by" uuid,
	"payment_account_id" uuid,
	"payment_ref" text,
	"transaction_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employee_exits_employee_id_unique" UNIQUE("employee_id"),
	CONSTRAINT "employee_exits_kind" CHECK ("employee_exits"."kind" IN ('RESIGNATION', 'TERMINATION', 'ABSCONDING', 'RETIREMENT', 'DEATH')),
	CONSTRAINT "employee_exits_status" CHECK ("employee_exits"."status" IN ('CLEARING', 'PREPARED', 'APPROVED', 'PAID')),
	CONSTRAINT "employee_exits_approver" CHECK ("employee_exits"."approved_by" IS NULL OR "employee_exits"."approved_by" <> "employee_exits"."prepared_by"),
	CONSTRAINT "employee_exits_payers" CHECK ("employee_exits"."pay_checked_by" IS NULL OR "employee_exits"."pay_checked_by" <> "employee_exits"."pay_prepared_by"),
	CONSTRAINT "employee_exits_net" CHECK ("employee_exits"."settlement_net_paise" IS NULL OR "employee_exits"."settlement_net_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "exit_clearances" (
	"exit_id" uuid NOT NULL,
	"desk" text NOT NULL,
	"done_by" uuid,
	"done_at" timestamp with time zone,
	"note" text,
	CONSTRAINT "exit_clearances_exit_id_desk_pk" PRIMARY KEY("exit_id","desk"),
	CONSTRAINT "exit_clearances_desk" CHECK ("exit_clearances"."desk" IN ('HEAD', 'LOCKER', 'ACCOUNTS', 'IT', 'HR')),
	CONSTRAINT "exit_clearances_done" CHECK (("exit_clearances"."done_by" IS NULL) = ("exit_clearances"."done_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "expense_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"category" text NOT NULL,
	"spent_on" date NOT NULL,
	"amount_paise" bigint NOT NULL,
	"bill_no" text,
	"note" text NOT NULL,
	"status" text DEFAULT 'SUBMITTED' NOT NULL,
	"created_by" uuid NOT NULL,
	"decided_by" uuid,
	"decided_note" text,
	"payroll_run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_claims_amount" CHECK ("expense_claims"."amount_paise" > 0),
	CONSTRAINT "expense_claims_status" CHECK ("expense_claims"."status" IN ('SUBMITTED', 'APPROVED', 'REJECTED')),
	CONSTRAINT "expense_claims_decider" CHECK ("expense_claims"."decided_by" IS NULL OR "expense_claims"."decided_by" <> "expense_claims"."created_by")
);
--> statement-breakpoint
CREATE TABLE "staff_advances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"amount_paise" bigint NOT NULL,
	"months" integer NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'REQUESTED' NOT NULL,
	"requested_by" uuid NOT NULL,
	"decided_by" uuid,
	"decided_note" text,
	"pay_prepared_by" uuid,
	"pay_checked_by" uuid,
	"payment_account_id" uuid,
	"payment_ref" text,
	"transaction_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_advances_amount" CHECK ("staff_advances"."amount_paise" > 0 AND "staff_advances"."months" BETWEEN 1 AND 60),
	CONSTRAINT "staff_advances_status" CHECK ("staff_advances"."status" IN ('REQUESTED', 'APPROVED', 'REJECTED', 'PAID')),
	CONSTRAINT "staff_advances_decider" CHECK ("staff_advances"."decided_by" IS NULL OR "staff_advances"."decided_by" <> "staff_advances"."requested_by"),
	CONSTRAINT "staff_advances_payers" CHECK ("staff_advances"."pay_checked_by" IS NULL OR "staff_advances"."pay_checked_by" <> "staff_advances"."pay_prepared_by"),
	CONSTRAINT "staff_advances_paid" CHECK (("staff_advances"."status" = 'PAID') = ("staff_advances"."transaction_id" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "employee_exits" ADD CONSTRAINT "employee_exits_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_exits" ADD CONSTRAINT "employee_exits_marked_by_staff_id_fk" FOREIGN KEY ("marked_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_exits" ADD CONSTRAINT "employee_exits_prepared_by_staff_id_fk" FOREIGN KEY ("prepared_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_exits" ADD CONSTRAINT "employee_exits_approved_by_staff_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_exits" ADD CONSTRAINT "employee_exits_pay_prepared_by_staff_id_fk" FOREIGN KEY ("pay_prepared_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_exits" ADD CONSTRAINT "employee_exits_pay_checked_by_staff_id_fk" FOREIGN KEY ("pay_checked_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_clearances" ADD CONSTRAINT "exit_clearances_exit_id_employee_exits_id_fk" FOREIGN KEY ("exit_id") REFERENCES "public"."employee_exits"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_clearances" ADD CONSTRAINT "exit_clearances_done_by_staff_id_fk" FOREIGN KEY ("done_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_claims" ADD CONSTRAINT "expense_claims_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_claims" ADD CONSTRAINT "expense_claims_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_claims" ADD CONSTRAINT "expense_claims_decided_by_staff_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_claims" ADD CONSTRAINT "expense_claims_payroll_run_id_payroll_runs_id_fk" FOREIGN KEY ("payroll_run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_advances" ADD CONSTRAINT "staff_advances_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_advances" ADD CONSTRAINT "staff_advances_requested_by_staff_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_advances" ADD CONSTRAINT "staff_advances_decided_by_staff_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_advances" ADD CONSTRAINT "staff_advances_pay_prepared_by_staff_id_fk" FOREIGN KEY ("pay_prepared_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_advances" ADD CONSTRAINT "staff_advances_pay_checked_by_staff_id_fk" FOREIGN KEY ("pay_checked_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "expense_claims_one_bill" ON "expense_claims" USING btree ("employee_id","bill_no","spent_on") WHERE "expense_claims"."bill_no" IS NOT NULL AND "expense_claims"."status" <> 'REJECTED';--> statement-breakpoint
-- Never deleted; once decided an advance's figures never change; PAID is final.
CREATE FUNCTION staff_advances_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'staff_advances: never deleted' USING ERRCODE = 'P0001'; END IF;
  IF (NEW.employee_id, NEW.amount_paise, NEW.months, NEW.requested_by) IS DISTINCT FROM (OLD.employee_id, OLD.amount_paise, OLD.months, OLD.requested_by)
     OR OLD.status IN ('REJECTED', 'PAID')
     OR NOT ((OLD.status, NEW.status) IN (('REQUESTED', 'APPROVED'), ('REQUESTED', 'REJECTED'), ('APPROVED', 'APPROVED'), ('APPROVED', 'PAID'))) THEN
    RAISE EXCEPTION 'staff_advances: an advance only moves forward and its figures never change' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER staff_advances_guard BEFORE UPDATE OR DELETE ON staff_advances FOR EACH ROW EXECUTE FUNCTION staff_advances_guard();
--> statement-breakpoint
-- Never deleted; the amount never changes; decided once.
CREATE FUNCTION expense_claims_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'expense_claims: never deleted' USING ERRCODE = 'P0001'; END IF;
  IF (NEW.employee_id, NEW.amount_paise, NEW.spent_on, NEW.category, NEW.created_by) IS DISTINCT FROM (OLD.employee_id, OLD.amount_paise, OLD.spent_on, OLD.category, OLD.created_by)
     OR (OLD.status <> 'SUBMITTED' AND NEW.status <> OLD.status) THEN
    RAISE EXCEPTION 'expense_claims: a claim''s amount never changes and it is decided once' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER expense_claims_guard BEFORE UPDATE OR DELETE ON expense_claims FOR EACH ROW EXECUTE FUNCTION expense_claims_guard();
--> statement-breakpoint
-- Exits: never deleted; CLEARING → PREPARED → APPROVED → PAID (HR may re-prepare while PREPARED); approved only once every
-- desk has cleared.
CREATE FUNCTION employee_exits_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'employee_exits: never deleted' USING ERRCODE = 'P0001'; END IF;
  IF NEW.employee_id <> OLD.employee_id OR NEW.kind <> OLD.kind OR NEW.marked_by <> OLD.marked_by OR OLD.status = 'PAID'
     OR NOT ((OLD.status, NEW.status) IN (('CLEARING', 'CLEARING'), ('CLEARING', 'PREPARED'), ('PREPARED', 'PREPARED'), ('PREPARED', 'APPROVED'), ('APPROVED', 'APPROVED'), ('APPROVED', 'PAID'))) THEN
    RAISE EXCEPTION 'employee_exits: an exit only moves forward' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status IN ('APPROVED') AND (NEW.settlement_items IS DISTINCT FROM OLD.settlement_items OR NEW.settlement_net_paise IS DISTINCT FROM OLD.settlement_net_paise) THEN
    RAISE EXCEPTION 'employee_exits: an approved settlement never changes' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status = 'APPROVED' AND OLD.status = 'PREPARED' AND EXISTS (SELECT 1 FROM exit_clearances WHERE exit_id = NEW.id AND done_at IS NULL) THEN
    RAISE EXCEPTION 'employee_exits: every desk must clear before the settlement is approved' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER employee_exits_guard BEFORE UPDATE OR DELETE ON employee_exits FOR EACH ROW EXECUTE FUNCTION employee_exits_guard();
--> statement-breakpoint
-- Clearances: never deleted; cleared once.
CREATE FUNCTION exit_clearances_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.done_at IS NOT NULL THEN RAISE EXCEPTION 'exit_clearances: cleared once, never removed' USING ERRCODE = 'P0001'; END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER exit_clearances_guard BEFORE UPDATE OR DELETE ON exit_clearances FOR EACH ROW EXECUTE FUNCTION exit_clearances_guard();
