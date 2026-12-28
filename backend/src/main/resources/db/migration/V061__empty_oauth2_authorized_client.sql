-- Google and GitHub access and refresh tokens, stored in plain text and never read. The app no longer
-- stores them. The table itself stays for one release: during a rolling deploy the previous version
-- still writes to it on every sign-in, and dropping it now would fail those sign-ins. The migration
-- that drops it also removes whatever that version wrote after this one ran.
TRUNCATE TABLE oauth2_authorized_client;
