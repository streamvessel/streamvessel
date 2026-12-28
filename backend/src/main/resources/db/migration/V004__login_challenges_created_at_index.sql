-- The retention purge scans by created_at alone; the V003 indexes lead on another column, so
-- without this every login request full-scans a table an attacker can grow.
CREATE INDEX idx_login_challenges_created ON login_challenges (created_at);
