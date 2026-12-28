-- A company archive rule's users as emails, in the order of zoom_user_ids, which holds their ids:
-- the id is what a Zoom webhook names the host by, the email what a person reads. Null wherever
-- zoom_user_ids is null (every user, or a personal connection).
ALTER TABLE archive_rules ADD COLUMN source_user_emails text;
