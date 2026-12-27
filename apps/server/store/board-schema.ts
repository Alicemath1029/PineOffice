export const boardSql = `
CREATE TABLE task_board (
 workspace_id TEXT NOT NULL,
 task_id TEXT PRIMARY KEY,
 priority INTEGER NOT NULL DEFAULT 1 CHECK (priority BETWEEN 0 AND 3),
 parent_id TEXT,
 deleted_at INTEGER,
 FOREIGN KEY(workspace_id,task_id) REFERENCES tasks(workspace_id,id),
 FOREIGN KEY(workspace_id,parent_id) REFERENCES tasks(workspace_id,id),
 CHECK (task_id <> parent_id)
) STRICT;
CREATE INDEX task_children ON task_board(workspace_id,parent_id) WHERE deleted_at IS NULL;
CREATE TRIGGER board_binding BEFORE UPDATE ON task_board
WHEN OLD.deleted_at IS NOT NULL OR (OLD.task_id,OLD.workspace_id) IS NOT (NEW.task_id,NEW.workspace_id)
BEGIN SELECT RAISE(ABORT,'board item is immutable'); END;
CREATE TRIGGER board_keep_deleted BEFORE DELETE ON task_board WHEN OLD.deleted_at IS NOT NULL
BEGIN SELECT RAISE(ABORT,'draft deletion is permanent'); END;
CREATE TRIGGER board_closed_task BEFORE UPDATE ON tasks
WHEN EXISTS (SELECT 1 FROM task_board WHERE task_id=OLD.id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'draft already deleted'); END;
CREATE TRIGGER board_closed_run BEFORE INSERT ON runs
WHEN EXISTS (SELECT 1 FROM task_board WHERE task_id=NEW.task_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'draft already deleted'); END;
`
