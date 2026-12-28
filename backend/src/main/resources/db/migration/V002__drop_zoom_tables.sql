-- Drops the tables left behind by the Zoom integration removal.
-- V001 is baselined (recorded, not run) on prod, so the drop needs its own
-- migration — see CLAUDE.md's Database section.
--
-- No CASCADE: prod carries no FOREIGN KEY constraints (see the V001 header), so
-- nothing depends on these tables. If that ever stops being true the migration
-- should fail the deploy rather than quietly drop whatever pointed at them.
-- Child-first order, so it fails cleanly rather than part-way if one appears.

DROP TABLE IF EXISTS transfer_logs;
DROP TABLE IF EXISTS zoom_account_users;
DROP TABLE IF EXISTS zoom_accounts;
