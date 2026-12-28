package com.streamvessel.be.assistant.versioning;

import com.streamvessel.be.assistant.versioning.dto.OpenVersioningRequest;
import com.streamvessel.be.assistant.versioning.dto.VersioningRequestBody;
import com.streamvessel.be.assistant.versioning.dto.VersioningRequestSent;
import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.storage.BucketVersioning;
import com.streamvessel.be.service.versioning.BucketVersioningService;
import com.streamvessel.be.service.versioning.BucketVersioningTurnedOn;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.event.EventListener;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionOperations;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;

/**
 * A share recipient asking the owner to turn on versioning. Offered only for a share that came from
 * an invitation, allows writing there, and whose owner has an email. One request per recipient,
 * connection and bucket every 7 days, and 20 per owner a day.
 */
@Slf4j
@Service
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
public class VersioningRequestService {

    static final Duration REPEAT_WINDOW = Duration.ofDays(7);
    static final Duration OWNER_WINDOW = Duration.ofDays(1);
    static final int PER_OWNER_A_DAY = 20;
    /** Per recipient and connection, whatever the bucket, so made-up names cannot flood the owner. */
    static final int PER_RECIPIENT_A_DAY = 5;
    /** Requests to one owner check their limits and save one at a time, so two at once cannot both pass. */
    private static final int OWNER_LOCKS = 64;

    private final VersioningRequestRepository repository;
    private final ConnectionShareService connectionShareService;
    private final UserRepository users;
    private final VersioningRequestMailer mailer;
    private final BucketVersioningService bucketVersioningService;
    private final TransactionOperations transactions;
    private final Clock clock;
    private final Object[] ownerLocks = new Object[OWNER_LOCKS];

    @Autowired
    public VersioningRequestService(
            VersioningRequestRepository repository,
            ConnectionShareService connectionShareService,
            UserRepository users,
            VersioningRequestMailer mailer,
            BucketVersioningService bucketVersioningService,
            PlatformTransactionManager transactionManager) {
        this(
                repository,
                connectionShareService,
                users,
                mailer,
                bucketVersioningService,
                new TransactionTemplate(transactionManager),
                Clock.systemUTC());
    }

    VersioningRequestService(
            VersioningRequestRepository repository,
            ConnectionShareService connectionShareService,
            UserRepository users,
            VersioningRequestMailer mailer,
            BucketVersioningService bucketVersioningService,
            TransactionOperations transactions,
            Clock clock) {
        this.repository = repository;
        this.connectionShareService = connectionShareService;
        this.users = users;
        this.mailer = mailer;
        this.bucketVersioningService = bucketVersioningService;
        this.transactions = transactions;
        this.clock = clock;
        for (int i = 0; i < OWNER_LOCKS; i++) {
            ownerLocks[i] = new Object();
        }
    }

    /**
     * Whether this recipient may ask the owner about {@code bucket}: an invitation, not a public
     * link; a level that allows writing there; and an owner with an email to mail.
     */
    public boolean offered(ConnectionAccess access, String bucket) {
        if (access.owner()) {
            return false;
        }
        boolean invitedToWrite = access.shares().stream()
                .anyMatch(share -> share.getPublicLinkId() == null
                        && (share.getBucket() == null
                                || share.getBucket().isEmpty()
                                || share.getBucket().equals(bucket))
                        && share.getPermission().covers(SharePermission.WRITE));
        return invitedToWrite && ownerEmail(access).isPresent();
    }

    /** The owner as the card names them: their name, else their email. */
    public String ownerName(ConnectionAccess access) {
        return users.findById(access.connection().getUserId())
                .map(owner -> {
                    String name = ((owner.getFirstName() == null ? "" : owner.getFirstName()) + " "
                                    + (owner.getLastName() == null ? "" : owner.getLastName()))
                            .strip();
                    return name.isEmpty() ? owner.getEmail() : name;
                })
                .orElse(null);
    }

