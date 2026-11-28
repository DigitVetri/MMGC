CREATE FUNCTION gold_rates_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.rate_paise_per_gram IS DISTINCT FROM OLD.rate_paise_per_gram
     OR NEW.rate_date IS DISTINCT FROM OLD.rate_date
     OR NEW.purity IS DISTINCT FROM OLD.purity
     OR NEW.proposed_by IS DISTINCT FROM OLD.proposed_by THEN
    RAISE EXCEPTION 'gold_rates: the rate, date, purity and proposer cannot be changed';
  END IF;
  IF OLD.status <> 'PROPOSED' THEN
    RAISE EXCEPTION 'gold_rates: a decided rate cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER gold_rates_guard BEFORE UPDATE ON gold_rates FOR EACH ROW EXECUTE FUNCTION gold_rates_guard();
