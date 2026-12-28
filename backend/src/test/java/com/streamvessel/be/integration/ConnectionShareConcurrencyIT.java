package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.repository.ConnectionShareRepository;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.ShareInvitationRepository;
import com.streamvessel.be.repository.ShareNotificationSendRepository;
import com.streamvessel.be.repository.ShareRecipientRepository;
import com.streamvessel.be.repository.entity.ConnectionShareEntity;
import com.streamvessel.be.repository.entity.InvitationStatus;
import com.streamvessel.be.repository.entity.NotifyStatus;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.ShareInvitationEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.repository.entity.ShareRecipientEntity;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.GrantedShare;
import com.streamvessel.be.service.share.InvitationMail;
import com.streamvessel.be.service.share.ShareInvitationService;
import com.streamvessel.be.service.share.ShareProperties;
import com.streamvessel.be.service.share.ShareRecipientService;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.EnumSet;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.AdditionalAnswers;
import org.mockito.Mockito;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The share grant against real PostgreSQL: whether the insert really gets its own transaction, and
 * whether a caller's transaction survives the unique-scope violation well enough to re-read the
 * winner's row — the two properties {@code ConnectionShareServiceTest}'s mocks can only assume.
 * Mirrors {@code UserResolutionIT}, which guards the same pattern on {@code uq_users_email}.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@ActiveProfiles("flyway-it")
class ConnectionShareConcurrencyIT extends AbstractPostgresIT {

    private static final String RECIPIENT = "racer@example.com";

    @Autowired
    private ConnectionShareService shareService;

    @Autowired
    private ConnectionShareRepository shareRepository;

    @Autowired
    private S3ConnectionRepository connectionRepository;

    @Autowired
    private TransactionTemplate tx;

    @Autowired
    private ShareProperties properties;

    @Autowired
    private Clock clock;

    private UUID connectionId;
    private User owner;

    @Autowired
    protected ShareRecipientRepository shareRecipientRepository;

    @Autowired
    protected ShareNotificationSendRepository shareNotificationSendRepository;

    @Autowired
    protected ShareInvitationRepository shareInvitationRepository;

    @BeforeEach
    void setUp() {
        shareRepository.deleteAll();
        // Ledger rows outlive their share by design, so they need clearing in their own right.
        shareRecipientRepository.deleteAll();
        shareNotificationSendRepository.deleteAll();
        shareInvitationRepository.deleteAll();
        connectionRepository.deleteAll();
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setUserId(424242L);
        connection.setAccessKey("access-key");
        connection.setSecretKey("encrypted-secret");
        connection.setServiceEndpoint("https://s3.example.com");
        connectionId = connectionRepository.save(connection).getId();
        // Never persisted: share() reads only id and email off the owner, and no FK needs the row.
        owner = new User();
        owner.setId(424242L);
        owner.setEmail("owner@example.com");
    }

    /**
     * A degradation to {@code REQUIRED} — what a self-invoked {@code REQUIRES_NEW} silently does —
     * is invisible on the happy path; surviving the caller's rollback is the one observable that
     * tells the two apart.
     */
    @Test
    void insertsTheShareInItsOwnTransaction() {
        tx.executeWithoutResult(status -> {
            shareService.share(owner, connectionId, RECIPIENT, null, null, SharePermission.READ);
            status.setRollbackOnly();
        });

        // findAll(), not the recipient-side read: this is proving the row was committed at all,
        // which is what REQUIRES_NEW is for — an invitation left PENDING would make the
        // acceptance-filtered read report nothing even though the insert survived.
        assertThat(shareRepository.findAll()).hasSize(1);
    }

