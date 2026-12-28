-- Automations, stage 1: what the folder check on the worker records (#444).
--
-- check_failures picks the back-off; 3 days after check_failing_since the automation is turned off.
-- check_error is the last failure's code, never its message, which can name a key.
-- All three are cleared by the next check that lists the folder.
ALTER TABLE webhook_subscription
    ADD COLUMN check_failures      INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN check_failing_since TIMESTAMP WITH TIME ZONE,
    ADD COLUMN check_error         VARCHAR(100);

-- Bumped by every saved check and by every edit to what is watched. A check saves only if it still
-- holds the value it was taken with, so a result is never applied over a change made meanwhile.
ALTER TABLE webhook_subscription ADD COLUMN watch_revision BIGINT NOT NULL DEFAULT 0;

-- Waiting for address approval is now read from webhook_trusted_host, not stored on the automation,
-- so PENDING_APPROVAL leaves the stored statuses. A row an earlier address removal set DISABLED
-- stays DISABLED; resume restarts it. The constraint is re-added in the same Flyway transaction.
UPDATE webhook_subscription SET status = 'ACTIVE' WHERE status = 'PENDING_APPROVAL';
-- squawk-ignore ban-drop-constraint
ALTER TABLE webhook_subscription DROP CONSTRAINT ck_webhook_subscription_status;
ALTER TABLE webhook_subscription
    ADD CONSTRAINT ck_webhook_subscription_status
        CHECK (status IN ('ACTIVE', 'PAUSED', 'FAILING', 'TOO_LARGE', 'DISABLED')) NOT VALID;
ALTER TABLE webhook_subscription VALIDATE CONSTRAINT ck_webhook_subscription_status;

-- For the backlog cap's count of pending deliveries. Not concurrent: the table is only written once
-- the worker runs (this release), so it is empty or nearly so when this builds.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_webhook_delivery_pending ON webhook_delivery (subscription_id) WHERE status = 'PENDING';

-- Adds the worker's activity actions. Widening, not removing: the constraint is re-added just below
-- with every old value in the same Flyway transaction, as V039 does; NOT VALID then VALIDATE, as
-- V040 does for a live table.
-- squawk-ignore ban-drop-constraint
ALTER TABLE webhook_activity DROP CONSTRAINT ck_webhook_activity_action;
ALTER TABLE webhook_activity
    ADD CONSTRAINT ck_webhook_activity_action CHECK (action IN (
        'CREATED', 'UPDATED', 'PAUSED', 'RESUMED', 'DISABLED', 'ADDRESS_APPROVED', 'SECRET_REVEALED',
        'SECRET_ROTATED', 'SECRET_SET', 'HEADER_REVEALED', 'HEADER_SET', 'HEADER_CLEARED',
        'TOO_LARGE', 'CHECKS_FAILED', 'ACCESS_LOST')) NOT VALID;
ALTER TABLE webhook_activity VALIDATE CONSTRAINT ck_webhook_activity_action;
