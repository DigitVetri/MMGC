CREATE TABLE "cash_counts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"close_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"denominations" jsonb NOT NULL,
	"total_paise" bigint NOT NULL,
	"counted_by" uuid NOT NULL,
	"witness_by" uuid,
	"witnessed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cash_counts_total" CHECK ("cash_counts"."total_paise" >= 0),
	CONSTRAINT "cash_counts_witness" CHECK (("cash_counts"."witness_by" IS NULL) = ("cash_counts"."witnessed_at" IS NULL) AND ("cash_counts"."witness_by" IS NULL OR "cash_counts"."witness_by" <> "cash_counts"."counted_by"))
);
--> statement-breakpoint
CREATE TABLE "day_close_explanations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"close_id" uuid NOT NULL,
	"code" text NOT NULL,
	"note" text NOT NULL,
	"clears_by" date,
	"explained_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "day_close_explanations_note" CHECK (length(trim("day_close_explanations"."note")) >= 3)
);
--> statement-breakpoint
CREATE TABLE "day_closes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"branch_id" uuid NOT NULL,
	"business_date" date NOT NULL,
	"status" text DEFAULT 'PREPARED' NOT NULL,
	"checks" jsonb NOT NULL,
	"prepared_by" uuid,
	"prepared_at" timestamp with time zone DEFAULT now() NOT NULL,
	"accounts_signed_by" uuid,
	"accounts_signed_at" timestamp with time zone,
	"oh_signed_by" uuid,
	"oh_signed_at" timestamp with time zone,
	"reopened_by" uuid,
	"reopened_at" timestamp with time zone,
	"reopen_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "day_closes_branch_day" UNIQUE("branch_id","business_date"),
	CONSTRAINT "day_closes_status" CHECK ("day_closes"."status" IN ('PREPARED', 'ACCOUNTS_SIGNED', 'LOCKED', 'REOPENED')),
	CONSTRAINT "day_closes_signers" CHECK ("day_closes"."oh_signed_by" IS NULL OR "day_closes"."oh_signed_by" <> "day_closes"."accounts_signed_by"),
	CONSTRAINT "day_closes_signed" CHECK (("day_closes"."status" IN ('ACCOUNTS_SIGNED', 'LOCKED')) <= ("day_closes"."accounts_signed_by" IS NOT NULL) AND ("day_closes"."status" = 'LOCKED') <= ("day_closes"."oh_signed_by" IS NOT NULL)),
	CONSTRAINT "day_closes_reopen" CHECK (("day_closes"."status" = 'REOPENED') <= ("day_closes"."reopened_by" IS NOT NULL AND length(trim(coalesce("day_closes"."reopen_reason", ''))) >= 3))
);
--> statement-breakpoint
ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_close_id_day_closes_id_fk" FOREIGN KEY ("close_id") REFERENCES "public"."day_closes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_account_id_ledger_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_counted_by_staff_id_fk" FOREIGN KEY ("counted_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_witness_by_staff_id_fk" FOREIGN KEY ("witness_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "day_close_explanations" ADD CONSTRAINT "day_close_explanations_close_id_day_closes_id_fk" FOREIGN KEY ("close_id") REFERENCES "public"."day_closes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "day_close_explanations" ADD CONSTRAINT "day_close_explanations_explained_by_staff_id_fk" FOREIGN KEY ("explained_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "day_closes" ADD CONSTRAINT "day_closes_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "day_closes" ADD CONSTRAINT "day_closes_prepared_by_staff_id_fk" FOREIGN KEY ("prepared_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "day_closes" ADD CONSTRAINT "day_closes_accounts_signed_by_staff_id_fk" FOREIGN KEY ("accounts_signed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "day_closes" ADD CONSTRAINT "day_closes_oh_signed_by_staff_id_fk" FOREIGN KEY ("oh_signed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "day_closes" ADD CONSTRAINT "day_closes_reopened_by_staff_id_fk" FOREIGN KEY ("reopened_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cash_counts_close_idx" ON "cash_counts" USING btree ("close_id","account_id","created_at");--> statement-breakpoint
CREATE INDEX "day_close_explanations_close_idx" ON "day_close_explanations" USING btree ("close_id");--> statement-breakpoint
CREATE FUNCTION ledger_transactions_closed_day() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM day_closes c WHERE c.branch_id = NEW.branch_id AND c.business_date >= NEW.business_date AND c.status IN ('ACCOUNTS_SIGNED', 'LOCKED'))
     AND NOT EXISTS (SELECT 1 FROM day_closes r WHERE r.branch_id = NEW.branch_id AND r.business_date = NEW.business_date AND r.status = 'REOPENED') THEN
    RAISE EXCEPTION 'day_closed: % is closed for this branch; an MD must reopen it first', NEW.business_date USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER ledger_transactions_closed_day BEFORE INSERT ON ledger_transactions FOR EACH ROW EXECUTE FUNCTION ledger_transactions_closed_day();
--> statement-breakpoint
CREATE FUNCTION day_closes_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'day_closes: never deleted' USING ERRCODE = 'P0001'; END IF;
  IF NEW.branch_id <> OLD.branch_id OR NEW.business_date <> OLD.business_date THEN
    RAISE EXCEPTION 'day_closes: the branch and day never change' USING ERRCODE = 'P0001';
  END IF;
  IF NOT ((OLD.status, NEW.status) IN (('PREPARED', 'PREPARED'), ('PREPARED', 'ACCOUNTS_SIGNED'), ('ACCOUNTS_SIGNED', 'LOCKED'), ('ACCOUNTS_SIGNED', 'PREPARED'), ('LOCKED', 'REOPENED'), ('REOPENED', 'PREPARED'))) THEN
    RAISE EXCEPTION 'day_closes: % cannot become %', OLD.status, NEW.status USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status IN ('ACCOUNTS_SIGNED', 'LOCKED') AND NEW.checks IS DISTINCT FROM OLD.checks THEN
    RAISE EXCEPTION 'day_closes: a signed day''s checks never change' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER day_closes_guard BEFORE UPDATE OR DELETE ON day_closes FOR EACH ROW EXECUTE FUNCTION day_closes_guard();
--> statement-breakpoint
CREATE FUNCTION day_close_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'cash_counts' AND OLD.witness_by IS NULL AND NEW.witness_by IS NOT NULL
     AND NEW.denominations = OLD.denominations AND NEW.total_paise = OLD.total_paise AND NEW.counted_by = OLD.counted_by AND NEW.account_id = OLD.account_id AND NEW.close_id = OLD.close_id THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '%: written once, never changed or deleted', TG_TABLE_NAME USING ERRCODE = 'P0001';
END
$$;
--> statement-breakpoint
CREATE TRIGGER cash_counts_append_only BEFORE UPDATE OR DELETE ON cash_counts FOR EACH ROW EXECUTE FUNCTION day_close_append_only();
--> statement-breakpoint
CREATE TRIGGER day_close_explanations_append_only BEFORE UPDATE OR DELETE ON day_close_explanations FOR EACH ROW EXECUTE FUNCTION day_close_append_only();
