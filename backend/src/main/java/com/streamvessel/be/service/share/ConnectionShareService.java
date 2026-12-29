package com.streamvessel.be.service.share;

import com.streamvessel.be.activity.ConnectionActivityRecorder;
import com.streamvessel.be.activity.ConnectionActor;
import com.streamvessel.be.feature.FeatureSwitches;
import com.streamvessel.be.repository.ConnectionShareRepository;
import com.streamvessel.be.repository.PendingShareRow;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.ConnectionShareEntity;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.InvitationStatus;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.ShareInvitationEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.repository.entity.ShareRecipientEntity;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.ConnectorGuard;
import com.streamvessel.be.service.share.upload.ShareUploadRepository;
import com.streamvessel.be.util.BucketPath;
import com.streamvessel.be.util.Emails;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

/**
 * Grants of scoped access to a storage connection.
 *
 * <p>Every lookup is scoped by owner or recipient, so anything belonging to someone else is simply
 * not found — 404, never a 403 that would confirm the row exists.
 */
@Service
@RequiredArgsConstructor
public class ConnectionShareService {

    private final ConnectionShareRepository connectionShareRepository;
    private final S3ConnectionRepository s3ConnectionRepository;
    private final UserRepository userRepository;
    private final ShareRecipientService shareRecipientService;
    private final ShareInvitationService shareInvitationService;
    private final FeatureSwitches features;
    private final ShareUploadRepository shareUploadRepository;
    private final ConnectionActivityRecorder activity;

    /**
     * How {@code user} may reach {@code connectionId} — as owner, or through the scopes shared
     * with them. On the hot path: every object operation resolves through here.
     *
     * @throws ResponseStatusException 404 when they have neither
     */
    @Transactional(readOnly = true)
    public ConnectionAccess resolveAccess(User user, UUID connectionId) {
        return findAccess(user, connectionId).orElseThrow(ConnectionShareService::connectionNotFound);
    }

    /** As {@link #resolveAccess}, empty instead of a 404, for callers outside a web request. */
    @Transactional(readOnly = true)
    public Optional<ConnectionAccess> findAccess(User user, UUID connectionId) {
        // A share can outlive the connection it points at, so one lookup answers both "does it
        // exist" and "do they own it".
        S3ConnectionEntity connection =
                s3ConnectionRepository.findById(connectionId).orElse(null);
        if (connection == null) {
            return Optional.empty();
        }
        if (connection.getUserId().equals(user.getId())) {
            return Optional.of(ConnectionAccess.asOwner(connection));
        }
        if (!features.sharing()) {
            return Optional.empty();
        }
        List<ConnectionShareEntity> shares = switchedOn(Emails.normalized(user.getEmail())
                .map(recipient ->
                        connectionShareRepository.findAllByConnectionIdAndRecipientEmail(connectionId, recipient))
                .orElse(List.of()));
        if (shares.isEmpty()) {
            return Optional.empty();
        }
        Grant grant = toGrant(connection, shares);
        if (grant.scopes().isEmpty()) {
            return Optional.empty();
        }
        return Optional.of(ConnectionAccess.asRecipient(connection, grant, shares));
    }

    /**
     * The shares whose features are switched on; the rest read like no share at all until switched
     * back on. Sharing ({@code app.share.enabled}) is checked before the read. A share added from a
     * public link also needs {@code app.public-links.enabled}, as the link itself does.
     */
    private List<ConnectionShareEntity> switchedOn(List<ConnectionShareEntity> shares) {
        return shares.stream()
                .filter(share -> share.getPublicLinkId() == null || features.publicLinks())
                .toList();
    }

    /**
     * Connections shared with {@code user}. Shares whose connection has been deleted are dropped,
     * and so are those left granting nothing by a narrowed connection scope — the row is inert
     * either way, but it must not surface as a phantom entry.
     */
    @Transactional(readOnly = true)
    public List<SharedConnection> findReceived(User user) {
        if (!features.sharing()) {
            return List.of();
        }
        List<ConnectionShareEntity> shares = switchedOn(Emails.normalized(user.getEmail())
                .map(connectionShareRepository::findAllByRecipientEmail)
                .orElse(List.of()));
        Map<UUID, S3ConnectionEntity> connections = byId(shares.stream()
                .map(ConnectionShareEntity::getConnectionId)
                .distinct()
                .toList());
        Map<Long, String> ownerEmails = ownerEmails(connections.values());
        return shares.stream()
                .filter(share -> connections.containsKey(share.getConnectionId()))
                .collect(Collectors.groupingBy(ConnectionShareEntity::getConnectionId))
                .entrySet()
                .stream()
                .sorted(Map.Entry.comparingByKey())
                .map(entry -> {
                    S3ConnectionEntity connection = connections.get(entry.getKey());
                    return new SharedConnection(
                            connection,
                            ownerEmails.get(connection.getUserId()),
                            entry.getValue(),
                            toGrant(connection, entry.getValue()));
                })
                .filter(shared -> !shared.grant().scopes().isEmpty())
                .toList();
    }

