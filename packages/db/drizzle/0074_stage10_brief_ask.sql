ALTER TYPE "public"."ai_purpose" ADD VALUE 'BRIEF_WRITE';--> statement-breakpoint
ALTER TYPE "public"."ai_purpose" ADD VALUE 'ASK_ROUTE';--> statement-breakpoint
CREATE TABLE "ask_questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"staff_id" uuid NOT NULL,
	"question" text NOT NULL,
	"tool" text,
	"args" jsonb,
	"row_count" integer,
	"refused" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "morning_briefs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_date" text NOT NULL,
	"figures" jsonb NOT NULL,
	"lines" jsonb NOT NULL,
	"dropped" integer DEFAULT 0 NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "morning_briefs_business_date_unique" UNIQUE("business_date")
);
--> statement-breakpoint
ALTER TABLE "ask_questions" ADD CONSTRAINT "ask_questions_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ask_questions_staff" ON "ask_questions" USING btree ("staff_id","created_at");--> statement-breakpoint
CREATE TRIGGER morning_briefs_no_update BEFORE UPDATE OR DELETE ON morning_briefs FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER ask_questions_no_update BEFORE UPDATE OR DELETE ON ask_questions FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
