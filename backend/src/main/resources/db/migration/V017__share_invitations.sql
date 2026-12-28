CREATE TABLE share_invitations (
    id                UUID PRIMARY KEY,
    connection_id     UUID         NOT NULL,
    recipient_email   VARCHAR(255) NOT NULL,
    owner_user_id     BIGINT       NOT NULL,
    status            VARCHAR(16)  NOT NULL,
    created_at        TIMESTAMP WITH TIME ZONE NOT NULL,
    responded_at      TIMESTAMP WITH TIME ZONE,
    accepted_at       TIMESTAMP WITH TIME ZONE,
    invitation_count  SMALLINT     NOT NULL DEFAULT 1,
    CONSTRAINT uq_share_invitations UNIQUE (connection_id, recipient_email)
);

CREATE INDEX idx_share_invitations_gate ON share_invitations (connection_id, recipient_email, status);
CREATE INDEX idx_share_invitations_recipient ON share_invitations (recipient_email, status);

-- Declining only stamps declined_at, it does not delete the share rows, so a pair that declined
-- usually also appears in the second insert. If that one won, their access would come back live.
INSERT INTO share_invitations (id, connection_id, recipient_email, owner_user_id, status,
                               created_at, responded_at, accepted_at, invitation_count)
SELECT gen_random_uuid(), connection_id, recipient_email, owner_user_id, 'DECLINED',
       created_at, declined_at, NULL, 1
FROM share_recipients
WHERE declined_at IS NOT NULL;

-- Everything live at the cut-over is grandfathered. responded_at and accepted_at are fabricated --
-- there was never a response. min(owner_user_id) is arbitrary tie-breaking for a case share()
-- cannot produce, as V009 says.
INSERT INTO share_invitations (id, connection_id, recipient_email, owner_user_id, status,
                               created_at, responded_at, accepted_at, invitation_count)
SELECT gen_random_uuid(), connection_id, recipient_email, min(owner_user_id), 'ACCEPTED',
       min(created_at) AT TIME ZONE 'UTC', min(created_at) AT TIME ZONE 'UTC',
       min(created_at) AT TIME ZONE 'UTC', 1
FROM connection_shares
GROUP BY connection_id, recipient_email
ON CONFLICT (connection_id, recipient_email) DO NOTHING;
