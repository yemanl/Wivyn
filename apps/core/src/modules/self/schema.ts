export const SELF_SCHEMA = `CREATE TABLE narrative (
  id INTEGER PRIMARY KEY,
  text TEXT NOT NULL DEFAULT '', generation INTEGER NOT NULL DEFAULT 0,
  live_from INTEGER,
  updated_at INTEGER
);
CREATE TABLE autobiography (
  id TEXT PRIMARY KEY, at INTEGER NOT NULL, text TEXT NOT NULL,
  episodes TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE dispositions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('taste','habit','value','aversion')),
  statement TEXT NOT NULL, strength REAL NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('candidate','held','retired')),
  support TEXT NOT NULL, counter TEXT NOT NULL DEFAULT '[]',
  first_seen INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE stances (
  id TEXT PRIMARY KEY, topic TEXT NOT NULL, position TEXT NOT NULL,
  basis TEXT NOT NULL,
  confidence REAL NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('held','revised','withdrawn')),
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE stance_events (
  id TEXT PRIMARY KEY, stance_id TEXT NOT NULL REFERENCES stances(id),
  conversation_id TEXT NOT NULL, request_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('asserted','held_under_pressure','revised')),
  attribution TEXT CHECK (attribution IN ('new_evidence','better_argument','social_pressure')),
  accepted INTEGER NOT NULL, quote TEXT, at INTEGER NOT NULL
);
CREATE TABLE expectations (
  id TEXT PRIMARY KEY,
  about TEXT NOT NULL CHECK (about IN ('owner','world','self')),
  claim TEXT NOT NULL, confidence INTEGER NOT NULL,
  conversation_id TEXT NOT NULL, request_id TEXT NOT NULL,
  settle_by INTEGER, outcome INTEGER, settled_request TEXT, settled_at INTEGER
);
CREATE TABLE owner_state (
  id INTEGER PRIMARY KEY CHECK(id=1),
  energy INTEGER, load INTEGER,
  mode TEXT CHECK (mode IN ('exploring','delivering','venting','chatting','unknown')),
  note TEXT, conversation_id TEXT, request_id TEXT, at INTEGER
);
CREATE TABLE relationship (
  id INTEGER PRIMARY KEY,
  trust REAL NOT NULL DEFAULT 0, ease REAL NOT NULL DEFAULT 0, resonance REAL NOT NULL DEFAULT 0,
  summary TEXT NOT NULL DEFAULT '', live_from INTEGER, updated_at INTEGER
);
CREATE TABLE relationship_events (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('shared_win','friction','repair','lore','disclosure')),
  text TEXT NOT NULL, episode TEXT NOT NULL, at INTEGER NOT NULL
);
CREATE TABLE applied (changeset_id TEXT PRIMARY KEY, seq INTEGER NOT NULL, applied_at INTEGER NOT NULL, digest BLOB NOT NULL);

INSERT INTO relationship VALUES(0,0,0,0,'',0,0);`;
