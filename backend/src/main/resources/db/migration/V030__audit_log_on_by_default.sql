-- MCP tool-call audit is on for every account: existing rows are switched on and new accounts start
-- with it. The column and its per-user meaning are unchanged, so an account can still be turned off.

UPDATE users SET audit_log_enabled = TRUE;

ALTER TABLE users ALTER COLUMN audit_log_enabled SET DEFAULT TRUE;
