package com.streamvessel.be.mcp.oauth;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import lombok.Getter;
import lombok.Setter;

/**
 * A client registered through open DCR, or one described by a Client ID Metadata Document, whose
 * row caches the document ({@link ClientMetadataDocuments}). Only what differs between clients is
 * stored; the scopes, grant types and token settings are the same for all of them and are applied
 * in code by {@link McpOAuthClients#shape}, so a stored row cannot carry scopes its registrant
 * asked for.
 */
@Entity
@Table(name = "mcp_oauth_client")
@Getter
@Setter
public class McpOAuthClient {

    /** The framework's internal id, distinct from {@link #clientId}. */
    @Id
    @Column(nullable = false, updatable = false, length = 64)
    private String id;

    /** Opaque for a DCR client; the document's URL for a CIMD one. */
    @Column(nullable = false, unique = true, length = ClientMetadataDocuments.MAX_CLIENT_ID_LENGTH)
    private String clientId;

    @Column(length = McpOAuthClients.MAX_NAME_LENGTH)
    private String clientName;

    /** One URI per line. */
    @Column(nullable = false, columnDefinition = "text")
    private String redirectUris;

    @Column(nullable = false)
    private Instant createdAt;

    /** When the metadata document was last fetched; null for a DCR client, which has none. */
    private Instant metadataFetchedAt;
}
