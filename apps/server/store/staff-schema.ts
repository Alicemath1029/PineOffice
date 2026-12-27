export const staffSql = `
CREATE TABLE staff_profiles (
  workspace_id TEXT NOT NULL,
  employee_id TEXT PRIMARY KEY,
  settings_json TEXT NOT NULL CHECK(json_valid(settings_json)),
  version INTEGER NOT NULL CHECK(version>=1),
  seat_key TEXT NOT NULL,
  retired_at INTEGER,
  FOREIGN KEY(workspace_id,employee_id) REFERENCES employees(workspace_id,id)
) STRICT;
CREATE INDEX staff_active ON staff_profiles(workspace_id,retired_at);
CREATE TABLE staff_duties (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),
  test_id TEXT NOT NULL,
  delivery_id TEXT NOT NULL,
  FOREIGN KEY(workspace_id,test_id) REFERENCES employees(workspace_id,id),
  FOREIGN KEY(workspace_id,delivery_id) REFERENCES employees(workspace_id,id)
) STRICT;
CREATE TRIGGER staff_keep_alumni BEFORE UPDATE ON staff_profiles
WHEN OLD.retired_at IS NOT NULL OR (OLD.workspace_id,OLD.employee_id,OLD.seat_key) IS NOT (NEW.workspace_id,NEW.employee_id,NEW.seat_key)
BEGIN SELECT RAISE(ABORT,'employee history is immutable'); END;
CREATE TRIGGER staff_keep_profile BEFORE DELETE ON staff_profiles WHEN OLD.retired_at IS NOT NULL
BEGIN SELECT RAISE(ABORT,'employee history must be preserved'); END;
CREATE TRIGGER staff_closed_runs BEFORE INSERT ON runs
WHEN EXISTS (SELECT 1 FROM staff_profiles WHERE employee_id=NEW.employee_id AND retired_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'employee retired'); END;
CREATE TRIGGER staff_closed_tasks BEFORE INSERT ON tasks
WHEN EXISTS (SELECT 1 FROM staff_profiles WHERE employee_id=NEW.employee_id AND retired_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'employee retired'); END;
CREATE TRIGGER staff_closed_assignment BEFORE UPDATE OF employee_id ON tasks
WHEN EXISTS (SELECT 1 FROM staff_profiles WHERE employee_id=NEW.employee_id AND retired_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'employee retired'); END;
`
