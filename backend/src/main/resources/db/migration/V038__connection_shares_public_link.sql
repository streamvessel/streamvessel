-- A share a visitor made for themselves by adding a public link to their account (step 2 of public
-- links). public_link_id names the link it came from; null for a share an owner granted by email.
-- expires_at is the link's own expiry, copied so the two recipient-side reads can drop an expired
-- share without joining public_links; null for a share that lives until it is removed.
--
-- Expand only: both nullable, no default. A share with public_link_id set needs no accepted
-- invitation (adding the link is the consent) and is deleted when its link is revoked.
-- No FOREIGN KEY, as everywhere else (V001's header): a link whose row is gone leaves shares
-- PublicLinkService#revoke has already deleted.
ALTER TABLE connection_shares ADD COLUMN public_link_id UUID;
ALTER TABLE connection_shares ADD COLUMN expires_at TIMESTAMP WITH TIME ZONE;

-- Revoking a link deletes the shares it made, by public_link_id. A plain CREATE INDEX, not
-- CONCURRENTLY: Flyway holds a transaction open on its own connection while it migrates, and a
-- concurrent build waits for every open transaction to end, so it waits on Flyway for ever (found
-- booting against a real Postgres). connection_shares is small, so the brief write lock costs nothing.
-- squawk-ignore require-concurrent-index-creation
CREATE INDEX idx_connection_shares_public_link ON connection_shares (public_link_id);
