package com.streamvessel.be.service.share;

import com.streamvessel.be.repository.ConnectionShareRepository;
import com.streamvessel.be.repository.ShareRecipientRepository;
import com.streamvessel.be.repository.entity.NotifyStatus;
import com.streamvessel.be.repository.entity.ShareRecipientEntity;
import com.streamvessel.be.util.LogThrottle;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.EnumSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.slf4j.event.Level;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

/**
 * Every write to a {@code share_recipients} row goes through here, so one place knows how the
 * status and the two counters compose.
 *
 * <p>{@link #record} runs inside {@code share()}, after the ownership check and after argument
 * validation, and its ceilings run <em>before</em> the upsert: the upsert is {@code REQUIRES_NEW},
 * so a 429 thrown after it would not roll it back — the refused request would have consumed that
 * pair's ledger identity and left a PENDING row that mails on some later grant.
 */
@Service
@Slf4j
@RequiredArgsConstructor
public class ShareRecipientService {

    private static final Duration WINDOW = Duration.ofHours(1);
    private static final Duration REFUSAL_LOG_INTERVAL = Duration.ofMinutes(1);

    /** The window a pair's invitation resends are counted in. */
    static final Duration RESEND_WINDOW = Duration.ofDays(1);

    private final ShareRecipientRepository recipientRepository;
    private final ConnectionShareRepository shareRepository;
    private final ShareProperties properties;
    private final Clock clock;

    /**
     * Resend claims every status, but listed rather than {@code allOf}: as a tautology the
     * predicate stops serialising concurrent resends, and a status added later would become
     * resend-claimable silently. SENDING is here because it is the only recovery from the process
     * dying between a claim and its terminal write; the cost is a possible duplicate if an owner
     * resends during a live send, bounded by the daily resend limit.
     */
    private static final Set<NotifyStatus> RESEND_CLAIMABLE = EnumSet.of(
            NotifyStatus.PENDING, NotifyStatus.FAILED, NotifyStatus.SENT, NotifyStatus.SKIPPED, NotifyStatus.SENDING);
    /**
     * Every status but SENDING. SENT is claimable because a grant may mail again: an invitation
     * whose email never arrived, or one shared again after every scope was removed. The grant
     * claims' {@code notifyCount} check is what keeps a second scope from mailing twice. A
     * backfilled SKIPPED row has to be claimable or a pre-existing pair's first real invitation
     * mails nothing.
     *
     * SENDING stays out, unlike in {@link #RESEND_CLAIMABLE}: a send is already under way for this
     * pair, so a grant has nothing to add. Including it would give up the one-claim-wins guarantee.
     */
    private static final Set<NotifyStatus> GRANT_CLAIMABLE =
            EnumSet.of(NotifyStatus.PENDING, NotifyStatus.FAILED, NotifyStatus.SENT, NotifyStatus.SKIPPED);

    private final LogThrottle perOwnerRefusalLog = new LogThrottle(REFUSAL_LOG_INTERVAL);
    private final LogThrottle perRecipientRefusalLog = new LogThrottle(REFUSAL_LOG_INTERVAL);

    /**
     * @param recipientEmail already normalised by the caller — a mixed-case key would break the
     *                       unique constraint's dedupe and every per-recipient ceiling at once
     * @throws ResponseStatusException 429 when a grant-path ceiling is spent
     */
    public ShareRecipientEntity record(Long ownerUserId, UUID connectionId, String recipientEmail) {
        Instant now = clock.instant();
        Optional<ShareRecipientEntity> existing =
                recipientRepository.findByConnectionIdAndRecipientEmail(connectionId, recipientEmail);
        if (existing.isPresent()) {
            // Not a new recipient, so neither ceiling applies: re-granting a scope to someone
            // already shared with is not enumeration and sends no mail.
            //
            // Consequence worth naming: ledger rows survive a revoke, so revoke-then-re-grant on
            // the same connection skips the live-connections ceiling for that pair from then on.
            // Accepted — that ceiling bounds how many connections one owner pushes at an address,
            // and re-reaching one they already reached is not that.
            return existing.get();
        }
        checkCeilings(ownerUserId, recipientEmail, now);
        return insert(ownerUserId, connectionId, recipientEmail, now);
    }

    public ShareRecipientEntity find(UUID connectionId, String recipientEmail) {
        return recipientRepository
                .findByConnectionIdAndRecipientEmail(connectionId, recipientEmail)
                .orElse(null);
    }

    public List<ShareRecipientEntity> findAllForOwner(Long ownerUserId) {
        return recipientRepository.findAllByOwnerUserId(ownerUserId);
    }

    public List<ShareRecipientEntity> findAllForConnection(UUID connectionId) {
        return recipientRepository.findAllByConnectionId(connectionId);
    }

