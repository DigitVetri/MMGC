-- Stage 3a integration (G). Each change and why:
-- (1) loans.opening_anchor — track A: accrue() needs the MD's anchor for an imported (OPENING_BALANCE) loan; null until
--     a scheme is assigned (no made-up balance meanwhile). Imported loans only.
-- (2) appraisals_appraiser — track B: a waiting appraisal (no appraiser yet) may be cancelled / withdrawn with the
--     appraiser left empty, instead of recording the canceller as appraiser of record.
-- (3) loan_document_jobs — D-7: an outbox row written in the booking transaction; the worker generates the loan's PDFs
--     from it (retry with backoff, My-actions item to Accounts after repeated failures). Never deleted.
-- (4) payouts.request_round + UNIQUE (request_id, request_round) — D-1 (a cancelled payout sends the request to a new
--     round) and the I6 rule "money rows carry a unique business reference" (idempotency keys expire after 7 days).
--     Filled by the DB from requests.round; never changes.
-- (5) loans_one_per_appraisal, ledger_transactions_one_disbursal_per_source — unique business references for the
--     booked loan and its disbursal posting.
CREATE TABLE "loan_document_jobs" (
	"loan_id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_failed_at" timestamp with time zone,
	"last_failure_ref" text,
	"done_at" timestamp with time zone,
	CONSTRAINT "loan_document_jobs_attempts" CHECK ("loan_document_jobs"."attempts" >= 0)
);
--> statement-breakpoint
ALTER TABLE "appraisals" DROP CONSTRAINT "appraisals_appraiser";--> statement-breakpoint
ALTER TABLE "loans" ADD COLUMN "opening_anchor" text;--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN "request_round" integer;--> statement-breakpoint
UPDATE "payouts" p SET "request_round" = r."round" FROM "requests" r WHERE r."id" = p."request_id";--> statement-breakpoint
ALTER TABLE "payouts" ALTER COLUMN "request_round" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "loan_document_jobs" ADD CONSTRAINT "loan_document_jobs_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "loan_document_jobs_pending_idx" ON "loan_document_jobs" USING btree ("next_attempt_at") WHERE "loan_document_jobs"."done_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "loans_one_per_appraisal" ON "loans" USING btree ("appraisal_id") WHERE "loans"."appraisal_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_transactions_one_disbursal_per_source" ON "ledger_transactions" USING btree ("source_type","source_id") WHERE "ledger_transactions"."kind" = 'DISBURSAL';--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_request_round" UNIQUE("request_id","request_round");--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_opening_anchor" CHECK ("loans"."opening_anchor" IS NULL OR "loans"."opening_anchor" IN ('AS_OF_DATE', 'ORIGINAL_LOAN_DATE'));--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_opening_anchor_import" CHECK ("loans"."opening_anchor" IS NULL OR "loans"."source" = 'IMPORT');--> statement-breakpoint
ALTER TABLE "appraisals" ADD CONSTRAINT "appraisals_appraiser" CHECK ("appraisals"."status" IN ('DRAFT', 'CANCELLED') OR "appraisals"."appraiser_staff_id" IS NOT NULL);--> statement-breakpoint
-- (4) The payout's round is the request's round at insert, never the caller's, and never changes afterwards.
CREATE FUNCTION payouts_request_round() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT round INTO NEW.request_round FROM requests WHERE id = NEW.request_id;
    IF NEW.request_round IS NULL THEN
      RAISE EXCEPTION 'payouts: request % not found', NEW.request_id USING ERRCODE = 'P0001';
    END IF;
  ELSIF NEW.request_round IS DISTINCT FROM OLD.request_round THEN
    RAISE EXCEPTION 'payouts: the request round of a payout never changes' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER payouts_request_round BEFORE INSERT OR UPDATE OF request_round ON payouts FOR EACH ROW EXECUTE FUNCTION payouts_request_round();
--> statement-breakpoint
-- (3) Outbox rows are a record of the loan's document generation: never deleted.
CREATE TRIGGER loan_document_jobs_no_delete BEFORE DELETE ON loan_document_jobs FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER loan_document_jobs_no_truncate BEFORE TRUNCATE ON loan_document_jobs FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