    /**
     * Invitations awaiting an answer. The repository read is recipient-keyed and filtered to
     * PENDING rather than to acceptance — the same risk shape as {@link #findReceived}'s read, so
     * both of its phantom filters apply here too: a connection that no longer exists, and one
     * narrowed since the grant so nothing of it survives.
     */
    @Transactional(readOnly = true)
    public List<PendingShare> findPending(User user) {
        List<PendingShareRow> rows = Emails.normalized(user.getEmail())
                .map(connectionShareRepository::findPendingByRecipientEmail)
                .orElse(List.of());
        Map<UUID, S3ConnectionEntity> connections =
                byId(rows.stream().map(PendingShareRow::connectionId).distinct().toList());
        Map<Long, String> ownerEmails = ownerEmails(connections.values());
        return rows.stream()
                .filter(row -> connections.containsKey(row.connectionId()))
                .collect(Collectors.groupingBy(PendingShareRow::connectionId))
                .entrySet()
                .stream()
                .sorted(Map.Entry.comparingByKey())
                .map(entry -> toPendingShare(connections.get(entry.getKey()), ownerEmails, entry.getValue()))
                .filter(pending -> !pending.grant().scopes().isEmpty())
                .toList();
    }

    private static PendingShare toPendingShare(
            S3ConnectionEntity connection, Map<Long, String> ownerEmails, List<PendingShareRow> rows) {
        Grant grant = new Grant(rows.stream()
                        .map(row ->
                                new ShareScope(row.bucket(), row.keyPrefix(), row.permission(), row.historyAccess()))
                        .toList())
                .within(BucketPath.parse(connection.getBucketPath()));
        return new PendingShare(
                connection.getId(),
                Connector.orDefault(connection.getConnector()),
                ownerEmails.get(connection.getUserId()),
                connection.getConnectionName(),
                grant,
                rows);
    }

    /**
     * Recipient-side. 204 on success; 404 exactly when the caller holds no invitation for this
     * connection — otherwise this becomes a share-existence probe.
     */
    @Transactional
    public void accept(User user, UUID connectionId) {
        String recipient = Emails.normalized(user.getEmail()).orElseThrow(ConnectionShareService::shareNotFound);
        if (!shareInvitationService.accept(connectionId, recipient)) {
            throw shareNotFound();
        }
    }

    /**
     * Recipient-side. One statement decides the answer: an invitation exists and is now declined
     * (204), or none did (404) — see {@link ShareInvitationService#decline}.
     */
    @Transactional
    public void decline(User user, UUID connectionId) {
        String recipient = Emails.normalized(user.getEmail()).orElseThrow(ConnectionShareService::shareNotFound);
        // A share added from a public link has no invitation; leaving deletes it instead.
        boolean leftLinks = connectionShareRepository.deleteAddedFromPublicLinks(connectionId, recipient) > 0;
        if (!shareInvitationService.decline(connectionId, recipient) && !leftLinks) {
            throw shareNotFound();
        }
    }

    /** The shared view of an already-resolved access. The owner's email costs a lookup, so it is
     *  fetched here rather than in {@link #resolveAccess}, which runs on every object operation. */
    @Transactional(readOnly = true)
    public SharedConnection describe(ConnectionAccess access) {
        return new SharedConnection(
                access.connection(), ownerEmailOf(access.connection()), access.shares(), access.grant());
    }

    private String ownerEmailOf(S3ConnectionEntity connection) {
        return userRepository
                .findById(connection.getUserId())
                .map(User::getEmail)
                .orElse(null);
    }

    /** Grants the owner has made — all of them, or just one connection's when {@code connectionId}
     *  is given, so a global "shared by me" view is one call rather than one per connection. */
    @Transactional(readOnly = true)
    public List<GrantedShare> findGranted(User owner, UUID connectionId) {
        if (connectionId != null) {
            requireOwnedConnection(owner, connectionId);
            return withRecipients(
                    connectionShareRepository.findAllByConnectionIdAndOwnerUserId(connectionId, owner.getId()),
                    shareRecipientService.findAllForConnection(connectionId),
                    shareInvitationService.findAllForConnection(connectionId));
        }
        // Unnarrowed, this is the only path that can reach a share whose connection was deleted;
        // the narrowed one 404s first. An orphan is inert but unnameable, so drop it here too.
        List<ConnectionShareEntity> shares = connectionShareRepository.findAllByOwnerUserId(owner.getId());
        Set<UUID> live = byId(shares.stream()
                        .map(ConnectionShareEntity::getConnectionId)
                        .distinct()
                        .toList())
                .keySet();
        return withRecipients(
                shares.stream()
                        .filter(share -> live.contains(share.getConnectionId()))
                        .toList(),
                shareRecipientService.findAllForOwner(owner.getId()),
                shareInvitationService.findAllForOwner(owner.getId()));
    }

