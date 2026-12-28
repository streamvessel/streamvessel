-- The automations permission chosen on the OAuth consent screen (#446), held on the authorization
-- until the code is exchanged and the grant row takes it. Null before consent and on every
-- authorization made before this, which the exchange reads as NONE, so this grants nothing.
ALTER TABLE mcp_oauth_authorization ADD COLUMN consent_automations VARCHAR(16);
-- NOT VALID then VALIDATE, as squawk asks for a live table (see V040).
ALTER TABLE mcp_oauth_authorization
    ADD CONSTRAINT ck_mcp_oauth_authorization_consent_automations
        CHECK (consent_automations IN ('NONE', 'VIEW', 'MANAGE')) NOT VALID;
ALTER TABLE mcp_oauth_authorization VALIDATE CONSTRAINT ck_mcp_oauth_authorization_consent_automations;
