-- How often the invitation was emailed again to this pair, by the owner's Resend or by sharing again
-- after removing everything: a 24-hour window that starts at the first resend, and the count in it.
-- At most app.share.max-invitation-resends-per-day in one window, so one owner cannot email one
-- person over and over (docs/design-notes/connection-sharing.md).
-- The window start is nullable with no default and the count has a constant default: adding them
-- rewrites no row.
ALTER TABLE share_recipients ADD COLUMN invitation_resend_window_start TIMESTAMP WITH TIME ZONE;
ALTER TABLE share_recipients ADD COLUMN invitation_resend_count SMALLINT NOT NULL DEFAULT 0;
