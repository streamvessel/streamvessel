-- Notification state, the decline flag and the rate-limit ledger for one (connection, recipient).
--
-- Keyed by (connection_id, recipient_email) rather than by share id, and never deleted when a
-- share is revoked: everything here must survive revoke-and-re-grant, or the ledger resets, the
-- notification re-fires and the decline clears. See ConnectionShareService#share.
CREATE TABLE share_recipients (
    id              UUID                     NOT NULL,
    connection_id   UUID                     NOT NULL,
    owner_user_id   BIGINT                   NOT NULL,
    recipient_email VARCHAR(255)             NOT NULL,
    created_at      TIMESTAMP WITH TIME ZONE NOT NULL,
    notified_at     TIMESTAMP WITH TIME ZONE,
    notify_status   VARCHAR(16)              NOT NULL DEFAULT 'PENDING',
    notify_count    SMALLINT                 NOT NULL DEFAULT 0,
    notify_attempts SMALLINT                 NOT NULL DEFAULT 0,
    declined_at     TIMESTAMP WITH TIME ZONE,
    PRIMARY KEY (id),
    CONSTRAINT uq_share_recipients UNIQUE (connection_id, recipient_email)
);

CREATE INDEX idx_share_recipients_owner_created ON share_recipients (owner_user_id, created_at);
CREATE INDEX idx_share_recipients_recipient     ON share_recipients (recipient_email);
-- The global new-recipient alarm counts on created_at alone; the composite above leads with
-- owner_user_id and cannot serve it. Same reason as V007's pair.
CREATE INDEX idx_share_recipients_created       ON share_recipients (created_at);

-- The windowed mail ceilings count sends, and one row above can send more than once, so counting
-- rows by notified_at under-counts every send after the first. Purgeable, unlike share_recipients.
CREATE TABLE share_notification_sends (
    id              UUID                     NOT NULL,
    recipient_email VARCHAR(255)             NOT NULL,
    sent_at         TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (id)
);

CREATE INDEX idx_share_sends_recipient_sent ON share_notification_sends (recipient_email, sent_at);
-- Its own index: the composite cannot answer the global window. Same reason as V007's pair.
CREATE INDEX idx_share_sends_sent           ON share_notification_sends (sent_at);

-- max-connections-per-owner-per-recipient counts live shares; V008's index is owner-only.
CREATE INDEX idx_connection_shares_owner_recipient
    ON connection_shares (owner_user_id, recipient_email);

-- SKIPPED, so a share granted before notification existed is never announced as news on deploy.
-- min(owner_user_id) is arbitrary tie-breaking for a case share() cannot produce -- it requires
-- ownership -- and is here only to satisfy the GROUP BY.
INSERT INTO share_recipients (id, connection_id, owner_user_id, recipient_email,
                              created_at, notify_status, notify_count, notify_attempts)
SELECT gen_random_uuid(), connection_id, min(owner_user_id), recipient_email,
       min(created_at) AT TIME ZONE 'UTC', 'SKIPPED', 0, 0
FROM connection_shares
GROUP BY connection_id, recipient_email;