    /**
     * A unique-index violation aborts the transaction it runs in, so were the insert to share the
     * caller's, every later statement — the recovering re-read included — would fail with
     * "current transaction is aborted".
     */
    @Test
    void aLostUniqueScopeRaceIsRecoveredByReReading() {
        ConnectionShareEntity winner = shareService
                .share(owner, connectionId, RECIPIENT, "bucket", "projects/alpha", SharePermission.READ)
                .share();

        // The loser's state: it read before the winner committed, so it still tries to insert.
        // Wrapped in a caller transaction because that is what the violation must not abort.
        tx.executeWithoutResult(status -> {
            assertThatThrownBy(() -> shareRepository.saveAndFlush(sameScopeAs(winner)))
                    .isInstanceOf(DataIntegrityViolationException.class);
            // The point of the test: this read still works, so share()'s recovery re-read can run
            // here — the exact lookup it uses, which stays unfiltered by invitation status.
            assertThat(shareRepository.findByConnectionIdAndRecipientEmailAndBucketAndKeyPrefix(
                            connectionId, RECIPIENT, winner.getBucket(), winner.getKeyPrefix()))
                    .map(ConnectionShareEntity::getId)
                    .contains(winner.getId());
        });

        assertThat(shareRepository.findAll()).hasSize(1);
    }

    private ConnectionShareEntity sameScopeAs(ConnectionShareEntity winner) {
        ConnectionShareEntity loser = new ConnectionShareEntity();
        loser.setConnectionId(winner.getConnectionId());
        loser.setOwnerUserId(winner.getOwnerUserId());
        loser.setRecipientEmail(winner.getRecipientEmail());
        loser.setBucket(winner.getBucket());
        loser.setKeyPrefix(winner.getKeyPrefix());
        loser.setPermission(SharePermission.WRITE);
        loser.setCreatedAt(LocalDateTime.now());
        return loser;
    }

    @Autowired
    private ShareRecipientService shareRecipientService;

    @Autowired
    private ShareInvitationService shareInvitationService;

    private ShareRecipientEntity ledgerRow(String email) {
        ShareRecipientEntity row = new ShareRecipientEntity();
        row.setConnectionId(connectionId);
        row.setOwnerUserId(424242L);
        row.setRecipientEmail(email);
        row.setCreatedAt(Instant.now());
        return shareRecipientRepository.saveAndFlush(row);
    }

    @Test
    void onlyOneOfTwoConcurrentDispatchesClaimsTheSend() throws Exception {
        UUID rowId = ledgerRow("claim@test.com").getId();

        try (ExecutorService pool = Executors.newFixedThreadPool(2)) {
            List<Future<Boolean>> results = pool.invokeAll(List.of(
                    () -> shareRecipientService.claimForSend(rowId, (short) 0),
                    () -> shareRecipientService.claimForSend(rowId, (short) 0)));
            long claimed =
                    results.stream().filter(ConnectionShareConcurrencyIT::get).count();
            // SENDING is deliberately outside GRANT_CLAIMABLE, so the loser of the race finds a
            // row the first claim already moved and reports failure.
            assertThat(claimed).isEqualTo(1);
        }
    }

    /**
     * Two scopes granted to a new recipient: the second grant read the row before the first mail
     * landed. Once that mail is sent, the second grant's claim must fail rather than mail again.
     */
    @Test
    void aGrantCannotClaimARowMailedSinceItReadIt() {
        ShareRecipientEntity row = ledgerRow("second-scope@test.com");
        short seenByBothGrants = row.getNotifyCount();

        assertThat(shareRecipientService.claimForSend(row.getId(), seenByBothGrants))
                .isTrue();
        shareRecipientService.recordSent(row.getId());

        assertThat(shareRecipientService.claimForSend(row.getId(), seenByBothGrants))
                .isFalse();
        assertThat(shareRecipientRepository.findById(row.getId()).orElseThrow().getNotifyStatus())
                .isEqualTo(NotifyStatus.SENT);
    }

