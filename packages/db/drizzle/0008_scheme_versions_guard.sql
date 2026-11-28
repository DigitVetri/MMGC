CREATE TRIGGER scheme_versions_no_change BEFORE UPDATE OR DELETE ON scheme_versions FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER scheme_versions_no_truncate BEFORE TRUNCATE ON scheme_versions FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
