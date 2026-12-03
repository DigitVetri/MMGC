ALTER TABLE "payouts" ADD COLUMN "business_date" date;--> statement-breakpoint
ALTER TABLE "payouts" ADD COLUMN "backdate_approved_by" uuid;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_backdate_approved_by_staff_id_fk" FOREIGN KEY ("backdate_approved_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;