    @Test
    void resendsAreCountedInA24HourWindowAndOnlyThatWindowGivesOneBack() {
        ShareRecipientEntity row = ledgerRow("resend-daily@test.com");
        Instant now = Instant.now();

        for (int i = 0; i < 5; i++) {
            assertThat(claimForResendAt(row, now.plus(Duration.ofMinutes(i)))).isEqualTo(1);
            shareRecipientService.releaseClaim(row.getId());
        }
        assertThat(claimForResendAt(row, now.plus(Duration.ofHours(1)))).isZero();

        // A resend the global budget held back gives its count back, so one more may go.
        shareRecipientService.releaseResend(row.getId(), now.plus(Duration.ofMinutes(4)));
        assertThat(claimForResendAt(row, now.plus(Duration.ofHours(2)))).isEqualTo(1);
        shareRecipientService.releaseClaim(row.getId());
        assertThat(claimForResendAt(row, now.plus(Duration.ofHours(3)))).isZero();

        // A day after the window opened, a new one starts.
        assertThat(claimForResendAt(row, now.plus(Duration.ofDays(1)))).isEqualTo(1);
        ShareRecipientEntity after =
                shareRecipientRepository.findById(row.getId()).orElseThrow();
        assertThat(after.getInvitationResendCount()).isEqualTo((short) 1);

        // A slow dispatch from the old window gives back nothing in the new one.
        shareRecipientService.releaseResend(row.getId(), now.plus(Duration.ofMinutes(4)));
        assertThat(shareRecipientRepository.findById(row.getId()).orElseThrow().getInvitationResendCount())
                .isEqualTo((short) 1);
    }

    private int claimForResendAt(ShareRecipientEntity row, Instant at) {
        return shareRecipientRepository.claimForResend(
                row.getId(), EnumSet.allOf(NotifyStatus.class), at, at.minus(Duration.ofDays(1)), (short) 5);
    }

    @Test
    void aDeclinedRowIsNeverClaimedAndKeepsItsStatus() {
        ShareRecipientEntity row = ledgerRow("declined@test.com");
        declineInvitation(row.getConnectionId(), row.getRecipientEmail());

        assertThat(shareRecipientService.claimForSend(row.getId(), (short) 0)).isFalse();
        assertThat(shareRecipientService.claimForResend(row.getId(), Instant.now()))
                .isFalse();
        // Never claimed, so no status change reports the decline to the owner.
        assertThat(shareRecipientRepository.findById(row.getId()).orElseThrow().getNotifyStatus())
                .isEqualTo(NotifyStatus.PENDING);
    }

    /**
     * The guard has no read-then-update gap to land a decline in — claim is one UPDATE — so proving
     * it lives inside that statement means committing the decline from inside a mocked call to
     * claim() itself, the instant before the real one runs. A service-side pre-check would have
     * already read "not declined" before this decline ever lands, and would claim the row anyway.
     */
    @Test
    void aDeclineCommittingTheInstantBeforeTheClaimRunsIsStillRefused() {
        ShareRecipientEntity row = ledgerRow("mid-claim@test.com");

        ShareRecipientRepository delegating =
                Mockito.mock(ShareRecipientRepository.class, AdditionalAnswers.delegatesTo(shareRecipientRepository));
        Mockito.doAnswer(invocation -> {
                    declineInvitation(row.getConnectionId(), row.getRecipientEmail());
                    return shareRecipientRepository.claimIfNotMailedSince(
                            row.getId(), invocation.getArgument(1), invocation.getArgument(2));
                })
                .when(delegating)
                .claimIfNotMailedSince(Mockito.eq(row.getId()), Mockito.any(), Mockito.anyShort());
        ShareRecipientService racedService = new ShareRecipientService(delegating, shareRepository, properties, clock);

        assertThat(racedService.claimForSend(row.getId(), (short) 0)).isFalse();
        assertThat(shareRecipientRepository.findById(row.getId()).orElseThrow().getNotifyStatus())
                .isEqualTo(NotifyStatus.PENDING);
    }

    /** Find-or-create, so this also models a withdrawal — a decline landing on a row already
     *  ACCEPTED — rather than only ever inserting a fresh DECLINED one. */
    private void declineInvitation(UUID connectionId, String recipientEmail) {
        ShareInvitationEntity invitation = shareInvitationRepository
                .findByConnectionIdAndRecipientEmail(connectionId, recipientEmail)
                .orElseGet(() -> {
                    ShareInvitationEntity fresh = new ShareInvitationEntity();
                    fresh.setConnectionId(connectionId);
                    fresh.setRecipientEmail(recipientEmail);
                    fresh.setOwnerUserId(424242L);
                    fresh.setCreatedAt(Instant.now());
                    return fresh;
                });
        invitation.setStatus(InvitationStatus.DECLINED);
        shareInvitationRepository.saveAndFlush(invitation);
    }

