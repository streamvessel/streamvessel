package com.streamvessel.be.mcp.token;

import jakarta.persistence.*;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

@Entity
@Table(name = "mcp_access_token")
@Getter
@Setter
public class McpAccessToken {
    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false)
    private Long userId;

    @Column(nullable = false, length = 100)
    private String name;

    /** Null for an {@link McpTokenKind#OAUTH} grant, which is reached through its OAuth tokens instead. */
    @Column(unique = true, length = 64)
    private String tokenHash;

    @Column(length = 16)
    private String tokenPrefix;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    private McpTokenKind kind = McpTokenKind.PERSONAL;
    /**
     * The {@code scope} column, which held one tier before V052 and holds the permission names now
     * (see {@link FilePermissionsConverter}).
     */
    @Convert(converter = FilePermissionsConverter.class)
    @Column(name = "scope", nullable = false, length = 64)
    private FilePermissions filePermissions = FilePermissions.of();

    /** Independent of the file permissions: neither implies an automations permission. */
    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    private McpAutomationPermission automations = McpAutomationPermission.NONE;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    private McpTokenPurpose purpose = McpTokenPurpose.AGENT;

    @Column(nullable = false)
    private Instant createdAt;

    @Column
    private Instant lastUsedAt;

    @Column(nullable = false)
    private Instant expiresAt;

    @Column
    private Instant revokedAt;

    /** Not revoked and not yet expired: the one rule for whether this row still authenticates anyone. */
    public boolean isLiveAt(Instant now) {
        return revokedAt == null && expiresAt != null && expiresAt.isAfter(now);
    }
}
