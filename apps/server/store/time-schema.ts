export const timeSql = `
CREATE TABLE schedules(
 id TEXT PRIMARY KEY,
 workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 job TEXT NOT NULL CHECK(json_valid(job)),
 next_at INTEGER NOT NULL,
 count INTEGER NOT NULL DEFAULT 0,
 state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','failed','finished','cancelled')),
 reason TEXT NOT NULL DEFAULT '',
 version INTEGER NOT NULL DEFAULT 0,
 last_task TEXT REFERENCES tasks(id)
) STRICT;
CREATE INDEX next_due ON schedules(state,next_at);
CREATE TABLE scheduled_runs(
 schedule_id TEXT NOT NULL REFERENCES schedules(id),
 run_id TEXT NOT NULL UNIQUE REFERENCES runs(id),
 due_at INTEGER NOT NULL,
 PRIMARY KEY(schedule_id,due_at)
) STRICT;
`
