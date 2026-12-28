-- Held Google's and GitHub's sign-in tokens, which nothing reads. Shipped a release after the code
-- stopped writing here: a version that still does fails every Google and GitHub sign-in without it.
-- squawk-ignore ban-drop-table
DROP TABLE oauth2_authorized_client;