    private void acceptInvitation(UUID connectionId, String recipientEmail) {
        ShareInvitationEntity invitation = new ShareInvitationEntity();
        invitation.setConnectionId(connectionId);
        invitation.setRecipientEmail(recipientEmail);
        invitation.setOwnerUserId(424242L);
        invitation.setStatus(InvitationStatus.ACCEPTED);
        invitation.setCreatedAt(Instant.now());
        invitation.setAcceptedAt(Instant.now());
        shareInvitationRepository.saveAndFlush(invitation);
    }

    // --- access-changed gate: ACCEPTED required, not merely non-declined ------------------

    @Test
    void anAcceptedPairPassesTheAccessChangedGate() {
        ShareRecipientEntity row = ledgerRow("accepted@test.com");
        acceptInvitation(row.getConnectionId(), row.getRecipientEmail());

        assertThat(shareRecipientService.recordChangeAttemptIfAccepted(row.getId()))
                .isTrue();
        assertThat(shareRecipientRepository.findById(row.getId()).orElseThrow().getNotifyAttempts())
                .isEqualTo((short) 1);
    }

    /**
     * The one thing that tells this gate apart from {@code claimForSend}: a PENDING
     * invitation — never declined, never answered — must not be claimable here, unlike on the grant
     * path where PENDING is exactly the state the invitation mail itself goes out in.
     */
    @Test
    void aPendingPairFailsTheAccessChangedGateEvenThoughItWouldClaimForAGrant() {
        ShareRecipientEntity row = ledgerRow("pending@test.com");
        ShareInvitationEntity invitation = new ShareInvitationEntity();
        invitation.setConnectionId(row.getConnectionId());
        invitation.setRecipientEmail(row.getRecipientEmail());
        invitation.setOwnerUserId(424242L);
        invitation.setStatus(InvitationStatus.PENDING);
        invitation.setCreatedAt(Instant.now());
        shareInvitationRepository.saveAndFlush(invitation);

        assertThat(shareRecipientService.claimForSend(row.getId(), (short) 0)).isTrue();
        shareRecipientService.releaseClaim(row.getId());
        assertThat(shareRecipientService.recordChangeAttemptIfAccepted(row.getId()))
                .isFalse();
    }

    @Test
    void aDeclinedPairFailsTheAccessChangedGate() {
        ShareRecipientEntity row = ledgerRow("declined@test.com");
        declineInvitation(row.getConnectionId(), row.getRecipientEmail());

        assertThat(shareRecipientService.recordChangeAttemptIfAccepted(row.getId()))
                .isFalse();
    }

    /** No invitation row at all — the shape a share created outside share() would leave — must
     *  not pass either; only an explicit ACCEPTED row does. */
    @Test
    void aPairWithNoInvitationAtAllFailsTheAccessChangedGate() {
        ShareRecipientEntity row = ledgerRow("no-invitation@test.com");

        assertThat(shareRecipientService.recordChangeAttemptIfAccepted(row.getId()))
                .isFalse();
    }

    /**
     * The guard has no read-then-update gap to land a decline in — the gate is one UPDATE — so
     * proving it lives inside that statement means committing the withdrawal from inside a mocked
     * call to {@code recordChangeAttemptIfAccepted} itself, the instant before the real one runs.
     */
    @Test
    void aWithdrawalCommittingTheInstantBeforeTheGateIsStillRefused() {
        ShareRecipientEntity row = ledgerRow("mid-reserve@test.com");
        acceptInvitation(row.getConnectionId(), row.getRecipientEmail());

        ShareRecipientRepository delegating =
                Mockito.mock(ShareRecipientRepository.class, AdditionalAnswers.delegatesTo(shareRecipientRepository));
        Mockito.doAnswer(invocation -> {
                    declineInvitation(row.getConnectionId(), row.getRecipientEmail());
                    return shareRecipientRepository.recordChangeAttemptIfAccepted(row.getId());
                })
                .when(delegating)
                .recordChangeAttemptIfAccepted(row.getId());
        ShareRecipientService racedService = new ShareRecipientService(delegating, shareRepository, properties, clock);

        assertThat(racedService.recordChangeAttemptIfAccepted(row.getId())).isFalse();
        assertThat(shareRecipientRepository.findById(row.getId()).orElseThrow().getNotifyAttempts())
                .isEqualTo((short) 0);
    }

