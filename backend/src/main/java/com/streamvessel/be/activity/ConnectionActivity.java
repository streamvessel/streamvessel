package com.streamvessel.be.activity;

import com.streamvessel.be.repository.entity.HistoryAccess;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.Setter;

/** One change to a connection's history or to who may see it; see docs/design-notes/connection-activity.md. */
@Entity
@Table(name = "connection_activity")
@Getter
@Setter
public class ConnectionActivity {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false)
    private UUID connectionId;

    @Column(nullable = false)
    private Long ownerUserId;

    @Column(nullable = false)
    private Long actorUserId;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    private ActorKind actorKind;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    private ActivityChannel channel;

    @Column
    private UUID tokenId;

    @Column(length = 100)
    private String tokenName;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 32)
    private ConnectionActivityAction action;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    private ConnectionActivityOutcome outcome;

    @Column(length = 255)
    private String bucket;

    @Column(length = 1024)
    private String objectKey;

    @Column(length = 1024)
    private String versionId;

    /** When that version was written, taken when the row was, so the row still names it after a purge. */
    @Column
    private Instant versionLastModified;

    /** Set on a share's History change: whose share it was. */
    @Column(length = 320)
    private String recipientEmail;

    /** Set on a share's History change: the value it was set to. */
    @Enumerated(EnumType.STRING)
    @Column(length = 16)
    private HistoryAccess historyAccess;

    @Column(nullable = false)
    private Instant at;

    static ConnectionActivity of(
            ConnectionActor actor,
            ConnectionActivityAction action,
            ConnectionActivityOutcome outcome,
            String bucket,
            String objectKey,
            String versionId,
            Instant versionLastModified,
            Instant at) {
        ConnectionActivity row = new ConnectionActivity();
        row.connectionId = actor.connectionId();
        row.ownerUserId = actor.ownerUserId();
        row.actorUserId = actor.actorUserId();
        row.actorKind = actor.kind();
        row.channel = actor.channel();
        row.tokenId = actor.tokenId();
        row.tokenName = actor.tokenName();
        row.action = action;
        row.outcome = outcome;
        row.bucket = bucket;
        row.objectKey = objectKey;
        row.versionId = versionId;
        row.versionLastModified = versionLastModified;
        row.at = at;
        return row;
    }
}
