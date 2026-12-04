ALTER TABLE "investments" ADD COLUMN "opening_paid_up_to" date;--> statement-breakpoint
ALTER TABLE "investments" ADD COLUMN "opening_paid_paise" bigint;--> statement-breakpoint
ALTER TABLE "investments" ADD COLUMN "opening_fy_start" date;--> statement-breakpoint
ALTER TABLE "investments" ADD COLUMN "opening_fy_interest_paise" bigint;--> statement-breakpoint
ALTER TABLE "investments" ADD COLUMN "opening_fy_tds_paise" bigint;--> statement-breakpoint
ALTER TABLE "investments" ADD COLUMN "opening_file_key" text;--> statement-breakpoint
ALTER TABLE "investments" ADD CONSTRAINT "investments_opening" CHECK ("investments"."opening" OR ("investments"."opening_paid_up_to" IS NULL AND "investments"."opening_paid_paise" IS NULL AND "investments"."opening_fy_start" IS NULL AND "investments"."opening_file_key" IS NULL));--> statement-breakpoint
ALTER TABLE "investments" ADD CONSTRAINT "investments_opening_fy" CHECK (("investments"."opening_fy_start" IS NULL) = ("investments"."opening_fy_interest_paise" IS NULL) AND ("investments"."opening_fy_start" IS NULL) = ("investments"."opening_fy_tds_paise" IS NULL)
      AND ("investments"."opening_fy_tds_paise" IS NULL OR ("investments"."opening_fy_tds_paise" >= 0 AND "investments"."opening_fy_interest_paise" >= "investments"."opening_fy_tds_paise")));--> statement-breakpoint
-- An opening investment's figures from the old register are entered once and never change (a wrong entry is cancelled before confirmation).
CREATE FUNCTION investments_opening_frozen() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF (NEW.opening_paid_up_to, NEW.opening_paid_paise, NEW.opening_fy_start, NEW.opening_fy_interest_paise, NEW.opening_fy_tds_paise, NEW.opening_file_key)
     IS DISTINCT FROM (OLD.opening_paid_up_to, OLD.opening_paid_paise, OLD.opening_fy_start, OLD.opening_fy_interest_paise, OLD.opening_fy_tds_paise, OLD.opening_file_key) THEN
    RAISE EXCEPTION 'investments: an opening investment''s figures never change' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER investments_opening_frozen BEFORE UPDATE ON investments FOR EACH ROW EXECUTE FUNCTION investments_opening_frozen();
