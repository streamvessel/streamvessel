-- The bridge-mode token signer's keys (provider/signer/). The private key is a JWK encrypted with
-- app.password, like a connection's secret key; the public key is published in the JWKS while the row
-- exists. See docs/design-notes/provider-token-signer.md.
CREATE TABLE provider_signing_keys (
    key_id       VARCHAR(64)              NOT NULL,
    generation   INTEGER                  NOT NULL,
    private_key  TEXT                     NOT NULL,
    salt         VARCHAR(32)              NOT NULL,
    public_key   TEXT                     NOT NULL,
    signs_from   TIMESTAMP WITH TIME ZONE NOT NULL,
    created_at   TIMESTAMP WITH TIME ZONE NOT NULL,
    PRIMARY KEY (key_id),
    CONSTRAINT uq_provider_signing_keys_generation UNIQUE (generation)
);
