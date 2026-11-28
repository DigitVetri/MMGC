ALTER TABLE "gold_rates" ADD CONSTRAINT "gold_rates_decided_by_consistent" CHECK (("gold_rates"."status" = 'PROPOSED') = ("gold_rates"."decided_by" IS NULL));--> statement-breakpoint
ALTER FUNCTION gold_rates_guard() SET search_path = public, pg_temp;
--> statement-breakpoint
CREATE FUNCTION gold_rates_delete_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.status <> 'PROPOSED' THEN
    RAISE EXCEPTION 'gold_rates: a decided rate cannot be deleted';
  END IF;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER gold_rates_no_delete_decided BEFORE DELETE ON gold_rates FOR EACH ROW EXECUTE FUNCTION gold_rates_delete_guard();
--> statement-breakpoint
CREATE TRIGGER gold_rates_no_truncate BEFORE TRUNCATE ON gold_rates FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
