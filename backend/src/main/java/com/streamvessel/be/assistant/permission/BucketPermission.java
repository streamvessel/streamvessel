package com.streamvessel.be.assistant.permission;

import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.FilePermissions;
import com.streamvessel.be.mcp.token.FilePermissionsConverter;
import jakarta.persistence.Column;
import jakarta.persistence.Convert;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/**
 * The assistant on one AI service may read this bucket: its file names and contents may go to that
 * service (docs/design-notes/assistant.md, rule 1).
 */
@Entity
@Table(name = "assistant_bucket_permissions")
@Getter
@Setter
public class BucketPermission {

    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false, updatable = false)
    private Long userId;

    @Column(nullable = false, updatable = false)
    private UUID aiServiceId;

    @Column(nullable = false, updatable = false)
    private UUID connectionId;

    @Column(nullable = false, updatable = false, length = 255)
    private String bucket;

    @Column(nullable = false, length = 64)
    @Convert(converter = FilePermissionsConverter.class)
    private FilePermissions filePermissions;

    @Column(nullable = false, updatable = false)
    private Instant createdAt;

    /** The MCP file permissions a read runs with. */
    public static final FilePermissions READING = FilePermissions.of(FilePermission.LIST, FilePermission.OPEN);
}
