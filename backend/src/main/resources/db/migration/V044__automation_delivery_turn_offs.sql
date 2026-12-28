-- The delivery worker's turn-off reasons (#445): TARGET_GONE when the target answers 410 Gone,
-- DELIVERIES_FAILED after 3 days of failed deliveries, so the activity log and the owner's
-- notification say which. Widening, not removing: the constraint is re-added just below with every
-- old value in the same Flyway transaction, as V042 does; NOT VALID then VALIDATE for a live table.
-- squawk-ignore ban-drop-constraint
ALTER TABLE webhook_activity DROP CONSTRAINT ck_webhook_activity_action;
ALTER TABLE webhook_activity
    ADD CONSTRAINT ck_webhook_activity_action CHECK (action IN (
        'CREATED', 'UPDATED', 'PAUSED', 'RESUMED', 'DISABLED', 'ADDRESS_APPROVED', 'SECRET_REVEALED',
        'SECRET_ROTATED', 'SECRET_SET', 'HEADER_REVEALED', 'HEADER_SET', 'HEADER_CLEARED',
        'TOO_LARGE', 'CHECKS_FAILED', 'ACCESS_LOST', 'TARGET_GONE', 'DELIVERIES_FAILED')) NOT VALID;
ALTER TABLE webhook_activity VALIDATE CONSTRAINT ck_webhook_activity_action;
