// Snapshot the exact accepted revision, source employee and check suite. Replaying an
// event or reopening a project cannot grant a second award for the same task.
export const growthSql = `
CREATE INDEX accepted_events ON events(workspace_id,task_id,created_at) WHERE type='task.accepted';
CREATE VIEW accepted_sources AS
SELECT t.workspace_id,t.id AS task_id,v.id AS revision_id,r.employee_id,
  (SELECT a.id FROM runs a JOIN reports p ON p.suite_id=a.id
     WHERE a.task_id=t.id AND a.revision_id=v.id AND a.kind='verification' AND a.status='completed'
     ORDER BY a.attempt DESC LIMIT 1) AS suite_id,
  CASE WHEN r.mode='sample' OR d.sample=1 THEN 1 ELSE 0 END AS sample,
  coalesce((SELECT min(e.created_at) FROM events e
     WHERE e.workspace_id=t.workspace_id AND e.task_id=t.id AND e.type='task.accepted'), t.updated_at) AS accepted_at
FROM tasks t
JOIN revisions v ON v.task_id=t.id AND v.id=t.current_revision_id
JOIN runs r ON r.task_id=t.id AND r.id=v.source_run_id AND r.workspace_id=t.workspace_id
JOIN workspace_roots d ON d.workspace_id=t.workspace_id AND d.id=r.root_id
WHERE t.status='accepted' AND t.accepted_by IS NOT NULL AND r.status='completed' AND r.kind='implementation';

CREATE TABLE growth_awards(
  workspace_id TEXT NOT NULL,
  task_id TEXT PRIMARY KEY,
  revision_id TEXT UNIQUE NOT NULL,
  employee_id TEXT NOT NULL,
  suite_id TEXT,
  sample INTEGER NOT NULL CHECK (sample IN (0,1)),
  accepted_at INTEGER NOT NULL,
  FOREIGN KEY (workspace_id,task_id) REFERENCES tasks(workspace_id,id),
  FOREIGN KEY (task_id,revision_id) REFERENCES revisions(task_id,id),
  FOREIGN KEY (workspace_id,employee_id) REFERENCES employees(workspace_id,id),
  FOREIGN KEY (revision_id,suite_id) REFERENCES runs(revision_id,id)
) STRICT;
CREATE INDEX awards_by_date ON growth_awards(workspace_id,accepted_at DESC,task_id);
INSERT INTO growth_awards SELECT * FROM accepted_sources;
CREATE TRIGGER record_acceptance AFTER INSERT ON events WHEN NEW.type='task.accepted'
BEGIN
  INSERT INTO growth_awards SELECT * FROM accepted_sources
    WHERE workspace_id=NEW.workspace_id AND task_id=NEW.task_id ON CONFLICT(task_id) DO NOTHING;
END;
`
