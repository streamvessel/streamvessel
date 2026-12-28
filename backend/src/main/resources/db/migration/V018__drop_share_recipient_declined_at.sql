-- share_recipients.declined_at is superseded by share_invitations.status = 'DECLINED' (V017),
-- which already read it during the backfill. Nothing reads the column any more.

ALTER TABLE share_recipients DROP COLUMN IF EXISTS declined_at;