    /** One indexed query per side, no in-clause — the bind-parameter batching the old
     *  registration lookup needed does not arise. */
    private List<GrantedShare> withRecipients(
            List<ConnectionShareEntity> shares,
            List<ShareRecipientEntity> recipients,
            List<ShareInvitationEntity> invitations) {
        Map<PairKey, ShareRecipientEntity> recipientsByKey = recipients.stream()
                // Merge kept: the key normalises case, and the unique constraint does not.
                .collect(Collectors.toMap(ConnectionShareService::pairKey, Function.identity(), (a, b) -> a));
        Map<PairKey, ShareInvitationEntity> invitationsByKey = invitations.stream()
                .collect(Collectors.toMap(ConnectionShareService::pairKey, Function.identity(), (a, b) -> a));
        return shares.stream()
                .map(share -> {
                    PairKey key = pairKey(share);
                    ShareInvitationEntity invitation = invitationsByKey.get(key);
                    return new GrantedShare(
                            share,
                            recipientsByKey.get(key),
                            InvitationMail.NOT_DUE,
                            invitation == null ? null : invitation.getAcceptedAt());
                })
                .toList();
    }

    private record PairKey(UUID connectionId, String recipientEmail) {}

    private static PairKey pairKey(ShareRecipientEntity recipient) {
        return new PairKey(recipient.getConnectionId(), Emails.normalize(recipient.getRecipientEmail()));
    }

    private static PairKey pairKey(ConnectionShareEntity share) {
        return new PairKey(share.getConnectionId(), Emails.normalize(share.getRecipientEmail()));
    }

    private static PairKey pairKey(ShareInvitationEntity invitation) {
        return new PairKey(invitation.getConnectionId(), Emails.normalize(invitation.getRecipientEmail()));
    }

    /** {@link #share(User, UUID, String, String, String, SharePermission, HistoryAccess)} without a history. */
    @Transactional
    public GrantedShare share(
            User owner,
            UUID connectionId,
            String recipientEmail,
            String bucket,
            String keyPrefix,
            SharePermission permission) {
        return share(owner, connectionId, recipientEmail, bucket, keyPrefix, permission, null);
    }

