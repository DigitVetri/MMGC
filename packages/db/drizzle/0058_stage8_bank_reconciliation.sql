ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'BANK_CHARGE' BEFORE 'TAKEOVER_PAYOUT';--> statement-breakpoint
ALTER TYPE "public"."ledger_txn_kind" ADD VALUE 'BANK_INTEREST' BEFORE 'TAKEOVER_PAYOUT';--> statement-breakpoint
CREATE TABLE "bank_matches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"line_id" uuid NOT NULL,
	"entry_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"proposed_by" uuid,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone,
	"unmatched_by" uuid,
	"unmatched_at" timestamp with time zone,
	"unmatch_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_matches_kind" CHECK ("bank_matches"."kind" IN ('AUTO', 'MANUAL', 'POSTED') AND "bank_matches"."status" IN ('PROPOSED', 'CONFIRMED', 'UNMATCHED')),
	CONSTRAINT "bank_matches_two_person" CHECK ("bank_matches"."kind" <> 'MANUAL' OR "bank_matches"."confirmed_by" IS NULL OR "bank_matches"."confirmed_by" <> "bank_matches"."proposed_by"),
	CONSTRAINT "bank_matches_proposed" CHECK (("bank_matches"."kind" = 'AUTO') = ("bank_matches"."proposed_by" IS NULL)),
	CONSTRAINT "bank_matches_confirmed" CHECK (("bank_matches"."status" = 'PROPOSED') = ("bank_matches"."confirmed_at" IS NULL) OR "bank_matches"."status" = 'UNMATCHED'),
	CONSTRAINT "bank_matches_unmatched" CHECK (("bank_matches"."status" = 'UNMATCHED') = ("bank_matches"."unmatched_at" IS NOT NULL AND "bank_matches"."unmatched_by" IS NOT NULL AND "bank_matches"."unmatch_reason" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "bank_statement_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"file_name" text NOT NULL,
	"file_sha256" text NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"opening_paise" bigint NOT NULL,
	"closing_paise" bigint NOT NULL,
	"line_count" integer NOT NULL,
	"mapping" jsonb NOT NULL,
	"imported_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_statement_imports_file" UNIQUE("account_id","file_sha256"),
	CONSTRAINT "bank_statement_imports_dates" CHECK ("bank_statement_imports"."from_date" <= "bank_statement_imports"."to_date" AND "bank_statement_imports"."line_count" > 0)
);
--> statement-breakpoint
CREATE TABLE "bank_statement_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"import_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"txn_date" date NOT NULL,
	"description" text NOT NULL,
	"reference" text,
	"amount_paise" bigint NOT NULL,
	"balance_paise" bigint NOT NULL,
	"line_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bank_statement_lines_hash" UNIQUE("account_id","line_hash"),
	CONSTRAINT "bank_statement_lines_amount" CHECK ("bank_statement_lines"."amount_paise" <> 0)
);
--> statement-breakpoint
ALTER TABLE "bank_matches" ADD CONSTRAINT "bank_matches_line_id_bank_statement_lines_id_fk" FOREIGN KEY ("line_id") REFERENCES "public"."bank_statement_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_matches" ADD CONSTRAINT "bank_matches_entry_id_ledger_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."ledger_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_matches" ADD CONSTRAINT "bank_matches_proposed_by_staff_id_fk" FOREIGN KEY ("proposed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_matches" ADD CONSTRAINT "bank_matches_confirmed_by_staff_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_matches" ADD CONSTRAINT "bank_matches_unmatched_by_staff_id_fk" FOREIGN KEY ("unmatched_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_imports" ADD CONSTRAINT "bank_statement_imports_account_id_ledger_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_imports" ADD CONSTRAINT "bank_statement_imports_imported_by_staff_id_fk" FOREIGN KEY ("imported_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_import_id_bank_statement_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."bank_statement_imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_account_id_ledger_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bank_matches_line_live" ON "bank_matches" USING btree ("line_id") WHERE "bank_matches"."status" <> 'UNMATCHED';--> statement-breakpoint
CREATE UNIQUE INDEX "bank_matches_entry_live" ON "bank_matches" USING btree ("entry_id") WHERE "bank_matches"."status" <> 'UNMATCHED';--> statement-breakpoint
CREATE INDEX "bank_statement_imports_account_idx" ON "bank_statement_imports" USING btree ("account_id","to_date");--> statement-breakpoint
CREATE INDEX "bank_statement_lines_account_idx" ON "bank_statement_lines" USING btree ("account_id","txn_date");--> statement-breakpoint
CREATE FUNCTION bank_statements_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION '%: an imported statement is never changed or deleted', TG_TABLE_NAME USING ERRCODE = 'P0001';
END
$$;
--> statement-breakpoint
CREATE TRIGGER bank_statement_imports_append_only BEFORE UPDATE OR DELETE ON bank_statement_imports FOR EACH ROW EXECUTE FUNCTION bank_statements_append_only();
--> statement-breakpoint
CREATE TRIGGER bank_statement_lines_append_only BEFORE UPDATE OR DELETE ON bank_statement_lines FOR EACH ROW EXECUTE FUNCTION bank_statements_append_only();
--> statement-breakpoint
CREATE FUNCTION bank_statement_imports_continuity() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE prev record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('bank_statement_imports:' || NEW.account_id::text));
  SELECT to_date, closing_paise INTO prev FROM bank_statement_imports WHERE account_id = NEW.account_id ORDER BY to_date DESC, created_at DESC LIMIT 1;
  IF FOUND THEN
    IF NEW.from_date < prev.to_date THEN
      RAISE EXCEPTION 'bank_statement_imports: this statement starts on % but the last one imported ends on %; import only what comes after it', NEW.from_date, prev.to_date USING ERRCODE = 'P0001';
    END IF;
    IF NEW.opening_paise <> prev.closing_paise THEN
      RAISE EXCEPTION 'bank_statement_imports: opening balance does not follow on from the last statement (ending %); add the missing statement from % first', prev.to_date, prev.to_date USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER bank_statement_imports_continuity BEFORE INSERT ON bank_statement_imports FOR EACH ROW EXECUTE FUNCTION bank_statement_imports_continuity();