    /**
     * Never touches {@code notifyStatus}/{@code notifiedAt} — those describe the invitation's own
     * delivery, and the owner reads them via {@code ConnectionShareDto}. Before this fix, a change
     * mail's success stamped both, so an owner whose invitation mail was suppressed would see
     * "we told them" about a mail that never went out.
     */
    @Test
    void recordingAnAccessChangedSendNeverTouchesNotifyStatusOrNotifiedAt() {
        ShareRecipientEntity row = ledgerRow("decoupled@test.com");
        acceptInvitation(row.getConnectionId(), row.getRecipientEmail());

        assertThat(shareRecipientService.recordChangeAttemptIfAccepted(row.getId()))
                .isTrue();
        shareRecipientService.recordChangeSent(row.getId());

        ShareRecipientEntity reloaded =
                shareRecipientRepository.findById(row.getId()).orElseThrow();
        assertThat(reloaded.getNotifyStatus()).isEqualTo(NotifyStatus.PENDING);
        assertThat(reloaded.getNotifiedAt()).isNull();
        assertThat(reloaded.getNotifyCount()).isEqualTo((short) 1);
        assertThat(reloaded.getNotifyAttempts()).isEqualTo((short) 1);
    }

    /**
     * The bug Finding 1 is about: under the old design, a claim moved {@code notifyStatus} to
     * {@code SENDING}, so a second, genuinely different access-changed event on the same row lost
     * to a first one still "sending" and its mail was silently dropped. There is no exclusive state
     * any more — two access changes on the same row, back to back, both pass the gate.
     */
    @Test
    void twoAccessChangedEventsOnTheSameRowBothPassTheGate() {
        ShareRecipientEntity row = ledgerRow("two-changes@test.com");
        acceptInvitation(row.getConnectionId(), row.getRecipientEmail());

        assertThat(shareRecipientService.recordChangeAttemptIfAccepted(row.getId()))
                .isTrue();
        assertThat(shareRecipientService.recordChangeAttemptIfAccepted(row.getId()))
                .isTrue();

        assertThat(shareRecipientRepository.findById(row.getId()).orElseThrow().getNotifyAttempts())
                .isEqualTo((short) 2);
    }

    @Test
    void aSuppressedResendReleasesToSentRatherThanDemotingTheRow() {
        ShareRecipientEntity row = ledgerRow("sent@test.com");
        shareRecipientRepository.recordSent(row.getId(), Instant.now());

        assertThat(shareRecipientService.claimForResend(row.getId(), Instant.now()))
                .isTrue();
        shareRecipientService.releaseClaim(row.getId());

        // A flat PENDING here would sit beside a non-null notifiedAt, and a status that moves
        // after /notify would prove the recipient had not declined.
        assertThat(shareRecipientRepository.findById(row.getId()).orElseThrow().getNotifyStatus())
                .isEqualTo(NotifyStatus.SENT);
    }

    @Test
    void twoConcurrentFirstGrantsAgreeOnOneLedgerRow() throws Exception {
        try (ExecutorService pool = Executors.newFixedThreadPool(2)) {
            List<Future<UUID>> results = pool.invokeAll(List.of(
                    () -> shareRecipientService
                            .record(424242L, connectionId, "race@test.com")
                            .getId(),
                    () -> shareRecipientService
                            .record(424242L, connectionId, "race@test.com")
                            .getId()));
            assertThat(get(results.get(0))).isEqualTo(get(results.get(1)));
        }
        assertThat(shareRecipientRepository.findAll()).hasSize(1);
    }