    /**
     * Grants one scope. Re-sharing a scope the recipient already holds updates its level instead
     * of failing, so the caller never has to look up the existing share id first — and that holds
     * under concurrency too: {@code uq_connection_shares_scope} settles which of two identical
     * grants inserts, and the loser adopts the winner's row.
     *
     * @param history what the recipient may do with history, or null: no history on a new grant,
     *     and on a re-grant what the share already had, clamped to the new level
     */
    @Transactional
    public GrantedShare share(
            User owner,
            UUID connectionId,
            String recipientEmail,
            String bucket,
            String keyPrefix,
            SharePermission permission,
            HistoryAccess history) {
        requireHistoryFits(history, permission);
        S3ConnectionEntity connection = requireOwnedConnection(owner, connectionId);
        // A share is a grant over a bucket and a prefix; a connector with no buckets has none.
        ConnectorGuard.requireObjectStorage(connection);
        requireKeepsHistory(connectionId, history);
        // Recipients know the owner only by email.
        String ownerEmail = Emails.normalized(owner.getEmail())
                .orElseThrow(() -> new ResponseStatusException(
                        HttpStatus.CONFLICT, "Sharing needs an email address on your account"));
        String recipient = Emails.normalize(recipientEmail);
        if (recipient.equals(ownerEmail)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Cannot share a connection with yourself");
        }
        // An empty bucket grants the whole connection, so a blank-but-present value — the shape a
        // client sends for "nothing selected" — must not be read as intent to share everything.
        if (bucket != null && bucket.isBlank()) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST, "Name a bucket, or omit the field entirely to share the whole connection");
        }
        String scopedBucket = bucket == null ? "" : bucket.trim();
        String scopedPrefix = ShareScope.normalize(BucketPath.stripLeadingSlashes(keyPrefix));
        if (scopedPrefix.length() > ShareScope.MAX_KEY_PREFIX_LENGTH) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "Key prefix is too long; it may be at most " + ShareScope.MAX_KEY_PREFIX_LENGTH
                            + " characters once a trailing slash is added");
        }
        if (scopedBucket.isEmpty() && !scopedPrefix.isEmpty()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "A key prefix requires a bucket");
        }
        requireScopeWithinConnection(connection, scopedBucket, scopedPrefix);

        // After the ownership check and every validation, before any write: a refusal must leave
        // no trace, and record()'s own ceilings must precede its REQUIRES_NEW insert.
        ShareRecipientEntity recipientRow = shareRecipientService.record(owner.getId(), connectionId, recipient);

        // Read before this grant writes its own share row.
        boolean heldNothing = !connectionShareRepository.existsByConnectionIdAndOwnerUserIdAndRecipientEmail(
                connectionId, owner.getId(), recipient);
        // Must stay after record(), whose ceilings can still 429: this upsert is REQUIRES_NEW, so
        // a refusal above would strand a PENDING invitation and a spent count.
        boolean invitationInserted = shareInvitationService.grant(owner.getId(), connectionId, recipient);
        // Read after grant(): a re-grant to an already-accepted pair inserts nothing and flips
        // nothing, so acceptedAt here is whatever the pair's prior answer left behind.
        Optional<ShareInvitationEntity> invitation = shareInvitationService.find(connectionId, recipient);
        Instant acceptedAt =
                invitation.map(ShareInvitationEntity::getAcceptedAt).orElse(null);
        InvitationMail invitationMail = invitationMail(invitation, invitationInserted, heldNothing, recipientRow);

        ConnectionShareEntity share =
                findScope(connectionId, recipient, scopedBucket, scopedPrefix).orElse(null);
        if (share == null) {
            ConnectionShareEntity fresh = newShare(connectionId, owner.getId(), recipient, scopedBucket, scopedPrefix);
            fresh.setPermission(permission);
            fresh.setHistoryAccess(history == null ? HistoryAccess.NONE : history);
            try {
                ConnectionShareEntity saved = connectionShareRepository.saveAndFlush(fresh);
                recordHistoryChange(saved, HistoryAccess.NONE);
                return new GrantedShare(saved, recipientRow, invitationMail, acceptedAt);
            } catch (DataIntegrityViolationException e) {
                // An identical grant won the unique-scope race. Only the insert's own transaction
                // (REQUIRES_NEW, see the repository) was aborted; this one ran no failed statement,
                // and READ_COMMITTED gives the re-read a fresh snapshot — taken after the winner
                // committed, since the violation cannot surface before it does. Narrow on purpose,
                // mirroring ConnectionReportService: a violation the re-read cannot explain is not
                // a lost race, and reporting it as a granted share would be worse than the 500.
                share = findScope(connectionId, recipient, scopedBucket, scopedPrefix)
                        .orElseThrow(() -> e);
            }
        }
        forgetUploadsLeavingUploadOnly(share, permission);
        // A share added from a public link had no history; converting it is an ordinary grant.
        HistoryAccess kept = share.getPublicLinkId() != null ? HistoryAccess.NONE : share.getHistoryAccess();
        share.setHistoryAccess((history == null ? kept : history).within(permission));
        recordHistoryChange(share, kept);
        share.setPermission(permission);
        // A grant over a scope the recipient had added from a public link makes it the owner's own
        // grant: it no longer ends with the link, and like any grant it waits on the invitation.
        share.setPublicLinkId(null);
        share.setExpiresAt(null);
        return new GrantedShare(connectionShareRepository.save(share), recipientRow, invitationMail, acceptedAt);
    }

    /**
     * A grant mails the invitation only while it is pending, and only when it is news to the
     * recipient. Only the grant that creates the invitation has no daily limit. Sharing again after
     * removing everything, or a grant retrying an invitation whose email never got through, is a
     * repeat, counted against the daily resends, so a failing address cannot be retried without
     * bound. A second scope on an invitation already emailed sends nothing.
     *
     * A declined invitation this grant re-offered is decided on exactly these terms, never because
     * of the re-offer, so a grant reads the same for a declined pair as an ignored one.
     */
    private static InvitationMail invitationMail(
            Optional<ShareInvitationEntity> invitation,
            boolean invitationInserted,
            boolean heldNothing,
            ShareRecipientEntity recipientRow) {
        boolean pending = invitation
                .map(row -> row.getStatus() == InvitationStatus.PENDING)
                .orElse(false);
        if (!pending) {
            return InvitationMail.NOT_DUE;
        }
        if (invitationInserted) {
            return InvitationMail.FIRST_INVITATION;
        }
        return heldNothing || recipientRow.getNotifiedAt() == null
                ? InvitationMail.REPEAT_INVITATION
                : InvitationMail.NOT_DUE;
    }

    private Optional<ConnectionShareEntity> findScope(
            UUID connectionId, String recipient, String bucket, String keyPrefix) {
        return connectionShareRepository.findByConnectionIdAndRecipientEmailAndBucketAndKeyPrefix(
                connectionId, recipient, bucket, keyPrefix);
    }

    /**
     * Reports the level the share held before, alongside the usual grant, so the caller can tell a
     * downgrade from an upgrade without a second read. Also carries the recipient's effective
     * access to the connection immediately before this change — captured here, before {@code
     * share}'s permission is overwritten, because a moment later the same query would only see the
     * new value.
     */
    @Transactional
    public PermissionChange updatePermission(User owner, UUID shareId, SharePermission permission) {
        return updatePermission(owner, shareId, permission, null);
    }

    /**
     * As above, and sets the share's history when {@code history} is given. Left out, the history
     * stays as it was, clamped to the new level: lowering Full turns purge into see.
     */
    @Transactional
    public PermissionChange updatePermission(
            User owner, UUID shareId, SharePermission permission, HistoryAccess history) {
        requireHistoryFits(history, permission);
        ConnectionShareEntity share = connectionShareRepository
                .findByIdAndOwnerUserId(shareId, owner.getId())
                .orElseThrow(ConnectionShareService::shareNotFound);
        if (history != null && history != HistoryAccess.NONE && share.getPublicLinkId() != null) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST, "A share added from a public link cannot be given history");
        }
        requireKeepsHistory(share.getConnectionId(), history);
        SharePermission previous = share.getPermission();
        // An upgrade or a no-op on this row cannot lower the effective permission at its own path,
        // so there is nothing a downgrade mail would need this read for.
        Grant before = permission.covers(previous) ? Grant.NONE : beforeGrant(share);
        forgetUploadsLeavingUploadOnly(share, permission);
        HistoryAccess historyBefore = share.getHistoryAccess();
        share.setHistoryAccess((history == null ? historyBefore : history).within(permission));
        recordHistoryChange(share, historyBefore);
        share.setPermission(permission);
        GrantedShare granted = new GrantedShare(
                connectionShareRepository.save(share), recipientOf(share), InvitationMail.NOT_DUE, acceptedAtOf(share));
        return new PermissionChange(granted, previous, before);
    }

    /** What an Upload only person sent is kept only while the share is Upload only. */
    private void forgetUploadsLeavingUploadOnly(ConnectionShareEntity share, SharePermission permission) {
        if (share.getPermission() == SharePermission.WRITE_ONLY && permission != SharePermission.WRITE_ONLY) {
            shareUploadRepository.deleteAllByShareId(share.getId());
        }
    }

    private Instant acceptedAtOf(ConnectionShareEntity share) {
        return shareInvitationService.acceptedAtOf(
                share.getConnectionId(), Emails.normalize(share.getRecipientEmail()));
    }

    /**
     * Captures the mail's contents on the request thread, while the entities are still managed.
     * Plain values cross the async boundary, never entities: open-in-view is off, so anything
     * handed over would be detached — and capturing settles what the mail says if the connection
     * is deleted mid-flight.
     */
    @Transactional(readOnly = true)
    public ShareNotification describeNotification(User owner, GrantedShare granted) {
        ConnectionShareEntity share = granted.share();
        if (granted.recipient() == null) {
            // Unreachable while record() precedes every grant and V009 backfills the rest, but a
            // missing ledger row must not become a 500 on the resend verb.
            throw shareNotFound();
        }
        S3ConnectionEntity connection = s3ConnectionRepository
                .findById(share.getConnectionId())
                .orElseThrow(ConnectionShareService::connectionNotFound);
        return new ShareNotification(
                granted.recipient().getId(),
                granted.recipient().getNotifyCount(),
                granted.invitationMail(),
                share.getRecipientEmail(),
                owner.getEmail(),
                connection.getConnectionName(),
                scopeOf(connection, share),
                share.getPermission());
    }

    /**
     * Captures an access-changed mail's contents the same way {@link #describeNotification} does:
     * on the request thread, while the entities are still managed, so a plain value crosses the
     * async boundary rather than a detached entity.
     *
     * <p>Decides at the touched share's own path — {@link Grant#effectivePermission}, the per-path
     * lookup {@code ScopedStorageGateway} itself is built on — rather than {@link
     * Grant#highestPermission}, the connection-wide maximum: two scopes can be disjoint, so a
     * revoke can leave the connection-wide maximum untouched while the recipient loses an entire
     * folder no other scope reaches. Compares that per-path level immediately before the change
     * against a fresh read of it now:
     *
     * <ul>
     *   <li>unchanged at that path — a wider surviving scope already covered it — mails nothing;
     *   <li>dropped, and the pair now holds nothing anywhere on the connection — "removed", naming
     *       the connection;
     *   <li>dropped otherwise — "changed", naming the touched scope and what the pair can do there
     *       now, which may itself be nothing while other scopes survive. A point comparison at the
     *       touched path only ever sees an ancestor scope, never a descendant one, so it cannot by
     *       itself tell "nothing survives under here" from "a narrower folder inside it is still
     *       separately shared" — {@link #narrowerScopeSurvives} answers that and the mail is worded
     *       accordingly, or revoking {@code projects/} while {@code projects/alpha/} survives would
     *       read as a total loss of everything under {@code projects/}.
     * </ul>
     *
     * @param before the recipient's effective grant on this connection immediately before the
     *               change, captured by the caller in {@link #revoke} or {@link #updatePermission}
     */
    @Transactional(readOnly = true)
    public Optional<ShareChangeNotification> describeChangeNotification(
            User owner, GrantedShare granted, Grant before) {
        ConnectionShareEntity share = granted.share();
        if (granted.recipient() == null) {
            // Unreachable while record() precedes every grant, but a missing ledger row must not
            // become a 500 here either.
            throw shareNotFound();
        }
        S3ConnectionEntity connection = s3ConnectionRepository
                .findById(share.getConnectionId())
                .orElseThrow(ConnectionShareService::connectionNotFound);
        Grant after = effectiveAccess(connection, share.getRecipientEmail());
        ShareScope touched = touchedScope(share, connection);
        SharePermission beforeAtScope = before.effectivePermission(touched.bucket(), touched.keyPrefix());
        SharePermission afterAtScope = after.effectivePermission(touched.bucket(), touched.keyPrefix());
        if (SharePermission.holds(afterAtScope, beforeAtScope)) {
            return Optional.empty();
        }
        if (after.isEmpty()) {
            return Optional.of(new ShareChangeNotification(
                    granted.recipient().getId(),
                    share.getRecipientEmail(),
                    owner.getEmail(),
                    connection.getConnectionName(),
                    null,
                    null,
                    false));
        }
        return Optional.of(new ShareChangeNotification(
                granted.recipient().getId(),
                share.getRecipientEmail(),
                owner.getEmail(),
                connection.getConnectionName(),
                scopeOf(connection, share),
                afterAtScope,
                narrowerScopeSurvives(after, touched, afterAtScope)));
    }

    /**
     * Whether some scope the pair still holds sits strictly inside {@code touched} and grants more
     * there than {@code afterAtScope}, the level the pair now holds at {@code touched}'s own path —
     * the nested survivor a point comparison at that path cannot see. A survivor
     * at or below {@code afterAtScope} gives the recipient nothing beyond what {@code touched}
     * already leaves them, so it must not read as a partial survival. {@code touched.coversBucket}
     * is asked of {@code touched}, not the candidate: an unnamed ("whole connection") touched scope
     * has bucket {@code ""} and must be read as "covers every bucket", the same wildcard sense
     * {@link ShareScope#coversBucket} already gives an unnamed scope elsewhere in this class.
     */
    private static boolean narrowerScopeSurvives(Grant after, ShareScope touched, SharePermission afterAtScope) {
        return after.scopes().stream()
                .anyMatch(s -> touched.coversBucket(s.bucket())
                        && strictlyInside(touched, s)
                        && !SharePermission.holds(afterAtScope, s.permission()));
    }

    /**
     * Whether {@code candidate} sits strictly inside {@code touched}, narrowed in either dimension:
     * a named bucket inside an unnamed (whole-connection) scope, or a deeper key prefix.
     * {@link ShareScope#isBelow} answers only the second — it rejects an empty prefix, so a whole
     * bucket surviving a whole-connection change reads as no survivor at all.
     */
    private static boolean strictlyInside(ShareScope touched, ShareScope candidate) {
        return (touched.bucket().isEmpty() && !candidate.bucket().isEmpty()) || candidate.isBelow(touched.keyPrefix());
    }

    /**
     * The touched share's own scope as it is actually exercised on the connection right now — the
     * same narrowing a {@link Grant} applies wherever it is built. An unnamed ("whole connection")
     * share stores {@code bucket=""}/{@code keyPrefix=""} on its row regardless of whether the
     * connection itself is scoped, so comparing against those raw, wildcard values would never
     * match anything in a {@code Grant} built from a scoped connection, whose scopes are always
     * narrowed to a concrete bucket and prefix. Falls back to the row's raw scope when the
     * intersection is empty, which only happens for a share the connection's own scope has already
     * made inert.
     */
    private static ShareScope touchedScope(ConnectionShareEntity share, S3ConnectionEntity connection) {
        ShareScope raw = toScope(share);
        return raw.within(BucketPath.parse(connection.getBucketPath())).orElse(raw);
    }

    /** The recipient's effective access to {@code connection} right now, across every scope they
     *  hold — the same most-permissive-wins grant {@link #resolveAccess} builds, not a second
     *  rule. */
    private Grant effectiveAccess(S3ConnectionEntity connection, String recipientEmail) {
        return toGrant(
                connection,
                connectionShareRepository.findAllByConnectionIdAndRecipientEmail(connection.getId(), recipientEmail));
    }

    /**
     * The recipient's effective access immediately before {@code share}'s row changes — read here,
     * by the caller, because it is the only place it still can be: a revoke deletes the row, and a
     * downgrade overwrites the value this same query would otherwise see. Falls back to
     * {@link Grant#NONE} if the connection itself is already gone, which leaves the decision to
     * {@link #describeChangeNotification}'s own (caught) 404 rather than failing the write.
     */
    private Grant beforeGrant(ConnectionShareEntity share) {
        return s3ConnectionRepository
                .findById(share.getConnectionId())
                .map(connection -> effectiveAccess(connection, share.getRecipientEmail()))
                .orElse(Grant.NONE);
    }

    /** As the UI writes it: {@code s3://bucket/prefix/}, or {@code container/prefix/} on Azure. */
    private static String scopeOf(S3ConnectionEntity connection, ConnectionShareEntity share) {
        if (share.getBucket().isEmpty()) {
            return "the whole connection";
        }
        return (ConnectorGuard.isS3(connection) ? "s3://" : "") + share.getBucket() + "/" + share.getKeyPrefix();
    }

    /**
     * The share whose invitation the owner wants sent again. A declined invitation is re-offered
     * first, so the resend reaches someone who declined by mistake. Owner-scoped, so a foreign
     * shareId 404s rather than confirming the row exists. The re-offer commits in its own
     * transaction.
     *
     * @throws InvitationEmailLimitException when the pair's resends today are used up; nothing is
     *     re-offered then, so a refused resend spends none of the pair's re-offers. Checked on the
     *     count alone, accepted or not: only the owner's presses move it, so it tells them nothing
     *     about the recipient
     */
    public GrantedShare prepareResend(User owner, UUID shareId) {
        GrantedShare granted = getGranted(owner, shareId);
        shareRecipientService.resendLimitReached(granted.recipient()).ifPresent(availableAt -> {
            throw new InvitationEmailLimitException(availableAt);
        });
        ConnectionShareEntity share = granted.share();
        if (granted.recipient() != null) {
            shareInvitationService.reofferIfDeclined(
                    share.getConnectionId(), Emails.normalize(share.getRecipientEmail()));
        }
        return granted;
    }

    /**
     * When the invitation email to this share's recipient may go again, if today's resends are used
     * up, for the owner to see. None once the invitation is accepted: there is nothing left to send.
     */
    public Optional<Instant> invitationResendAvailableAt(GrantedShare granted) {
        if (granted.acceptedAt() != null) {
            return Optional.empty();
        }
        return shareRecipientService.resendLimitReached(granted.recipient());
    }

    /** True when this grant was due the invitation email and today's resend limit holds it back. */
    public boolean invitationEmailWithheld(GrantedShare granted) {
        return granted.invitationMail() == InvitationMail.REPEAT_INVITATION
                && shareRecipientService.resendLimitReached(granted.recipient()).isPresent();
    }

    private GrantedShare getGranted(User owner, UUID shareId) {
        ConnectionShareEntity share = connectionShareRepository
                .findByIdAndOwnerUserId(shareId, owner.getId())
                .orElseThrow(ConnectionShareService::shareNotFound);
        return new GrantedShare(share, recipientOf(share), InvitationMail.NOT_DUE, acceptedAtOf(share));
    }

    private ShareRecipientEntity recipientOf(ConnectionShareEntity share) {
        return shareRecipientService.find(share.getConnectionId(), Emails.normalize(share.getRecipientEmail()));
    }

    /**
     * Returns what was just deleted, so the caller can describe an access-changed mail from it —
     * the row itself is gone from the database by the time that description runs. The recipient's
     * effective access to the connection immediately before the delete travels alongside it, for
     * the same reason: read here, before the row is gone, because {@link #describeChangeNotification}
     * can then only see what remains.
     */
    @Transactional
    public Revocation revoke(User owner, UUID shareId) {
        GrantedShare granted = getGranted(owner, shareId);
        ConnectionShareEntity share = granted.share();
        Grant before = beforeGrant(share);
        shareUploadRepository.deleteAllByShareId(share.getId());
        connectionShareRepository.delete(share);
        return new Revocation(granted, before);
    }

    private Map<UUID, S3ConnectionEntity> byId(List<UUID> connectionIds) {
        return s3ConnectionRepository.findAllById(connectionIds).stream()
                .collect(Collectors.toMap(S3ConnectionEntity::getId, Function.identity()));
    }

    private Map<Long, String> ownerEmails(Collection<S3ConnectionEntity> connections) {
        List<Long> ownerIds = connections.stream()
                .map(S3ConnectionEntity::getUserId)
                .distinct()
                .toList();
        // Not Collectors.toMap, which fails on null: an owner may have no email.
        Map<Long, String> emails = new HashMap<>();
        userRepository.findAllById(ownerIds).forEach(owner -> emails.put(owner.getId(), owner.getEmail()));
        return emails;
    }

    private static ConnectionShareEntity newShare(
            UUID connectionId, Long ownerUserId, String recipient, String bucket, String keyPrefix) {
        ConnectionShareEntity share = new ConnectionShareEntity();
        share.setConnectionId(connectionId);
        share.setOwnerUserId(ownerUserId);
        share.setRecipientEmail(recipient);
        share.setBucket(bucket);
        share.setKeyPrefix(keyPrefix);
        share.setCreatedAt(LocalDateTime.now());
        return share;
    }

    private S3ConnectionEntity requireOwnedConnection(User owner, UUID connectionId) {
        return s3ConnectionRepository
                .findByIdAndUserId(connectionId, owner.getId())
                .orElseThrow(ConnectionShareService::connectionNotFound);
    }

    /**
     * A share that names a bucket or prefix must name one the connection can actually reach. The
     * unnamed scope is exempt: "the whole connection" stays true however the connection is scoped.
     */
    private static void requireScopeWithinConnection(S3ConnectionEntity connection, String bucket, String keyPrefix) {
        BucketPath scope = BucketPath.parse(connection.getBucketPath());
        if (!scope.isScoped() || bucket.isEmpty()) {
            return;
        }
        // Acceptable exactly when narrowing would leave it alone — the same containment rule the
        // recipient's grant is built with, rather than a second spelling of it.
        ShareScope named = new ShareScope(bucket, keyPrefix, SharePermission.FULL);
        if (named.within(scope).filter(named::equals).isEmpty()) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "This connection only reaches " + scope.normalized() + "; a share cannot name anything outside it");
        }
    }

    /**
     * Refuses history a level cannot hold: an Upload only share sees nothing to have a history of,
     * and deleting versions for good needs Full.
     */
    private static void requireHistoryFits(HistoryAccess history, SharePermission permission) {
        if (history == null || permission == null || history.within(permission) == history) {
            return;
        }
        throw new ResponseStatusException(
                HttpStatus.BAD_REQUEST,
                history == HistoryAccess.PURGE && HistoryAccess.most(permission) == HistoryAccess.SEE
                        ? "Only a Full share can delete versions for good"
                        : "This level cannot be given history: Upload only shows no files");
    }

    /** Only S3 connections keep old versions here. */
    private void requireKeepsHistory(UUID connectionId, HistoryAccess history) {
        if (history != null && history != HistoryAccess.NONE) {
            s3ConnectionRepository.findById(connectionId).ifPresent(ConnectorGuard::requireS3);
        }
    }

    /** Records a change to a share's History in the connection's activity, once it commits. */
    private void recordHistoryChange(ConnectionShareEntity share, HistoryAccess before) {
        if (share.getHistoryAccess() == before) {
            return;
        }
        activity.recordShareHistoryChanged(
                ConnectionActor.owner(share.getConnectionId(), share.getOwnerUserId()),
                share.getRecipientEmail(),
                share.getBucket(),
                share.getKeyPrefix(),
                share.getHistoryAccess());
    }

    private static Grant toGrant(S3ConnectionEntity connection, List<ConnectionShareEntity> shares) {
        return new Grant(shares.stream().map(ConnectionShareService::toScope).toList())
                .within(BucketPath.parse(connection.getBucketPath()));
    }

    private static ShareScope toScope(ConnectionShareEntity share) {
        return new ShareScope(share.getBucket(), share.getKeyPrefix(), share.getPermission(), share.heldHistory());
    }

    private static ResponseStatusException shareNotFound() {
        return new ResponseStatusException(HttpStatus.NOT_FOUND, "Share not found");
    }

    /** Public so a caller that refuses <em>before</em> resolving — a token not scoped to the
     *  connection — refuses with the identical 404 rather than a lookalike. */
    public static ResponseStatusException connectionNotFound() {
        return new ResponseStatusException(HttpStatus.NOT_FOUND, "S3 connection not found");
    }
}
