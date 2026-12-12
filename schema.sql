CREATE TABLE IF NOT EXISTS sessions(
  id TEXT PRIMARY KEY, admin INTEGER NOT NULL, grade TEXT, room TEXT, name TEXT, expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires);
CREATE TABLE IF NOT EXISTS attempts(bucket TEXT PRIMARY KEY, n INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS jobs(
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL,
  start INTEGER NOT NULL, end INTEGER NOT NULL, closed INTEGER, files TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS single_current ON jobs((1)) WHERE closed IS NULL;
CREATE TABLE IF NOT EXISTS entries(
  code TEXT PRIMARY KEY, job INTEGER NOT NULL REFERENCES jobs(id),
  grade TEXT NOT NULL, room TEXT NOT NULL, name TEXT NOT NULL,
  stamp INTEGER NOT NULL, version TEXT NOT NULL, owner TEXT NOT NULL, files TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS job_entries ON entries(job);
-- A pending object has no readers. Once detached, it can never be re-attached.
CREATE TABLE IF NOT EXISTS objects(
  id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL,
  size INTEGER NOT NULL CHECK(size>0), job INTEGER, code TEXT, slot INTEGER NOT NULL CHECK(slot BETWEEN 1 AND 9),
  status TEXT NOT NULL CHECK(status IN ('putting','ready','live','trash')), expiry INTEGER
);
CREATE INDEX IF NOT EXISTS expiry_cleanup ON objects(expiry) WHERE expiry IS NOT NULL;
CREATE INDEX IF NOT EXISTS object_owner ON objects(owner,status);
CREATE INDEX IF NOT EXISTS object_code ON objects(code);
CREATE TABLE IF NOT EXISTS slots(slot INTEGER PRIMARY KEY, used INTEGER NOT NULL DEFAULT 0);
INSERT OR IGNORE INTO slots(slot) VALUES(1),(2),(3),(4),(5),(6),(7),(8),(9);
CREATE TRIGGER IF NOT EXISTS reserve_slot AFTER INSERT ON objects BEGIN UPDATE slots SET used=used+NEW.size+4096 WHERE slot=NEW.slot; END;
CREATE TRIGGER IF NOT EXISTS release_slot AFTER DELETE ON objects BEGIN UPDATE slots SET used=used-OLD.size-4096 WHERE slot=OLD.slot; END;
CREATE TABLE IF NOT EXISTS usage_total(id INTEGER PRIMARY KEY CHECK(id=1), bytes INTEGER NOT NULL CHECK(bytes>=0));
INSERT OR IGNORE INTO usage_total VALUES(1,0);
CREATE TRIGGER IF NOT EXISTS count_object AFTER INSERT ON objects BEGIN
  UPDATE usage_total SET bytes=bytes+NEW.size WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS forget_object AFTER DELETE ON objects BEGIN
  UPDATE usage_total SET bytes=bytes-OLD.size WHERE id=1;
END;
-- A failed constraint aborts the entire D1 batch, including any preceding writes.
CREATE TABLE IF NOT EXISTS commit_guard(ok INTEGER NOT NULL CONSTRAINT stale_write CHECK(ok=1));
CREATE INDEX IF NOT EXISTS object_job_state ON objects(job,status);
CREATE INDEX IF NOT EXISTS entry_page ON entries(job,code);
-- Staging a new local copy never invalidates an earlier verified copy.
CREATE TABLE IF NOT EXISTS archive_drafts(
  job INTEGER PRIMARY KEY REFERENCES jobs(id), ticket TEXT NOT NULL, digest TEXT NOT NULL,
  file_count INTEGER NOT NULL, bytes INTEGER NOT NULL, zip_bytes INTEGER NOT NULL,
  filename TEXT NOT NULL, created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS archives(
  job INTEGER PRIMARY KEY REFERENCES jobs(id), receipt TEXT NOT NULL, digest TEXT NOT NULL,
  file_count INTEGER NOT NULL, bytes INTEGER NOT NULL, zip_bytes INTEGER NOT NULL,
  filename TEXT NOT NULL, verified INTEGER NOT NULL, cleared INTEGER
);
