-- The marketing site's two forms left this backend for the site's own (streamvessel/sv-site);
-- their tables held nothing worth keeping and were not copied. V019 and V045, which created them,
-- stay: a database that ran them fails Flyway validate on boot if they disappear, so a fresh
-- database creates both tables and drops them here, as V001 and V002 do for the Zoom tables.
-- Shipped a release after the code stopped mapping them, so no running API or transfer worker
-- still validates them (docs/worker-deployment.md).
-- squawk-ignore ban-drop-table
DROP TABLE notify_signups;
-- squawk-ignore ban-drop-table
DROP TABLE leads;