    /**
     * Checks access and reads the bucket's versioning outside any transaction, since that is a
     * storage call; then checks the limits and saves in one short transaction, holding the owner's
     * lock; then mails, once the request is committed.
     */
    public VersioningRequestSent request(User recipient, VersioningRequestBody body) {
        ConnectionAccess access = connectionShareService.resolveAccess(recipient, body.connectionId());
        if (!offered(access, body.bucket()) || !worthAsking(access, body.bucket())) {
            throw new VersioningRequestNotOfferedException();
        }
        Long ownerId = access.connection().getUserId();
        SavedRequest saved;
        synchronized (ownerLocks[Math.floorMod(ownerId.hashCode(), OWNER_LOCKS)]) {
            saved = transactions.execute(status -> save(recipient, ownerId, body));
        }
        if (saved.sentEarlier()) {
            return new VersioningRequestSent(saved.sentAt());
        }
        try {
            mailer.send(
                    ownerEmail(access).orElseThrow(),
                    recipient.getEmail(),
                    access.connection().getConnectionName(),
                    body.bucket());
        } catch (RuntimeException e) {
            // The request stands: the owner still sees it beside the connection's versioning setting.
            log.warn("Versioning request mail failed (connectionId={}, ownerId={})", body.connectionId(), ownerId, e);
        }
        return new VersioningRequestSent(saved.sentAt());
    }

    private record SavedRequest(Instant sentAt, boolean sentEarlier) {}

    /** Saves the request, unless one was sent within the repeat window: that one stands. */
    private SavedRequest save(User recipient, Long ownerId, VersioningRequestBody body) {
        Instant now = clock.instant();
        Optional<VersioningRequest> earlier =
                repository.findFirstByRequesterUserIdAndConnectionIdAndBucketAndSentAtAfterOrderBySentAtDesc(
                        recipient.getId(), body.connectionId(), body.bucket(), now.minus(REPEAT_WINDOW));
        if (earlier.isPresent()) {
            return new SavedRequest(earlier.get().getSentAt(), true);
        }
        if (repository.countByRequesterUserIdAndConnectionIdAndSentAtAfter(
                                recipient.getId(), body.connectionId(), now.minus(OWNER_WINDOW))
                        >= PER_RECIPIENT_A_DAY
                || repository.countByOwnerUserIdAndSentAtAfter(ownerId, now.minus(OWNER_WINDOW)) >= PER_OWNER_A_DAY) {
            throw new TooManyVersioningRequestsException();
        }
        VersioningRequest request = new VersioningRequest();
        request.setRequesterUserId(recipient.getId());
        request.setOwnerUserId(ownerId);
        request.setConnectionId(body.connectionId());
        request.setBucket(body.bucket());
        request.setSentAt(now);
        repository.save(request);
        return new SavedRequest(now, false);
    }

    /** The owner's open requests, newest first. */
    @Transactional(readOnly = true)
    public List<OpenVersioningRequest> open(Long ownerId) {
        return repository.findByOwnerUserIdAndDismissedAtIsNullOrderBySentAtDesc(ownerId).stream()
                .map(request -> new OpenVersioningRequest(
                        request.getId(),
                        request.getConnectionId(),
                        request.getBucket(),
                        users.findById(request.getRequesterUserId())
                                .map(User::getEmail)
                                .orElse(null),
                        request.getSentAt()))
                .toList();
    }

    @Transactional
    public void dismiss(Long ownerId, UUID id) {
        repository
                .findByIdAndOwnerUserId(id, ownerId)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Request not found"))
                .setDismissedAt(clock.instant());
    }

    /** Versioning turned on answers every open request for that bucket. */
    @EventListener
    @Transactional
    public void versioningTurnedOn(BucketVersioningTurnedOn event) {
        repository.findByOwnerUserIdAndDismissedAtIsNullOrderBySentAtDesc(event.ownerUserId()).stream()
                .filter(request -> request.getConnectionId().equals(event.connectionId())
                        && request.getBucket().equals(event.bucket()))
                .forEach(request -> request.setDismissedAt(clock.instant()));
    }

    /**
     * A bucket the recipient's access reaches, that exists, and whose versioning is off: read through
     * the recipient's own gateway, so a bucket outside the share, or a made-up name, is refused.
     */
    private boolean worthAsking(ConnectionAccess access, String bucket) {
        try {
            BucketVersioning state =
                    bucketVersioningService.read(access, bucket).status();
            return state == BucketVersioning.SUSPENDED || state == BucketVersioning.NEVER_ON;
        } catch (RuntimeException unreadable) {
            return false;
        }
    }

    private Optional<String> ownerEmail(ConnectionAccess access) {
        return users.findById(access.connection().getUserId())
                .map(User::getEmail)
                .filter(email -> !email.isBlank());
    }
}
