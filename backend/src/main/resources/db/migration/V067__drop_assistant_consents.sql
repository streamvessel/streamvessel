-- Held the assistant's old "don't ask again for changes here" answers, which nothing reads since
-- V066 (assistant_bucket_permissions). Dropped in the same release as the last code that read it:
-- during a rolling deploy an instance still on that code fails only its assistant's changes, and
-- the assistant is off unless app.assistant.enabled is set.
-- squawk-ignore ban-drop-table
DROP TABLE assistant_consents;
