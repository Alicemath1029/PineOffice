export const collabSql = `
CREATE TABLE collab_plans(
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  leader_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('split','compare')),
  winner_id TEXT,
  chosen_revision_id TEXT,
  rationale TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(workspace_id,id),
  FOREIGN KEY(workspace_id,leader_id) REFERENCES employees(workspace_id,id),
  FOREIGN KEY(workspace_id,task_id) REFERENCES tasks(workspace_id,id),
  FOREIGN KEY(workspace_id,winner_id) REFERENCES tasks(workspace_id,id),
  FOREIGN KEY(winner_id,chosen_revision_id) REFERENCES revisions(task_id,id)
) STRICT;
CREATE TABLE collab_parts(
  workspace_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  task_id TEXT PRIMARY KEY,
  root_id TEXT,
  base TEXT,
  project_version INTEGER,
  FOREIGN KEY(workspace_id,plan_id) REFERENCES collab_plans(workspace_id,id),
  FOREIGN KEY(workspace_id,task_id) REFERENCES tasks(workspace_id,id),
  FOREIGN KEY(workspace_id,root_id) REFERENCES workspace_roots(workspace_id,id)
) STRICT;
CREATE INDEX collab_plan_parts ON collab_parts(workspace_id,plan_id);
CREATE TABLE collab_runs(
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES collab_parts(task_id),
  run_id TEXT PRIMARY KEY,
  approved_at INTEGER NOT NULL,
  FOREIGN KEY(workspace_id,task_id) REFERENCES tasks(workspace_id,id),
  FOREIGN KEY(task_id,run_id) REFERENCES runs(task_id,id)
) STRICT;
CREATE INDEX collab_task_runs ON collab_runs(workspace_id,task_id);
CREATE TABLE collab_reviews(
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  run_id TEXT PRIMARY KEY REFERENCES collab_runs(run_id),
  revision_id TEXT,
  state TEXT NOT NULL CHECK(state IN ('passed','attention','failed')),
  notes_json TEXT NOT NULL CHECK(json_valid(notes_json)),
  draft_id TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(workspace_id,task_id) REFERENCES tasks(workspace_id,id),
  FOREIGN KEY(workspace_id,draft_id) REFERENCES tasks(workspace_id,id),
  FOREIGN KEY(task_id,run_id) REFERENCES runs(task_id,id),
  FOREIGN KEY(task_id,revision_id) REFERENCES revisions(task_id,id)
) STRICT;
CREATE TABLE collab_messages(
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  employee_id TEXT,
  kind TEXT NOT NULL CHECK(kind IN ('discussion','plan','delegation','review','question','error')),
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(workspace_id,task_id) REFERENCES tasks(workspace_id,id),
  FOREIGN KEY(workspace_id,employee_id) REFERENCES employees(workspace_id,id)
) STRICT;
CREATE INDEX collab_threads ON collab_messages(workspace_id,task_id);
`
