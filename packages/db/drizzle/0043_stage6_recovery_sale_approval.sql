CREATE TABLE "recovery_sale_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"case_id" uuid NOT NULL,
	"md_staff_id" uuid NOT NULL,
	"note" text,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "recovery_sale_approvals" ADD CONSTRAINT "recovery_sale_approvals_case_id_recovery_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."recovery_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recovery_sale_approvals" ADD CONSTRAINT "recovery_sale_approvals_md_staff_id_staff_id_fk" FOREIGN KEY ("md_staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recovery_sale_approvals_once" ON "recovery_sale_approvals" USING btree ("case_id","md_staff_id");--> statement-breakpoint
CREATE TRIGGER recovery_sale_approvals_no_change BEFORE UPDATE OR DELETE ON recovery_sale_approvals FOR EACH ROW EXECUTE FUNCTION forbid_mutation();--> statement-breakpoint
CREATE TRIGGER recovery_sale_approvals_no_truncate BEFORE TRUNCATE ON recovery_sale_approvals FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
