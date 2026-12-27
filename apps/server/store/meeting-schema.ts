export const meetingSql = `
CREATE TABLE meetings(
 id TEXT PRIMARY KEY,
 workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 topic TEXT NOT NULL,
 task_id TEXT,
 members TEXT NOT NULL CHECK(json_valid(members)),
 cards TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(cards)),
 entries TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(entries)),
 created_at INTEGER NOT NULL,ended_at INTEGER,
 version INTEGER NOT NULL DEFAULT 0,turn INTEGER NOT NULL DEFAULT 0,draft_id TEXT,
 FOREIGN KEY(workspace_id,task_id) REFERENCES tasks(workspace_id,id),
 FOREIGN KEY(workspace_id,draft_id) REFERENCES tasks(workspace_id,id)
) STRICT;
CREATE UNIQUE INDEX live_meeting ON meetings(workspace_id) WHERE ended_at IS NULL;
`
