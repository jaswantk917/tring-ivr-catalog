-- D1 SQLite schema for Tring IVR Catalog (crowdsourced public helpline menus)
-- Privacy-by-design: zero audio, zero personal 10-digit mobile numbers, daily-hashed anonymous contributor IDs.

CREATE TABLE IF NOT EXISTS submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL,
  brand TEXT,
  path TEXT NOT NULL,
  options_json TEXT NOT NULL,
  options_hash TEXT NOT NULL,
  contributor_day_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(number, path, contributor_day_hash)
);

CREATE INDEX IF NOT EXISTS idx_submissions_number_path
  ON submissions(number, path, created_at);

CREATE TABLE IF NOT EXISTS votes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL,
  worked INTEGER NOT NULL, -- 1 = worked, 0 = changed/outdated
  contributor_day_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(number, contributor_day_hash)
);

CREATE INDEX IF NOT EXISTS idx_votes_number
  ON votes(number, created_at);

CREATE TABLE IF NOT EXISTS helplines (
  number TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Helpline',
  aliases_json TEXT NOT NULL DEFAULT '[]',
  seed_paths_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL
);
