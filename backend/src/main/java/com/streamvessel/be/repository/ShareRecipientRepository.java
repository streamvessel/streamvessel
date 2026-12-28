package com.streamvessel.be.repository;

import com.streamvessel.be.repository.entity.NotifyStatus;
import com.streamvessel.be.repository.entity.ShareRecipientEntity;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

public interface ShareRecipientRepository extends JpaRepository<ShareRecipientEntity, UUID> {

    /**
     * The ledger insert, in a transaction of its own: a {@code uq_share_recipients} violation
     * aborts the transaction it runs in, so were this to share the caller's, the recovering
     * re-read would die on "current transaction is aborted". Mirrors ConnectionShareRepository.
     */
    @Override
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    <S extends ShareRecipientEntity> S saveAndFlush(S entity);

    Optional<ShareRecipientEntity> findByConnectionIdAndRecipientEmail(UUID connectionId, String recipientEmail);

    List<ShareRecipientEntity> findAllByOwnerUserId(Long ownerUserId);

    List<ShareRecipientEntity> findAllByConnectionId(UUID connectionId);

    long countByOwnerUserIdAndCreatedAtAfter(Long ownerUserId, Instant since);

    long countByCreatedAtAfter(Instant since);

    /**
     * The resend's claim. An atomic guard, the {@code spendAttempt} / {@code reissue} shape: 0 rows
     * means another dispatch already claimed this row, the recipient declined, or the pair's resends
     * for this 24-hour window are spent. A read-then-send would let two dispatches both read
     * PENDING while the first send is still mid-HTTPS, and both would mail.
     *
     * The {@code NOT EXISTS} against a DECLINED invitation means a declined pair is never claimed:
     * it is mailed only once re-offered, which makes it PENDING like an ignored one. It lives inside
     * this UPDATE, not a check before it, or a decline landing in the gap would both mail the
     * recipient and move {@code notifyStatus}. It is {@code NOT EXISTS(DECLINED)}, not {@code
     * EXISTS(not DECLINED)}: a pair with no invitation was never invited, and a resend to it must
     * still work.
     *
     * At most {@code maxResends} in a 24-hour window per pair, whatever the pair's state, so a
     * resend reads the same for a declined pair as an ignored one. The window starts at the first
     * resend after the last one ended. Counted in the same statement, so presses at once cannot pass
     * the limit together. Only a dispatch the global budget held back gives its count back ({@link
     * #releaseResend}).
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query("""
            UPDATE ShareRecipientEntity r
            SET r.notifyStatus = com.streamvessel.be.repository.entity.NotifyStatus.SENDING,
                r.invitationResendWindowStart = CASE
                    WHEN r.invitationResendWindowStart IS NULL OR r.invitationResendWindowStart <= :windowSince
                    THEN :now ELSE r.invitationResendWindowStart END,
                r.invitationResendCount = CASE
                    WHEN r.invitationResendWindowStart IS NULL OR r.invitationResendWindowStart <= :windowSince
                    THEN 1 ELSE r.invitationResendCount + 1 END
            WHERE r.id = :id AND r.notifyStatus IN :claimable
              AND (r.invitationResendWindowStart IS NULL OR r.invitationResendWindowStart <= :windowSince
                   OR r.invitationResendCount < :maxResends)
              AND NOT EXISTS (SELECT 1 FROM ShareInvitationEntity i
                              WHERE i.connectionId = r.connectionId
                                AND i.recipientEmail = r.recipientEmail
                                AND i.status = com.streamvessel.be.repository.entity.InvitationStatus.DECLINED)""")
    int claimForResend(
            @Param("id") UUID id,
            @Param("claimable") Collection<NotifyStatus> claimable,
            @Param("now") Instant now,
            @Param("windowSince") Instant windowSince,
            @Param("maxResends") short maxResends);

    /**
     * The grant's claim for a first invitation: as {@link #claimForResend} without the daily
     * limit, and only while {@code notifyCount} is still what the grant saw. A mail that reached
     * the recipient after the grant read the row means this invitation is no longer news, so a
     * second scope granted while the first mail was in flight does not mail twice.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query("""
            UPDATE ShareRecipientEntity r
            SET r.notifyStatus = com.streamvessel.be.repository.entity.NotifyStatus.SENDING
            WHERE r.id = :id AND r.notifyStatus IN :claimable AND r.notifyCount = :seenNotifyCount
              AND NOT EXISTS (SELECT 1 FROM ShareInvitationEntity i
                              WHERE i.connectionId = r.connectionId
                                AND i.recipientEmail = r.recipientEmail
                                AND i.status = com.streamvessel.be.repository.entity.InvitationStatus.DECLINED)""")
    int claimIfNotMailedSince(
            @Param("id") UUID id,
            @Param("claimable") Collection<NotifyStatus> claimable,
            @Param("seenNotifyCount") short seenNotifyCount);

    /**
     * The grant's claim for a repeat invitation (shared again after everything was removed): {@link
     * #claimIfNotMailedSince} under the same resend count as {@link #claimForResend}, so removing
     * and sharing again cannot mail more often than Resend.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query("""
            UPDATE ShareRecipientEntity r
            SET r.notifyStatus = com.streamvessel.be.repository.entity.NotifyStatus.SENDING,
                r.invitationResendWindowStart = CASE
                    WHEN r.invitationResendWindowStart IS NULL OR r.invitationResendWindowStart <= :windowSince
                    THEN :now ELSE r.invitationResendWindowStart END,
                r.invitationResendCount = CASE
                    WHEN r.invitationResendWindowStart IS NULL OR r.invitationResendWindowStart <= :windowSince
                    THEN 1 ELSE r.invitationResendCount + 1 END
            WHERE r.id = :id AND r.notifyStatus IN :claimable AND r.notifyCount = :seenNotifyCount
              AND (r.invitationResendWindowStart IS NULL OR r.invitationResendWindowStart <= :windowSince
                   OR r.invitationResendCount < :maxResends)
              AND NOT EXISTS (SELECT 1 FROM ShareInvitationEntity i
                              WHERE i.connectionId = r.connectionId
                                AND i.recipientEmail = r.recipientEmail
                                AND i.status = com.streamvessel.be.repository.entity.InvitationStatus.DECLINED)""")
    int claimRepeatIfNotMailedSince(
            @Param("id") UUID id,
            @Param("claimable") Collection<NotifyStatus> claimable,
            @Param("seenNotifyCount") short seenNotifyCount,
            @Param("now") Instant now,
            @Param("windowSince") Instant windowSince,
            @Param("maxResends") short maxResends);

    /**
     * Gives back the resend a claim at {@code claimedAt} counted, when the global budget held its
     * dispatch back. Only while the window it was counted in is still current: a window that rolled
     * over and restarted since is not this claim's to change.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query("""
            UPDATE ShareRecipientEntity r
            SET r.invitationResendCount = r.invitationResendCount - 1
            WHERE r.id = :id AND r.invitationResendCount > 0
              AND r.invitationResendWindowStart <= :claimedAt AND r.invitationResendWindowStart > :windowSince""")
    void releaseResend(
            @Param("id") UUID id, @Param("claimedAt") Instant claimedAt, @Param("windowSince") Instant windowSince);

    /**
     * The access-changed mail's gate (a downgrade or a revoke): counts an attempt only while the
     * pair's invitation is ACCEPTED, in the same statement, so a withdrawal landing just before the
     * send still stops it. Not built on {@code notifyStatus}: that column and {@code notifiedAt}
     * describe the invitation's own delivery, and an access-changed mail must not alter either.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query("""
            UPDATE ShareRecipientEntity r
            SET r.notifyAttempts = r.notifyAttempts + 1
            WHERE r.id = :id
              AND EXISTS (SELECT 1 FROM ShareInvitationEntity i
                          WHERE i.connectionId = r.connectionId
                            AND i.recipientEmail = r.recipientEmail
                            AND i.status = com.streamvessel.be.repository.entity.InvitationStatus.ACCEPTED)""")
    int recordChangeAttemptIfAccepted(@Param("id") UUID id);

    /**
     * Records a successful access-changed send: {@code notifyCount} only, never {@code
     * notifyStatus}/{@code notifiedAt} — those belong to the invitation's own delivery and are what
     * the owner reads via {@code ConnectionShareDto}. {@link #recordChangeAttemptIfAccepted} counted
     * the attempt; this counts the success once the mail is actually away.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query("""
            UPDATE ShareRecipientEntity r
            SET r.notifyCount = r.notifyCount + 1
            WHERE r.id = :id""")
    void recordChangeSent(@Param("id") UUID id);

    /** Status, counters and notifiedAt in one statement: a save() of an entity loaded at grant
     *  time would write back a stale notifyCount and revert the increments. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query("""
            UPDATE ShareRecipientEntity r
            SET r.notifyStatus = com.streamvessel.be.repository.entity.NotifyStatus.SENT,
                r.notifyCount = r.notifyCount + 1,
                r.notifyAttempts = r.notifyAttempts + 1,
                r.notifiedAt = COALESCE(r.notifiedAt, :now)
            WHERE r.id = :id""")
    void recordSent(@Param("id") UUID id, @Param("now") Instant now);

    /** notifyCount counts delivered mails, so a failure counts only the attempt. */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query("""
            UPDATE ShareRecipientEntity r
            SET r.notifyStatus = com.streamvessel.be.repository.entity.NotifyStatus.FAILED,
                r.notifyAttempts = r.notifyAttempts + 1
            WHERE r.id = :id""")
    void recordFailed(@Param("id") UUID id);

    /**
     * Suppression spends neither counter — a ceiling stopped the mail, and burning a retry on a
     * global-budget outage would leave a legitimate grant permanently unnotifiable.
     *
     * A row already notified goes back to SENT, not PENDING, so a held-back resend leaves the
     * status where it was. A row still PENDING because its first mail was held back moves to SENT
     * on a successful resend.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    @Modifying
    @Query("""
            UPDATE ShareRecipientEntity r
            SET r.notifyStatus = CASE WHEN r.notifiedAt IS NULL
                    THEN com.streamvessel.be.repository.entity.NotifyStatus.PENDING
                    ELSE com.streamvessel.be.repository.entity.NotifyStatus.SENT END
            WHERE r.id = :id""")
    void releaseClaim(@Param("id") UUID id);
}
