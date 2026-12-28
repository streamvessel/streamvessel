package com.streamvessel.be.webhook;

import com.streamvessel.be.webhook.dto.ActorType;
import com.streamvessel.be.webhook.dto.AutomationStatus;
import com.streamvessel.be.webhook.dto.ManagedBy;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.Version;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/** One automation: a watched folder and where its new files are sent. See V040. */
@Entity
@Table(name = "webhook_subscription")
@Getter
@Setter
public class WebhookSubscription {
    @Id
    @Column(nullable = false, updatable = false)
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(nullable = false)
    private Long userId;

    /** The token that created it; it is deleted with that token. Null when created from a web session. */
    @Column
    private UUID tokenId;

    @Column(nullable = false, length = 100)
    private String name;

    @Column(nullable = false)
    private UUID connectionId;

    @Column(nullable = false)
    private String bucket;

    /** Folder-normalized; empty is the whole bucket. */
    @Column(nullable = false, length = 1024)
    private String prefix;

    @Column(nullable = false)
    private boolean recursive;

    @Column(length = 200)
    private String glob;

    @Column(nullable = false)
    private int intervalSeconds;

    @Column(nullable = false, length = 2048)
    private String targetUrl;

    @Column(nullable = false, length = 260)
    private String targetHost;

    /** 0 sends no download link. */
    @Column(nullable = false)
    private int linkMinutes;

    @Column(nullable = false)
    private boolean signatureEnabled;

    @Column(nullable = false, length = 64)
    private String salt;

    @Column(length = 512)
    private String secretEncrypted;

    @Column(length = 512)
    private String previousSecretEncrypted;

    @Column
    private Instant previousSecretUntil;

    @Column(length = 64)
    private String headerName;

    @Column(length = 2048)
    private String headerValueEncrypted;

    @Enumerated(EnumType.STRING)
    @Column(length = 16)
    private ManagedBy managedBy;

    @Column(length = 200)
    private String managedWorkflowId;

    @Column(length = 200)
    private String managedWorkflowName;

    @Column(length = 2048)
    private String managedEditorUrl;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 32)
    private AutomationStatus status;

    @Column(nullable = false)
    private long missedEvents;

    @Column
    private Instant failingSince;

    @Column
    private Integer lastStatusCode;

    @Column
    private Instant lastCheckedAt;

    @Column
    private Instant nextCheckAt;

    /** Until when a worker is listing the folder, so others leave it alone; see {@link #watchRevision}. */
    @Column(name = "check_lease_until")
    private Instant takenUntil;

    @Column
    private Instant lastSentAt;

    @Column
    private Instant scanFloor;

    @Column
    private byte[] scanSeen;

    /** See V042: a check saves only if this is still the value it was taken with. */
    @Column(nullable = false)
    private long watchRevision;

    /** Storage failures in a row; cleared by the next check that lists the folder. */
    @Column(nullable = false)
    private int checkFailures;

    @Column
    private Instant checkFailingSince;

    /** The last failure's code, never its message. */
    @Column(length = 100)
    private String checkError;

    @Column(nullable = false)
    private Instant createdAt;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    private ActorType createdByType;

    @Column(length = 100)
    private String createdByName;

    @Version
    @Column(nullable = false)
    private long version;

    boolean isManaged() {
        return managedBy != null;
    }

    /**
     * Forgets the watch's place, so the next check is a first check and sends nothing. Ends any
     * check in flight too: the revision moves on, so its save discards what it found.
     */
    void restartWatch(Instant now) {
        watchRevision++;
        takenUntil = null;
        scanFloor = null;
        scanSeen = null;
        lastCheckedAt = null;
        nextCheckAt = now;
        clearCheckFailures();
    }

    public void clearCheckFailures() {
        checkFailures = 0;
        checkFailingSince = null;
        checkError = null;
    }
}
