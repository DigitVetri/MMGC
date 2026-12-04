ALTER TYPE "public"."investor_payout_hold_code" ADD VALUE 'MATURITY_INSTRUCTION';--> statement-breakpoint
ALTER TABLE "investments" ADD COLUMN "maturity_instruction" text;--> statement-breakpoint
ALTER TABLE "investments" ADD COLUMN "maturity_instruction_note" text;--> statement-breakpoint
ALTER TABLE "investments" ADD COLUMN "maturity_instruction_by" uuid;--> statement-breakpoint
ALTER TABLE "investments" ADD COLUMN "maturity_instruction_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "investments" ADD CONSTRAINT "investments_maturity_instruction_by_staff_id_fk" FOREIGN KEY ("maturity_instruction_by") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investments" ADD CONSTRAINT "investments_maturity_instruction" CHECK (("investments"."maturity_instruction" IS NULL OR "investments"."maturity_instruction" IN ('REPAY', 'RENEW', 'HOLD')) AND ("investments"."maturity_instruction" IS NULL) = ("investments"."maturity_instruction_by" IS NULL) AND ("investments"."maturity_instruction_by" IS NULL) = ("investments"."maturity_instruction_at" IS NULL));