    private void checkCeilings(Long ownerUserId, String recipientEmail, Instant now) {
        if (recipientRepository.countByOwnerUserIdAndCreatedAtAfter(ownerUserId, now.minus(WINDOW))
                >= properties.maxNewRecipientsPerHour()) {
            perOwnerRefusalLog.log(
                    log,
                    now,
                    Level.INFO,
                    "Share refused by the per-owner new-recipient limit (ownerUserId={})",
                    ownerUserId);
            throw tooManyRequests("Too many new share recipients in the last hour");
        }
        if (shareRepository.countDistinctConnectionsSharedWith(ownerUserId, recipientEmail)
                >= properties.maxConnectionsPerOwnerPerRecipient()) {
            perRecipientRefusalLog.log(
                    log,
                    now,
                    Level.INFO,
                    "Share refused by the per-recipient connection limit (ownerUserId={})",
                    ownerUserId);
            throw tooManyRequests("Too many connections already shared with this recipient");
        }
        // The global new-recipient rate is deliberately not checked here. It never refuses
        // anything and it sends mail, which must not happen on the request thread or inside
        // share()'s transaction — ShareNotificationService owns it.
    }

    private ShareRecipientEntity insert(Long ownerUserId, UUID connectionId, String recipientEmail, Instant now) {
        ShareRecipientEntity row = new ShareRecipientEntity();
        row.setConnectionId(connectionId);
        row.setOwnerUserId(ownerUserId);
        row.setRecipientEmail(recipientEmail);
        row.setCreatedAt(now);
        try {
            return recipientRepository.saveAndFlush(row);
        } catch (DataIntegrityViolationException e) {
            // An identical first grant won the unique race. Narrow on purpose, mirroring
            // ConnectionShareService: a violation the re-read cannot explain is not a lost race.
            return recipientRepository
                    .findByConnectionIdAndRecipientEmail(connectionId, recipientEmail)
                    .orElseThrow(() -> e);
        }
    }

    /**
     * @param seenNotifyCount the row's {@code notifyCount} when the grant decided to mail; a send
     *     completed since then makes this claim fail
     */
    public boolean claimForSend(UUID rowId, short seenNotifyCount) {
        return recipientRepository.claimIfNotMailedSince(rowId, GRANT_CLAIMABLE, seenNotifyCount) == 1;
    }

    /** At most {@code maxInvitationResendsPerDay} per pair: see {@link ShareRecipientRepository#claimForResend}. */
    public boolean claimForResend(UUID rowId, Instant claimedAt) {
        return recipientRepository.claimForResend(
                        rowId, RESEND_CLAIMABLE, claimedAt, claimedAt.minus(RESEND_WINDOW), maxResends())
                == 1;
    }

    /** A repeat invitation from a grant, under the resend's limit: see {@link
     *  ShareRecipientRepository#claimRepeatIfNotMailedSince}. */
    public boolean claimForRepeat(UUID rowId, short seenNotifyCount, Instant claimedAt) {
        return recipientRepository.claimRepeatIfNotMailedSince(
                        rowId,
                        GRANT_CLAIMABLE,
                        seenNotifyCount,
                        claimedAt,
                        claimedAt.minus(RESEND_WINDOW),
                        maxResends())
                == 1;
    }

    /** Gives back a resend counted at {@code claimedAt}, only while that window is still current. */
    public void releaseResend(UUID rowId, Instant claimedAt) {
        recipientRepository.releaseResend(rowId, claimedAt, claimedAt.minus(RESEND_WINDOW));
    }

    /**
     * When the pair may be resent again, if today's resends are used up. Read before the claim, so
     * it is the owner's answer, not the guard: the claim still decides. Only the owner's own sends
     * count here, never the recipient's cap across owners, which would show what others send them.
     */
    public Optional<Instant> resendLimitReached(ShareRecipientEntity row) {
        if (row == null) {
            return Optional.empty();
        }
        Instant windowStart = row.getInvitationResendWindowStart();
        if (windowStart != null
                && windowStart.isAfter(clock.instant().minus(RESEND_WINDOW))
                && row.getInvitationResendCount() >= properties.maxInvitationResendsPerDay()) {
            return Optional.of(windowStart.plus(RESEND_WINDOW));
        }
        return Optional.empty();
    }

    private short maxResends() {
        return (short) properties.maxInvitationResendsPerDay();
    }

    /**
     * The access-changed mail's gate (a downgrade or a revoke): true, and an attempt counted, only
     * while the pair's invitation is ACCEPTED. See {@link
     * ShareRecipientRepository#recordChangeAttemptIfAccepted}.
     */
    public boolean recordChangeAttemptIfAccepted(UUID rowId) {
        return recipientRepository.recordChangeAttemptIfAccepted(rowId) == 1;
    }

    /** Records a successful access-changed send. Never touches {@code notifyStatus} or {@code
     *  notifiedAt} — those are the invitation's own delivery state, and are owner-visible. */
    public void recordChangeSent(UUID rowId) {
        recipientRepository.recordChangeSent(rowId);
    }

    public void recordSent(UUID rowId) {
        recipientRepository.recordSent(rowId, clock.instant());
    }

    public void recordFailed(UUID rowId) {
        recipientRepository.recordFailed(rowId);
    }

    public void releaseClaim(UUID rowId) {
        recipientRepository.releaseClaim(rowId);
    }

    private static ResponseStatusException tooManyRequests(String reason) {
        return new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, reason);
    }
}