    @Test
    void aGrantThatFailsAfterTheInvitationWriteMailsOnRetry() {
        assertThatThrownBy(() -> tx.execute(status -> {
                    shareRecipientService.record(424242L, connectionId, "orphan@test.com");
                    shareInvitationService.grant(424242L, connectionId, "orphan@test.com");
                    throw new IllegalStateException("share() blew up after both REQUIRES_NEW writes");
                }))
                .isInstanceOf(IllegalStateException.class);

        // Both REQUIRES_NEW writes survived the rollback: the ledger row is orphaned PENDING, and
        // so is the invitation — REQUIRES_NEW records the attempt, not the success, or the
        // failure path would reset the rate limit.
        ShareRecipientEntity row = shareRecipientRepository
                .findByConnectionIdAndRecipientEmail(connectionId, "orphan@test.com")
                .orElseThrow();
        assertThat(row.getNotifyStatus()).isEqualTo(NotifyStatus.PENDING);

        // The failed grant never mailed, and the invitation is still pending with no mail delivered,
        // so the retry mails it, counted against the daily resends.
        GrantedShare retry =
                shareService.share(owner, connectionId, "orphan@test.com", null, null, SharePermission.READ);
        assertThat(retry.invitationMail()).isEqualTo(InvitationMail.REPEAT_INVITATION);
    }

    /**
     * The ceiling refusal must not be a 429: share() has to return normally with the share written,
     * the invitation flip simply skipped.
     */
    @Test
    void aCeilingRefusalStillWritesTheShareAndReturnsNormally() {
        int max = properties.maxInvitationsPerPair();
        ShareInvitationEntity atCeiling = new ShareInvitationEntity();
        atCeiling.setConnectionId(connectionId);
        atCeiling.setRecipientEmail(RECIPIENT);
        atCeiling.setOwnerUserId(owner.getId());
        atCeiling.setStatus(InvitationStatus.DECLINED);
        atCeiling.setCreatedAt(Instant.now());
        atCeiling.setRespondedAt(Instant.now());
        atCeiling.setInvitationCount((short) max);
        shareInvitationRepository.saveAndFlush(atCeiling);

        GrantedShare granted = shareService.share(owner, connectionId, RECIPIENT, null, null, SharePermission.READ);

        assertThat(granted.invitationMail()).isEqualTo(InvitationMail.NOT_DUE);
        assertThat(shareRepository.findAll()).hasSize(1);
        assertThat(shareInvitationRepository
                        .findByConnectionIdAndRecipientEmail(connectionId, RECIPIENT)
                        .orElseThrow()
                        .getInvitationCount())
                .isEqualTo((short) max);
    }

    private static <T> T get(Future<T> future) {
        try {
            return future.get();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    /**
     * V009 backfills pre-existing shares as SKIPPED so nobody is mailed about a grant from months
     * ago. The claim used to be what kept the grant path off such a row; now the invitation
     * insert does that job (see the orphan test above), so the claim no longer has to draw the
     * distinction — grant and resend claim a backfilled row identically.
     */
    @Test
    void aBackfilledRowIsClaimableByEitherGrantOrResend() {
        ShareRecipientEntity grantRow = ledgerRow("legacy-grant@test.com");
        shareRecipientRepository.save(setStatus(grantRow, NotifyStatus.SKIPPED));
        assertThat(shareRecipientService.claimForSend(grantRow.getId(), (short) 0))
                .isTrue();

        ShareRecipientEntity resendRow = ledgerRow("legacy-resend@test.com");
        shareRecipientRepository.save(setStatus(resendRow, NotifyStatus.SKIPPED));
        assertThat(shareRecipientService.claimForResend(resendRow.getId(), Instant.now()))
                .isTrue();
    }

    /**
     * A suppressed resend still releases a backfilled row to PENDING once notifiedAt is null. Whether
     * a later grant mails depends only on its invitation upsert inserting a row.
     */
    @Test
    void aSuppressedResendStillReleasesABackfilledRowToPending() {
        ShareRecipientEntity row = ledgerRow("legacy-armed@test.com");
        shareRecipientRepository.save(setStatus(row, NotifyStatus.SKIPPED));

        // Already claimable before any resend — the wide set needs no arming.
        assertThat(shareRecipientService.claimForResend(row.getId(), Instant.now()))
                .isTrue();
        shareRecipientService.releaseClaim(row.getId());

        assertThat(shareRecipientRepository.findById(row.getId()).orElseThrow().getNotifyStatus())
                .isEqualTo(NotifyStatus.PENDING);
    }

    private static ShareRecipientEntity setStatus(ShareRecipientEntity row, NotifyStatus status) {
        row.setNotifyStatus(status);
        return row;
    }
}
