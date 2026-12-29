-- One-time backfill for pre-existing D1 databases after applying schema.sql.
-- Do not run during routine deployments. Triggers maintain the indexes.
INSERT INTO resource_fts(resource_fts) VALUES ('rebuild');
INSERT INTO catalog_fts(catalog_fts) VALUES ('rebuild');
