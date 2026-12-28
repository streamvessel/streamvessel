package com.streamvessel.be.publiclink;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/** One file or folder of a connection, readable by anyone holding the link. See V037. */
@Entity
@Table(name = "public_links")
@Getter
@Setter
public class PublicLink {
    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false)
    private Long userId;

    @Column(nullable = false)
    private UUID connectionId;

    @Column(nullable = false)
    private String bucket;

    /** The file's key, or the folder's prefix with its trailing slash. Absolute, never scope-relative. */
    @Column(nullable = false, length = 1024)
    private String objectKey;

    @Column(nullable = false)
    private boolean folder;

    @Column(nullable = false, unique = true, length = 64)
    private String tokenHash;

    @Column(nullable = false)
    private String tokenCiphertext;

    @Column
    private String passwordHash;

    @Column(nullable = false)
    private Instant createdAt;

    @Column
    private Instant expiresAt;

    boolean hasPassword() {
        return passwordHash != null;
    }

    boolean isExpiredAt(Instant now) {
        return expiresAt != null && !expiresAt.isAfter(now);
    }
}
