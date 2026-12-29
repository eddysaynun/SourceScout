CREATE TABLE IF NOT EXISTS resources(
  kind TEXT NOT NULL, url TEXT NOT NULL, channel TEXT NOT NULL, term TEXT NOT NULL,
  item TEXT NOT NULL, seen INTEGER NOT NULL, PRIMARY KEY(kind,url)
);
CREATE INDEX IF NOT EXISTS terms ON resources(kind, channel, term);
CREATE TABLE IF NOT EXISTS evidence(
  url TEXT PRIMARY KEY, source TEXT NOT NULL, state TEXT NOT NULL, details TEXT NOT NULL,
  checked INTEGER NOT NULL, due INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS expires ON evidence(due);
CREATE INDEX IF NOT EXISTS recent_checks ON evidence(checked DESC);
CREATE TABLE IF NOT EXISTS feeds(
  name TEXT PRIMARY KEY, kind TEXT NOT NULL, latest INTEGER DEFAULT 0, oldest INTEGER DEFAULT 0,
  boundary INTEGER DEFAULT 0, high INTEGER DEFAULT 0, pages INTEGER DEFAULT 0, synced INTEGER DEFAULT 0,
  attempted INTEGER DEFAULT 0, error TEXT DEFAULT '', hits INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS cache(id TEXT PRIMARY KEY, body TEXT NOT NULL, until INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS cache_expiry ON cache(until);
CREATE TABLE IF NOT EXISTS heat(
  day INTEGER, kind TEXT, term TEXT, title TEXT, hits INTEGER,
  PRIMARY KEY(day,kind,term)
);
CREATE TABLE IF NOT EXISTS jobs(
  id TEXT PRIMARY KEY, value TEXT NOT NULL, updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS queue(
  url TEXT PRIMARY KEY, source TEXT, priority INTEGER, queued INTEGER, lease INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS priority ON queue(priority,queued);
CREATE TABLE IF NOT EXISTS catalogs(
  source TEXT, kind TEXT, part INTEGER, content TEXT, updated INTEGER,
  PRIMARY KEY(kind,source,part)
);

CREATE VIRTUAL TABLE IF NOT EXISTS resource_fts USING fts5(
  term, content='resources', content_rowid='rowid', tokenize='trigram'
);
CREATE TRIGGER IF NOT EXISTS resources_ai AFTER INSERT ON resources BEGIN
  INSERT INTO resource_fts(rowid,term) VALUES (NEW.rowid,NEW.term);
END;
CREATE TRIGGER IF NOT EXISTS resources_ad AFTER DELETE ON resources BEGIN
  INSERT INTO resource_fts(resource_fts,rowid,term) VALUES('delete',OLD.rowid,OLD.term);
END;
CREATE TRIGGER IF NOT EXISTS resources_au AFTER UPDATE OF term ON resources
WHEN OLD.term<>NEW.term BEGIN
  INSERT INTO resource_fts(resource_fts,rowid,term) VALUES('delete',OLD.rowid,OLD.term);
  INSERT INTO resource_fts(rowid,term) VALUES(NEW.rowid,NEW.term);
END;

CREATE VIRTUAL TABLE IF NOT EXISTS catalog_fts USING fts5(
  content, content='catalogs', content_rowid='rowid', tokenize='trigram'
);
CREATE TRIGGER IF NOT EXISTS catalogs_ai AFTER INSERT ON catalogs BEGIN
  INSERT INTO catalog_fts(rowid,content) VALUES (NEW.rowid,NEW.content);
END;
CREATE TRIGGER IF NOT EXISTS catalogs_ad AFTER DELETE ON catalogs BEGIN
  INSERT INTO catalog_fts(catalog_fts,rowid,content) VALUES('delete',OLD.rowid,OLD.content);
END;
CREATE TRIGGER IF NOT EXISTS catalogs_au AFTER UPDATE OF content ON catalogs
WHEN OLD.content<>NEW.content BEGIN
  INSERT INTO catalog_fts(catalog_fts,rowid,content) VALUES('delete',OLD.rowid,OLD.content);
  INSERT INTO catalog_fts(rowid,content) VALUES(NEW.rowid,NEW.content);
END;

CREATE TABLE IF NOT EXISTS users(
  id TEXT PRIMARY KEY, issuer TEXT NOT NULL, subject TEXT NOT NULL,
  name TEXT NOT NULL, email TEXT NOT NULL, shelf_id TEXT NOT NULL UNIQUE, UNIQUE(issuer,subject)
);
CREATE TABLE IF NOT EXISTS sessions(
  digest TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS user_sessions ON sessions(user_id);
CREATE INDEX IF NOT EXISTS expired_sessions ON sessions(expires);

-- Drafts never participate in discovery or resource indexing. A release is a
-- separate, allowlisted snapshot, replaced only on explicit publication.
CREATE TABLE IF NOT EXISTS collections(
  id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, revision INTEGER NOT NULL,
  draft TEXT NOT NULL, updated INTEGER NOT NULL,
  public_id TEXT UNIQUE, published TEXT, published_at INTEGER,
  published_revision INTEGER, summary TEXT, searchable TEXT, listed INTEGER NOT NULL DEFAULT 0,
  notes INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS my_collections ON collections(owner,updated DESC);
CREATE INDEX IF NOT EXISTS public_collections ON collections(published_at DESC,public_id DESC) WHERE listed=1;

-- Keep uploads out of ordinary library/session ownership queries.
CREATE TABLE IF NOT EXISTS avatars(
  owner TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT, custom TEXT
);
