CREATE TABLE IF NOT EXISTS model3d_jobs (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
  prompt TEXT NOT NULL, previous_id TEXT REFERENCES model3d_jobs(id),
  cost INTEGER NOT NULL CHECK(cost > 0),
  status TEXT NOT NULL CHECK(status IN ('queued','running','completed','failed')),
  scene TEXT CHECK(scene IS NULL OR json_valid(scene)), error TEXT,
  idempotency_key TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  CHECK((status='completed') = (scene IS NOT NULL)),
  UNIQUE(user_id,idempotency_key)
);
CREATE INDEX IF NOT EXISTS model3d_jobs_user ON model3d_jobs(user_id,created_at);
CREATE INDEX IF NOT EXISTS model3d_jobs_status ON model3d_jobs(status,updated_at);
