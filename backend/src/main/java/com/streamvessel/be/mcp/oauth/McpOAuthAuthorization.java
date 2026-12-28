package com.streamvessel.be.mcp.oauth;

import com.streamvessel.be.mcp.token.McpAutomationPermission;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.Version;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/** One authorization as {@link HashingAuthorizationService} stores it: hashes only. See V026. */
@Entity
@Table(name = "mcp_oauth_authorization")
@Getter
@Setter
public class McpOAuthAuthorization {

    @Id
    @Column(nullable = false, updatable = false, length = 64)
    private String id;

    /**
     * Two refreshes racing on one authorization must not both rotate it. A wrapper, so a new row is
     * told apart by a null version and a row deleted under a save fails it rather than reappearing.
     */
    @Version
    @Column(nullable = false)
    private Long version;

    @Column(nullable = false, length = 64)
    private String registeredClientId;

    @Column(nullable = false)
    private String principalName;

    /** Space-separated. */
    @Column(nullable = false)
    private String authorizedScopes;

    @Column(nullable = false)
    private Instant createdAt;

    @Column(columnDefinition = "text")
    private String requestAuthorizationUri;

    @Column(columnDefinition = "text")
    private String requestRedirectUri;

    /** Space-separated. */
    @Column
    private String requestScopes;

    /** The client's own state, which it chose and will see again; not a secret of ours. */
    @Column(columnDefinition = "text")
    private String requestState;

    /** The request's additional parameters (PKCE challenge and method among them) as JSON. */
    @Column(columnDefinition = "text")
    private String requestAdditional;

    @Column(unique = true, length = 64)
    private String stateHash;

    @Column(unique = true, length = 64)
    private String codeHash;

    @Column
    private Instant codeIssuedAt;

    @Column
    private Instant codeExpiresAt;

    @Column(nullable = false)
    private boolean codeInvalidated;

    @Column(unique = true, length = 64)
    private String accessHash;

    @Column
    private Instant accessIssuedAt;

    @Column
    private Instant accessExpiresAt;

    @Column(nullable = false)
    private boolean accessInvalidated;

    @Column(unique = true, length = 64)
    private String previousAccessHash;

    @Column
    private Instant previousAccessExpiresAt;

    @Column(unique = true, length = 64)
    private String refreshHash;

    @Column
    private Instant refreshIssuedAt;

    @Column
    private Instant refreshExpiresAt;

    @Column(nullable = false)
    private boolean refreshInvalidated;

    @Column(unique = true, length = 64)
    private String previousRefreshHash;

    @Column
    private Instant previousRefreshRotatedAt;

    @Column(nullable = false)
    private boolean previousRefreshRetried;

    @Column
    private Long consentUserId;

    @Column
    private Instant consentExpiresAt;

    /**
     * The consent's places in the token API's {@code scopes} shape, until the code is exchanged and
     * they become the grant's scope rows; null for the whole account, and once exchanged.
     */
    @Column(columnDefinition = "text")
    private String consentConnectionScopes;

    /** The consent's automations permission until the code is exchanged; null reads as {@code NONE}. */
    @Enumerated(EnumType.STRING)
    @Column(length = 16)
    private McpAutomationPermission consentAutomations;

    /** The {@code mcp_access_token} row this connection is, once its code has been exchanged. */
    @Column
    private UUID grantId;
}