--> statement-breakpoint
CREATE FUNCTION bank_matches_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'bank_matches: never deleted; unmatch with a reason' USING ERRCODE = 'P0001'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM bank_statement_lines l JOIN ledger_entries e ON e.account_id = l.account_id WHERE l.id = NEW.line_id AND e.id = NEW.entry_id) THEN
      RAISE EXCEPTION 'bank_matches: the entry is not on this statement''s account' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.line_id <> OLD.line_id OR NEW.entry_id <> OLD.entry_id OR NEW.kind <> OLD.kind OR NEW.proposed_by IS DISTINCT FROM OLD.proposed_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'bank_matches: what was matched never changes; unmatch and match again' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'UNMATCHED' OR (OLD.status = 'CONFIRMED' AND NEW.status <> 'UNMATCHED') OR (OLD.status = 'PROPOSED' AND NEW.status NOT IN ('CONFIRMED', 'UNMATCHED')) THEN
    RAISE EXCEPTION 'bank_matches: status moves forward only' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'CONFIRMED' AND (NEW.confirmed_by IS DISTINCT FROM OLD.confirmed_by OR NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at) THEN
    RAISE EXCEPTION 'bank_matches: a confirmation never changes' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER bank_matches_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_matches FOR EACH ROW EXECUTE FUNCTION bank_matches_guard();
--> statement-breakpoint
CREATE TRIGGER bank_statement_imports_no_truncate BEFORE TRUNCATE ON bank_statement_imports FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
--> statement-breakpoint
CREATE TRIGGER bank_statement_lines_no_truncate BEFORE TRUNCATE ON bank_statement_lines FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
--> statement-breakpoint
CREATE TRIGGER bank_matches_no_truncate BEFORE TRUNCATE ON bank_matches FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
