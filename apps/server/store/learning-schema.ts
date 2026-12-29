// Proposals and observations are produced by the host. No executable policy
// or evaluator code is accepted from a worker or from a decision request.
export const learningSql =
  `
CREATE TABLE learning_proposals(
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  root_id TEXT NOT NULL,
  plan_json TEXT NOT NULL CHECK(json_valid(plan_json)),
  digest TEXT NOT NULL CHECK(length(digest)=64),
  status TEXT NOT NULL CHECK(status IN ('proposed','blocked','trial','ready','adopted','rolled_back','rejected','completed')),
  version INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  use_limit INTEGER NOT NULL DEFAULT 0 CHECK(use_limit BETWEEN 0 AND 10),
  after_run INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY(workspace_id,root_id) REFERENCES workspace_roots(workspace_id,id)
) STRICT;
CREATE UNIQUE INDEX one_learning_policy ON learning_proposals(root_id)
  WHERE status IN ('proposed','trial','ready','adopted');
CREATE TRIGGER fixed_learning_plan BEFORE UPDATE ON learning_proposals
WHEN OLD.status IN ('blocked','rolled_back','rejected','completed')
 OR (OLD.id,OLD.workspace_id,OLD.root_id,OLD.plan_json,OLD.digest,OLD.created_at)
 IS NOT (NEW.id,NEW.workspace_id,NEW.root_id,NEW.plan_json,NEW.digest,NEW.created_at)
 OR NEW.version<>OLD.version+1
BEGIN SELECT RAISE(ABORT,'immutable learning plan'); END;
CREATE TABLE learning_uses(
  run_id TEXT PRIMARY KEY REFERENCES runs(id),
  proposal_id TEXT NOT NULL REFERENCES learning_proposals(id),
  task_id TEXT NOT NULL REFERENCES tasks(id),
  phase TEXT NOT NULL CHECK(phase IN ('trial','adopted')),
  at INTEGER NOT NULL,
  outcome TEXT NOT NULL DEFAULT 'pending' CHECK(outcome IN ('pending','improved','neutral','regressed','invalid')),
  receipt TEXT,
  CHECK((outcome IN ('pending','invalid') AND receipt IS NULL) OR
    (outcome IN ('improved','neutral','regressed') AND receipt IS NOT NULL AND length(receipt)=64)),
  UNIQUE(proposal_id,task_id)
) STRICT;
CREATE UNIQUE INDEX one_learning_run ON learning_uses(proposal_id) WHERE outcome='pending';
CREATE TRIGGER learning_run_owner BEFORE INSERT ON learning_uses
WHEN NEW.outcome<>'pending' OR NOT EXISTS (
  SELECT 1 FROM learning_proposals p JOIN runs r ON r.workspace_id=p.workspace_id
  JOIN revisions v ON v.id=r.revision_id JOIN runs source ON source.id=v.source_run_id
  WHERE p.id=NEW.proposal_id AND p.status=NEW.phase AND p.root_id=source.root_id
    AND r.kind='verification' AND r.id=NEW.run_id AND r.task_id=NEW.task_id
    AND (SELECT count(*) FROM learning_uses WHERE proposal_id=p.id AND phase=NEW.phase)<p.use_limit)
BEGIN SELECT RAISE(ABORT,'invalid learning observation'); END;
CREATE TRIGGER fixed_learning_use BEFORE UPDATE ON learning_uses
WHEN OLD.outcome<>'pending' OR NEW.outcome='pending'
 OR (OLD.run_id,OLD.proposal_id,OLD.task_id,OLD.phase,OLD.at) IS NOT
    (NEW.run_id,NEW.proposal_id,NEW.task_id,NEW.phase,NEW.at)
BEGIN SELECT RAISE(ABORT,'immutable learning observation'); END;
CREATE TABLE learning_events(
  id INTEGER PRIMARY KEY,
  proposal_id TEXT NOT NULL REFERENCES learning_proposals(id),
  at INTEGER NOT NULL,
  message TEXT NOT NULL,
  command_id TEXT UNIQUE REFERENCES commands(command_id) DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE TRIGGER immutable_learning_events BEFORE UPDATE ON learning_events
BEGIN SELECT RAISE(ABORT,'immutable learning event'); END;
` +
  ['learning_proposals', 'learning_uses', 'learning_events']
    .map(
      (table) => `
CREATE TRIGGER keep_${table} BEFORE DELETE ON ${table}
BEGIN SELECT RAISE(ABORT,'immutable learning history'); END;`,
    )
    .join('')
