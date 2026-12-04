CREATE TABLE "tally_ledger_map" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"tally_ledger" text NOT NULL,
	"tally_group" text,
	"updated_by" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tally_ledger_map" ADD CONSTRAINT "tally_ledger_map_account_id_ledger_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tally_ledger_map" ADD CONSTRAINT "tally_ledger_map_updated_by_staff_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;