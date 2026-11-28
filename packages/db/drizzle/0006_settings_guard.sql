CREATE TRIGGER settings_no_change BEFORE UPDATE OR DELETE ON settings FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER settings_no_truncate BEFORE TRUNCATE ON settings FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
