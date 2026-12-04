CREATE TABLE "funding_earmarks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"amount_paise" bigint NOT NULL,
	"available_paise" bigint NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "funding_earmarks_amount" CHECK ("funding_earmarks"."amount_paise" > 0 AND "funding_earmarks"."available_paise" >= "funding_earmarks"."amount_paise" AND "funding_earmarks"."expires_at" > "funding_earmarks"."created_at")
);
--> statement-breakpoint
ALTER TABLE "funding_earmarks" ADD CONSTRAINT "funding_earmarks_request_id_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funding_earmarks" ADD CONSTRAINT "funding_earmarks_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funding_earmarks" ADD CONSTRAINT "funding_earmarks_created_by_staff_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "funding_earmarks_request_idx" ON "funding_earmarks" USING btree ("request_id");--> statement-breakpoint
CREATE FUNCTION funding_earmarks_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'funding_earmarks: written once, never changed or deleted' USING ERRCODE = 'P0001';
END
$$;
--> statement-breakpoint
CREATE TRIGGER funding_earmarks_guard BEFORE UPDATE OR DELETE ON funding_earmarks FOR EACH ROW EXECUTE FUNCTION funding_earmarks_guard();
--> statement-breakpoint
CREATE TRIGGER funding_earmarks_no_truncate BEFORE TRUNCATE ON funding_earmarks FOR EACH STATEMENT EXECUTE FUNCTION pledge_events_append_only();
