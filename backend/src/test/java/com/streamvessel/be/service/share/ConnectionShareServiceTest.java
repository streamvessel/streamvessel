package com.streamvessel.be.service.share;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.activity.ConnectionActivityRecorder;
import com.streamvessel.be.activity.ConnectionActor;
import com.streamvessel.be.feature.FeatureSwitches;
import com.streamvessel.be.repository.ConnectionShareRepository;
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
import com.streamvessel.be.service.share.upload.ShareUploadRepository;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

class ConnectionShareServiceTest {

    private static final UUID CONNECTION_ID = UUID.randomUUID();
    private static final String BUCKET = "shared-bucket";

    private final ConnectionShareRepository shareRepository = mock(ConnectionShareRepository.class);
    private final S3ConnectionRepository connectionRepository = mock(S3ConnectionRepository.class);
    private final UserRepository userRepository = mock(UserRepository.class);
    private final ShareRecipientService shareRecipientService = mock(ShareRecipientService.class);
    private final ShareInvitationService shareInvitationService = mock(ShareInvitationService.class);
    private final ShareUploadRepository shareUploadRepository = mock(ShareUploadRepository.class);
    private final ConnectionActivityRecorder activity = mock(ConnectionActivityRecorder.class);
    private final ConnectionShareService service = service(true, true);

    private ConnectionShareService service(boolean sharing, boolean publicLinks) {
        return new ConnectionShareService(
                shareRepository,
                connectionRepository,
                userRepository,
                shareRecipientService,
                shareInvitationService,
                new FeatureSwitches(sharing, publicLinks, true, false, false, true, true, true),
                shareUploadRepository,
                activity);
    }

    private final User owner = user(1L, "owner@test.com");
    private final User recipient = user(2L, "Recipient@Test.com");

    private static User user(Long id, String email) {
        User user = new User();
        user.setId(id);
        user.setEmail(email);
        return user;
    }

    private static S3ConnectionEntity connection(Long ownerId) {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setId(CONNECTION_ID);
        connection.setUserId(ownerId);
        return connection;
    }

    private static ConnectionShareEntity share(String bucket, String prefix, SharePermission permission) {
        ConnectionShareEntity share = new ConnectionShareEntity();
        share.setId(UUID.randomUUID());
        share.setConnectionId(CONNECTION_ID);
        share.setOwnerUserId(1L);
        share.setRecipientEmail("recipient@test.com");
        share.setBucket(bucket);
        share.setKeyPrefix(prefix);
        share.setPermission(permission);
        return share;
    }

    private static void assertStatus(HttpStatus expected, ThrowingCallable call) {
        assertThatThrownBy(call)
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(expected);
    }

    /** Owner-side operations still resolve via findByIdAndUserId; resolveAccess uses findById. */
    private void givenOwnedConnection() {
        when(connectionRepository.findByIdAndUserId(CONNECTION_ID, owner.getId()))
                .thenReturn(Optional.of(connection(owner.getId())));
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));
    }

    /** The unique-scope lookup {@code share()} resolves through; no arguments means no row yet. */
    private void givenScope(String keyPrefix, ConnectionShareEntity... found) {
        when(shareRepository.findByConnectionIdAndRecipientEmailAndBucketAndKeyPrefix(
                        CONNECTION_ID, "recipient@test.com", BUCKET, keyPrefix))
                .thenReturn(found.length == 0 ? Optional.empty() : Optional.of(found[0]));
    }

    private void givenSharesFor(String email, ConnectionShareEntity... shares) {
        when(shareRepository.findAllByConnectionIdAndRecipientEmail(CONNECTION_ID, email))
                .thenReturn(List.of(shares));
    }

    // --- access resolution -------------------------------------------------------------------

    @Test
    void owner_bypassesScoping() {
        givenOwnedConnection();

        ConnectionAccess access = service.resolveAccess(owner, CONNECTION_ID);

        assertThat(access.owner()).isTrue();
        assertThat(access.grant().scopes()).isEmpty();
        verify(shareRepository, never()).findAllByConnectionIdAndRecipientEmail(any(), anyString());
    }

    @Test
    void leaving_deletesSharesAddedFromPublicLinks_evenWithNoInvitation() {
        when(shareRepository.deleteAddedFromPublicLinks(CONNECTION_ID, "recipient@test.com"))
                .thenReturn(1);

        service.decline(recipient, CONNECTION_ID);

        verify(shareRepository).deleteAddedFromPublicLinks(CONNECTION_ID, "recipient@test.com");
    }

    @Test
    void leaving_withNeitherInvitationNorLinkShare_is404() {
        assertStatus(HttpStatus.NOT_FOUND, () -> service.decline(recipient, CONNECTION_ID));
    }

    @Test
    void recipientWithNoShare_gets404() {
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));

        assertStatus(HttpStatus.NOT_FOUND, () -> service.resolveAccess(recipient, CONNECTION_ID));
    }

    @Test
    void recipientEmailIsMatchedCaseInsensitively() {
        // The user's stored email casing comes from the OAuth provider; shares are keyed lower-cased.
        givenSharesFor("recipient@test.com", share(BUCKET, "", SharePermission.READ));
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));

        ConnectionAccess access = service.resolveAccess(recipient, CONNECTION_ID);

        assertThat(access.owner()).isFalse();
        assertThat(access.grant().allows(BUCKET, "any/key", SharePermission.READ))
                .isTrue();
    }

    @Test
    void withSharingSwitchedOff_anInvitedShareGrantsNothingAndIsNotListed() {
        givenSharesFor("recipient@test.com", share(BUCKET, "", SharePermission.READ));
        when(shareRepository.findAllByRecipientEmail("recipient@test.com"))
                .thenReturn(List.of(share(BUCKET, "", SharePermission.READ)));
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));
        ConnectionShareService sharingOff = service(false, true);

        assertStatus(HttpStatus.NOT_FOUND, () -> sharingOff.resolveAccess(recipient, CONNECTION_ID));
        assertThat(sharingOff.findReceived(recipient)).isEmpty();
    }

    @Test
    void aShareAddedFromAPublicLinkNeedsBothSharingAndPublicLinks() {
        ConnectionShareEntity added = share(BUCKET, "", SharePermission.READ);
        added.setPublicLinkId(UUID.randomUUID());
        givenSharesFor("recipient@test.com", added);
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));

        assertThat(service(true, true).resolveAccess(recipient, CONNECTION_ID).owner())
                .isFalse();
        // Its Remove route is sharing's, so it must not outlive sharing.
        assertStatus(HttpStatus.NOT_FOUND, () -> service(false, true).resolveAccess(recipient, CONNECTION_ID));
        assertStatus(HttpStatus.NOT_FOUND, () -> service(true, false).resolveAccess(recipient, CONNECTION_ID));
    }

    @Test
    void everyShareRowContributesAScope() {
        givenSharesFor(
                "recipient@test.com",
                share(BUCKET, "in", SharePermission.READ),
                share(BUCKET, "out", SharePermission.WRITE));
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));

        Grant grant = service.resolveAccess(recipient, CONNECTION_ID).grant();

        assertThat(grant.scopes()).hasSize(2);
        assertThat(grant.allows(BUCKET, "out/a", SharePermission.WRITE)).isTrue();
        assertThat(grant.allows(BUCKET, "in/a", SharePermission.WRITE)).isFalse();
    }

    @Test
    void shareOutlivingItsConnection_resolvesTo404() {
        // Deleting a connection deliberately leaves shares behind; they must not resurrect it.
        givenSharesFor("recipient@test.com", share(BUCKET, "", SharePermission.FULL));
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.empty());

        assertStatus(HttpStatus.NOT_FOUND, () -> service.resolveAccess(recipient, CONNECTION_ID));
    }

    /** An account with no email receives no shares, and the repository is never asked. */
    @Test
    void anAccountWithNoEmailReceivesNoShares() {
        User noEmail = user(3L, null);
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(1L)));

        assertThat(service.findReceived(noEmail)).isEmpty();
        assertThat(service.findPending(noEmail)).isEmpty();
        assertStatus(HttpStatus.NOT_FOUND, () -> service.resolveAccess(noEmail, CONNECTION_ID));
        assertStatus(HttpStatus.NOT_FOUND, () -> service.accept(noEmail, CONNECTION_ID));
        assertStatus(HttpStatus.NOT_FOUND, () -> service.decline(noEmail, CONNECTION_ID));
        verify(shareRepository, never()).findAllByRecipientEmail(any());
        verify(shareRepository, never()).findPendingByRecipientEmail(any());
        verify(shareRepository, never()).findAllByConnectionIdAndRecipientEmail(any(), any());
    }

    /** Recipients know the owner only by email. */
    @Test
    void anOwnerWithNoEmailCannotShare() {
        User noEmail = user(3L, null);
        when(connectionRepository.findByIdAndUserId(CONNECTION_ID, 3L)).thenReturn(Optional.of(connection(3L)));

        assertStatus(
                HttpStatus.CONFLICT,
                () -> service.share(noEmail, CONNECTION_ID, "recipient@test.com", BUCKET, "", SharePermission.READ));
    }

    @Test
    void receivedListing_dropsSharesWhoseConnectionIsGone() {
        when(shareRepository.findAllByRecipientEmail("recipient@test.com"))
                .thenReturn(List.of(share(BUCKET, "", SharePermission.READ)));
        when(connectionRepository.findAllById(List.of(CONNECTION_ID))).thenReturn(List.of());

        assertThat(service.findReceived(recipient)).isEmpty();
    }

    /** An owner with no email lists without one, instead of failing the whole list. */
    @Test
    void receivedListing_toleratesAnOwnerWithNoEmail() {
        when(shareRepository.findAllByRecipientEmail("recipient@test.com"))
                .thenReturn(List.of(share(BUCKET, "", SharePermission.READ)));
        when(connectionRepository.findAllById(List.of(CONNECTION_ID))).thenReturn(List.of(connection(1L)));
        when(userRepository.findAllById(List.of(1L))).thenReturn(List.of(user(1L, null)));

        assertThat(service.findReceived(recipient))
                .singleElement()
                .satisfies(shared -> assertThat(shared.ownerEmail()).isNull());
    }

    private static S3ConnectionEntity connectionScopedTo(String bucketPath) {
        S3ConnectionEntity connection = connection(1L);
        connection.setBucketPath(bucketPath);
        return connection;
    }

    /**
     * The owner narrowed the connection past every scope they had shared. The rows survive but
     * grant nothing, which is the same inert state as no rows — and must read the same way, or
     * the recipient keeps a connection with no root and an empty bucket list.
     */
    @Test
    void aShareLeftGrantingNothingByANarrowedConnection_resolvesTo404() {
        when(connectionRepository.findById(CONNECTION_ID))
                .thenReturn(Optional.of(connectionScopedTo(BUCKET + "/projects/alpha/")));
        givenSharesFor("recipient@test.com", share("other-bucket", "", SharePermission.READ));

        assertStatus(HttpStatus.NOT_FOUND, () -> service.resolveAccess(recipient, CONNECTION_ID));
    }

    @Test
    void receivedListing_dropsASharePutOutOfReachByANarrowedConnection() {
        when(shareRepository.findAllByRecipientEmail("recipient@test.com"))
                .thenReturn(List.of(share("other-bucket", "", SharePermission.READ)));
        when(connectionRepository.findAllById(List.of(CONNECTION_ID)))
                .thenReturn(List.of(connectionScopedTo(BUCKET + "/projects/alpha/")));

        assertThat(service.findReceived(recipient)).isEmpty();
    }

    /** Still listed when something survives the narrowing — only the empty case disappears. */
    @Test
    void receivedListing_keepsAShareThatStillGrantsSomething() {
        when(shareRepository.findAllByRecipientEmail("recipient@test.com"))
                .thenReturn(List.of(share(BUCKET, "", SharePermission.READ)));
        when(connectionRepository.findAllById(List.of(CONNECTION_ID)))
                .thenReturn(List.of(connectionScopedTo(BUCKET + "/projects/alpha/")));
        when(userRepository.findAllById(any())).thenReturn(List.of(user(1L, "owner@test.com")));

        assertThat(service.findReceived(recipient))
                .singleElement()
                .extracting(shared -> shared.grant().bucketPath().orElseThrow())
                .isEqualTo(BUCKET + "/projects/alpha/");
    }

    // --- granting ------------------------------------------------------------------------------

    @Test
    void sharingAConnectionYouDoNotOwn_is404() {
        when(connectionRepository.findByIdAndUserId(CONNECTION_ID, recipient.getId()))
                .thenReturn(Optional.empty());

        assertStatus(
                HttpStatus.NOT_FOUND,
                () -> service.share(recipient, CONNECTION_ID, "someone@test.com", BUCKET, null, SharePermission.READ));
    }

    /**
     * A share is a grant over a bucket and a prefix, and a connector with no buckets has nothing
     * to grant. Refused before any recipient row or invitation is written.
     */
    @Test
    void sharingAConnectionThatIsNotAnObjectStorage_is400() {
        S3ConnectionEntity github = connection(owner.getId());
        github.setConnector(Connector.GITHUB);
        when(connectionRepository.findByIdAndUserId(CONNECTION_ID, owner.getId()))
                .thenReturn(Optional.of(github));

        assertStatus(
                HttpStatus.BAD_REQUEST,
                () -> service.share(owner, CONNECTION_ID, "r@test.com", BUCKET, null, SharePermission.READ));
        verify(shareRecipientService, never()).record(any(), any(), anyString());
    }

    @Test
    void sharingWithYourself_is400() {
        givenOwnedConnection();

        assertStatus(
                HttpStatus.BAD_REQUEST,
                () -> service.share(owner, CONNECTION_ID, "OWNER@test.com", BUCKET, null, SharePermission.READ));
    }

    @Test
    void aPrefixWithoutABucket_is400() {
        givenOwnedConnection();

        assertStatus(
                HttpStatus.BAD_REQUEST,
                () -> service.share(owner, CONNECTION_ID, "r@test.com", null, "projects/alpha", SharePermission.READ));
    }

    @Test
    void aBlankButPresentBucket_is400RatherThanAWholeConnectionGrant() {
        // "" means every bucket, so the shape a client sends for "nothing selected" must not
        // silently grant the entire connection.
        givenOwnedConnection();

        assertStatus(
                HttpStatus.BAD_REQUEST,
                () -> service.share(owner, CONNECTION_ID, "r@test.com", "   ", null, SharePermission.READ));
    }

    /**
     * The request DTO caps {@code keyPrefix} at the column width, which is one character short of
     * enough: normalisation appends the trailing slash afterwards, so a 1024-character prefix that
     * does not already end in one became 1025 and the insert answered 500 — the very outcome the
     * DTO's size limits exist to prevent.
     */
    @Test
    void aPrefixThatOnlyOverflowsOnceNormalised_is400RatherThanA500FromPostgres() {
        givenOwnedConnection();

        String atTheLimit = "a".repeat(1024);

        assertStatus(
                HttpStatus.BAD_REQUEST,
                () -> service.share(owner, CONNECTION_ID, "r@test.com", BUCKET, atTheLimit, SharePermission.READ));
        verify(shareRepository, never()).saveAndFlush(any());
    }

    @Test
    void aPrefixThatAlreadyEndsInASlashIsAcceptedAtTheFullWidth() {
        givenOwnedConnection();
        when(shareRepository.saveAndFlush(any())).thenAnswer(call -> call.getArgument(0));

        String atTheLimit = "a".repeat(1023) + "/";

        assertThat(service.share(owner, CONNECTION_ID, "r@test.com", BUCKET, atTheLimit, SharePermission.READ)
                        .share()
                        .getKeyPrefix())
                .hasSize(1024);
    }

    // --- a share cannot name more than its connection reaches ---------------------------------

    private void givenConnectionScopedTo(String bucketPath) {
        when(connectionRepository.findByIdAndUserId(CONNECTION_ID, owner.getId()))
                .thenReturn(Optional.of(connectionScopedTo(bucketPath)));
    }

    @Test
    void aBucketTheConnectionCannotReach_is400() {
        givenConnectionScopedTo(BUCKET + "/projects/alpha/");

        assertStatus(
                HttpStatus.BAD_REQUEST,
                () -> service.share(owner, CONNECTION_ID, "r@test.com", "other-bucket", null, SharePermission.READ));
        verify(shareRepository, never()).saveAndFlush(any());
    }

    @Test
    void aPrefixOutsideTheConnectionScope_is400() {
        givenConnectionScopedTo(BUCKET + "/projects/alpha/");

        assertStatus(
                HttpStatus.BAD_REQUEST,
                () -> service.share(owner, CONNECTION_ID, "r@test.com", BUCKET, "projects/beta", SharePermission.READ));
        verify(shareRepository, never()).saveAndFlush(any());
    }

    /** The trailing slash again: {@code projects/alpha} must not reach {@code projects/alpha-secret}. */
    @Test
    void aSiblingSharingALiteralPrefix_is400() {
        givenConnectionScopedTo(BUCKET + "/projects/alpha/");

        assertStatus(
                HttpStatus.BAD_REQUEST,
                () -> service.share(
                        owner, CONNECTION_ID, "r@test.com", BUCKET, "projects/alpha-secret", SharePermission.READ));
    }

    /** Naming the bucket claims all of it, which a prefix-scoped connection does not have. */
    @Test
    void theWholeBucketOfAPrefixScopedConnection_is400() {
        givenConnectionScopedTo(BUCKET + "/projects/alpha/");

        assertStatus(
                HttpStatus.BAD_REQUEST,
                () -> service.share(owner, CONNECTION_ID, "r@test.com", BUCKET, null, SharePermission.READ));
    }

    @Test
    void theConnectionScopeItselfAndAnythingUnderIt_isAllowed() {
        givenConnectionScopedTo(BUCKET + "/projects/alpha/");
        when(shareRepository.saveAndFlush(any())).thenAnswer(call -> call.getArgument(0));

        assertThat(service.share(owner, CONNECTION_ID, "r@test.com", BUCKET, "projects/alpha", SharePermission.READ)
                        .share()
                        .getKeyPrefix())
                .isEqualTo("projects/alpha/");
        assertThat(service.share(owner, CONNECTION_ID, "r@test.com", BUCKET, "projects/alpha/sub", SharePermission.READ)
                        .share()
                        .getKeyPrefix())
                .isEqualTo("projects/alpha/sub/");
    }

    /**
     * "The whole connection" is a statement about this connection, and stays true however it is
     * scoped — unlike naming a bucket, which claims a bucket the connection may not hold.
     * Enforcement narrows it to the connection's own scope.
     */
    @Test
    void aWholeConnectionShareOfAScopedConnection_isAllowed() {
        givenConnectionScopedTo(BUCKET + "/projects/alpha/");
        when(shareRepository.saveAndFlush(any())).thenAnswer(call -> call.getArgument(0));

        ConnectionShareEntity saved = service.share(
                        owner, CONNECTION_ID, "r@test.com", null, null, SharePermission.READ)
                .share();

        assertThat(saved.getBucket()).isEmpty();
        assertThat(saved.getKeyPrefix()).isEmpty();
    }

    @Test
    void anUnscopedConnectionSharesAnythingAsBefore() {
        givenOwnedConnection();
        when(shareRepository.saveAndFlush(any())).thenAnswer(call -> call.getArgument(0));

        assertThat(service.share(owner, CONNECTION_ID, "r@test.com", "any-bucket", "any/prefix", SharePermission.READ)
                        .share()
                        .getBucket())
                .isEqualTo("any-bucket");
    }

    /** A connection scoped to a whole bucket still shares any prefix inside it. */
    @Test
    void aBucketScopedConnectionSharesAnyPrefixInsideThatBucket() {
        givenConnectionScopedTo(BUCKET);
        when(shareRepository.saveAndFlush(any())).thenAnswer(call -> call.getArgument(0));

        assertThat(service.share(owner, CONNECTION_ID, "r@test.com", BUCKET, "anything", SharePermission.READ)
                        .share()
                        .getKeyPrefix())
                .isEqualTo("anything/");
    }

    @Test
    void storedScopeIsNormalised() {
        givenOwnedConnection();
        when(shareRepository.saveAndFlush(any())).thenAnswer(call -> call.getArgument(0));

        ConnectionShareEntity saved = service.share(
                        owner, CONNECTION_ID, "  R@Test.com ", BUCKET, "/projects/alpha", SharePermission.WRITE)
                .share();

        assertThat(saved.getRecipientEmail()).isEqualTo("r@test.com");
        assertThat(saved.getKeyPrefix()).isEqualTo("projects/alpha/");
        assertThat(saved.getCreatedAt()).isNotNull();
    }

    @Test
    void resharingTheSameScope_updatesTheLevelRatherThanDuplicating() {
        givenOwnedConnection();
        ConnectionShareEntity existing = share(BUCKET, "projects/alpha/", SharePermission.READ);
        givenScope("projects/alpha/", existing);
        when(shareRepository.save(any())).thenAnswer(call -> call.getArgument(0));

        ConnectionShareEntity saved = service.share(
                        owner, CONNECTION_ID, "recipient@test.com", BUCKET, "projects/alpha", SharePermission.FULL)
                .share();

        assertThat(saved.getId()).isEqualTo(existing.getId());
        assertThat(saved.getPermission()).isEqualTo(SharePermission.FULL);
    }

    /** The losing racer: its read predates the winner's commit, so it inserts and the unique
     *  constraint refuses. The re-read must turn that into the promised idempotent update. */
    @Test
    void aLostUniqueScopeRace_returnsTheWinnersRowAtTheRequestedLevel() {
        givenOwnedConnection();
        ConnectionShareEntity winner = share(BUCKET, "projects/alpha/", SharePermission.READ);
        when(shareRepository.findByConnectionIdAndRecipientEmailAndBucketAndKeyPrefix(
                        CONNECTION_ID, "recipient@test.com", BUCKET, "projects/alpha/"))
                .thenReturn(Optional.empty()) // before the winner's commit
                .thenReturn(Optional.of(winner)); // the recovering re-read, after it
        when(shareRepository.saveAndFlush(any()))
                .thenThrow(new DataIntegrityViolationException("uq_connection_shares_scope"));
        when(shareRepository.save(any())).thenAnswer(call -> call.getArgument(0));

        ConnectionShareEntity saved = service.share(
                        owner, CONNECTION_ID, "recipient@test.com", BUCKET, "projects/alpha", SharePermission.FULL)
                .share();

        assertThat(saved.getId()).isEqualTo(winner.getId());
        assertThat(saved.getPermission()).isEqualTo(SharePermission.FULL);
    }

    /** A violation with no row behind it is not a lost race — answering 200 for a grant that was
     *  never stored would be worse than the 500, so the catch stays narrow and rethrows. */
    @Test
    void aViolationTheReReadCannotExplain_propagates() {
        givenOwnedConnection();
        givenScope("projects/alpha/"); // nothing there, before the insert and after it
        DataIntegrityViolationException violation = new DataIntegrityViolationException("not the scope constraint");
        when(shareRepository.saveAndFlush(any())).thenThrow(violation);

        assertThatThrownBy(() -> service.share(
                        owner, CONNECTION_ID, "recipient@test.com", BUCKET, "projects/alpha", SharePermission.FULL))
                .isSameAs(violation);
        verify(shareRepository, never()).save(any());
    }

    // --- revocation ------------------------------------------------------------------------------

    @Test
    void revokingSomeoneElsesShare_is404() {
        UUID shareId = UUID.randomUUID();
        when(shareRepository.findByIdAndOwnerUserId(shareId, recipient.getId())).thenReturn(Optional.empty());

        assertStatus(HttpStatus.NOT_FOUND, () -> service.revoke(recipient, shareId));
        verify(shareRepository, never()).delete(any());
    }

    @Test
    void ownerRevokesTheirOwnShare() {
        ConnectionShareEntity existing = share(BUCKET, "", SharePermission.READ);
        when(shareRepository.findByIdAndOwnerUserId(existing.getId(), owner.getId()))
                .thenReturn(Optional.of(existing));

        service.revoke(owner, existing.getId());

        verify(shareRepository).delete(existing);
    }

    /** The caller describes an access-changed mail from what revoke() returns, after the row is
     *  gone from the database — so the returned share must still carry its own fields. */
    @Test
    void revokeReturnsTheGrantItJustDeleted() {
        ConnectionShareEntity existing = share(BUCKET, "projects/alpha/", SharePermission.WRITE);
        when(shareRepository.findByIdAndOwnerUserId(existing.getId(), owner.getId()))
                .thenReturn(Optional.of(existing));
        ShareRecipientEntity recipientRow = new ShareRecipientEntity();
        when(shareRecipientService.find(CONNECTION_ID, "recipient@test.com")).thenReturn(recipientRow);

        Revocation revocation = service.revoke(owner, existing.getId());

        assertThat(revocation.granted().share()).isSameAs(existing);
        assertThat(revocation.granted().recipient()).isSameAs(recipientRow);
    }

    /**
     * A pair can hold several scopes on one connection, so the "before" state a revoke hands to
     * the mail decision has to be the most-permissive-wins grant across all of them, not just the
     * one row being deleted — captured ahead of the delete, while the surviving scope's row is
     * still the only place that state exists.
     *
     * <p>{@code delete()} on a mock is a no-op, so a stub that always answers with both rows would
     * pass whether the real code reads "before" ahead of the delete or after it. The stub here
     * mirrors a real database instead: once {@code delete(alpha)} is observed, a fresh query stops
     * seeing it — so a capture moved to after the delete would read {@code beta} alone (FULL only
     * from a scope that no longer includes alpha's WRITE) and fail the assertion below.
     */
    @Test
    void revokeCapturesTheEffectiveAccessAcrossEveryScopeBeforeTheDelete() {
        givenOwnedConnection();
        ConnectionShareEntity alpha = share(BUCKET, "projects/alpha/", SharePermission.WRITE);
        ConnectionShareEntity beta = share(BUCKET, "reports/", SharePermission.READ);
        when(shareRepository.findByIdAndOwnerUserId(alpha.getId(), owner.getId()))
                .thenReturn(Optional.of(alpha));
        AtomicBoolean deleted = new AtomicBoolean(false);
        doAnswer(invocation -> {
                    deleted.set(true);
                    return null;
                })
                .when(shareRepository)
                .delete(alpha);
        when(shareRepository.findAllByConnectionIdAndRecipientEmail(CONNECTION_ID, "recipient@test.com"))
                .thenAnswer(invocation -> deleted.get() ? List.of(beta) : List.of(alpha, beta));

        Revocation revocation = service.revoke(owner, alpha.getId());

        assertThat(revocation.before().highestPermission()).isEqualTo(SharePermission.WRITE);
    }

    // --- permission updates ------------------------------------------------------------------------

    @Test
    void updatingToAHigherLevelIsNotADowngrade() {
        ConnectionShareEntity existing = share(BUCKET, "", SharePermission.READ);
        when(shareRepository.findByIdAndOwnerUserId(existing.getId(), owner.getId()))
                .thenReturn(Optional.of(existing));
        when(shareRepository.save(any())).thenAnswer(i -> i.getArgument(0));

        PermissionChange change = service.updatePermission(owner, existing.getId(), SharePermission.FULL);

        assertThat(change.previousPermission()).isEqualTo(SharePermission.READ);
        assertThat(change.granted().share().getPermission()).isEqualTo(SharePermission.FULL);
        assertThat(change.isDowngrade()).isFalse();
    }

    /** An upgrade or a no-op cannot lower the effective permission at the touched row's own path,
     *  so the extra read {@code beforeGrant} costs must not run for either — {@code change.before()}
     *  is left as {@code Grant.NONE} rather than read at all. */
    @Test
    void anUpgradeSkipsTheEffectiveAccessRead() {
        ConnectionShareEntity existing = share(BUCKET, "", SharePermission.READ);
        when(shareRepository.findByIdAndOwnerUserId(existing.getId(), owner.getId()))
                .thenReturn(Optional.of(existing));
        when(shareRepository.save(any())).thenAnswer(i -> i.getArgument(0));

        PermissionChange change = service.updatePermission(owner, existing.getId(), SharePermission.FULL);

        assertThat(change.before()).isEqualTo(Grant.NONE);
        verify(connectionRepository, never()).findById(any());
        verify(shareRepository, never()).findAllByConnectionIdAndRecipientEmail(any(), anyString());
    }

    /** Same as {@code anUpgradeSkipsTheEffectiveAccessRead}, for a re-set to the same level. */
    @Test
    void reSettingTheSameLevelSkipsTheEffectiveAccessRead() {
        ConnectionShareEntity existing = share(BUCKET, "", SharePermission.WRITE);
        when(shareRepository.findByIdAndOwnerUserId(existing.getId(), owner.getId()))
                .thenReturn(Optional.of(existing));
        when(shareRepository.save(any())).thenAnswer(i -> i.getArgument(0));

        PermissionChange change = service.updatePermission(owner, existing.getId(), SharePermission.WRITE);

        assertThat(change.before()).isEqualTo(Grant.NONE);
        verify(connectionRepository, never()).findById(any());
    }

    @Test
    void updatingToALowerLevelIsADowngrade() {
        ConnectionShareEntity existing = share(BUCKET, "", SharePermission.FULL);
        when(shareRepository.findByIdAndOwnerUserId(existing.getId(), owner.getId()))
                .thenReturn(Optional.of(existing));
        when(shareRepository.save(any())).thenAnswer(i -> i.getArgument(0));

        PermissionChange change = service.updatePermission(owner, existing.getId(), SharePermission.READ);

        assertThat(change.previousPermission()).isEqualTo(SharePermission.FULL);
        assertThat(change.isDowngrade()).isTrue();
    }

    @Test
    void reSettingTheSameLevelIsNotADowngrade() {
        ConnectionShareEntity existing = share(BUCKET, "", SharePermission.WRITE);
        when(shareRepository.findByIdAndOwnerUserId(existing.getId(), owner.getId()))
                .thenReturn(Optional.of(existing));
        when(shareRepository.save(any())).thenAnswer(i -> i.getArgument(0));

        PermissionChange change = service.updatePermission(owner, existing.getId(), SharePermission.WRITE);

        assertThat(change.isDowngrade()).isFalse();
    }

    @Test
    void updatingSomeoneElsesShareIs404() {
        UUID shareId = UUID.randomUUID();
        when(shareRepository.findByIdAndOwnerUserId(shareId, recipient.getId())).thenReturn(Optional.empty());

        assertStatus(HttpStatus.NOT_FOUND, () -> service.updatePermission(recipient, shareId, SharePermission.READ));
    }

    /**
     * The same multi-scope capture as revoke's, on the other write path: "before" has to reflect
     * every scope the pair holds, read ahead of overwriting this one share's own permission.
     */
    @Test
    void updatePermissionCapturesTheEffectiveAccessAcrossEveryScopeBeforeTheChange() {
        ConnectionShareEntity alpha = share(BUCKET, "projects/alpha/", SharePermission.FULL);
        ConnectionShareEntity beta = share(BUCKET, "reports/", SharePermission.READ);
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));
        when(shareRepository.findByIdAndOwnerUserId(alpha.getId(), owner.getId()))
                .thenReturn(Optional.of(alpha));
        when(shareRepository.save(any())).thenAnswer(i -> i.getArgument(0));
        givenSharesFor("recipient@test.com", alpha, beta);

        PermissionChange change = service.updatePermission(owner, alpha.getId(), SharePermission.READ);

        assertThat(change.before().highestPermission()).isEqualTo(SharePermission.FULL);
    }

    // --- describing an access-changed mail ----------------------------------------------------------

    @Test
    void describesARevokeWithNoPermissionAtAll() {
        ConnectionShareEntity existing = share(BUCKET, "", SharePermission.WRITE);
        ShareRecipientEntity recipientRow = new ShareRecipientEntity();
        recipientRow.setId(UUID.randomUUID());
        S3ConnectionEntity connection = connection(owner.getId());
        connection.setConnectionName("Marketing assets");
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection));
        // Nothing left for the pair after the delete — findAllByConnectionIdAndRecipientEmail
        // defaults to empty, exactly like the real query once the row is gone.
        Grant before = new Grant(List.of(new ShareScope(BUCKET, "", SharePermission.WRITE)));

        Optional<ShareChangeNotification> notification = service.describeChangeNotification(
                owner, new GrantedShare(existing, recipientRow, InvitationMail.NOT_DUE, null), before);

        assertThat(notification).isPresent();
        assertThat(notification.get().newPermission()).isNull();
        assertThat(notification.get().connectionName()).isEqualTo("Marketing assets");
        assertThat(notification.get().recipientRowId()).isEqualTo(recipientRow.getId());
    }

    @Test
    void describesADowngradeWithTheNewPermission() {
        ConnectionShareEntity existing = share(BUCKET, "", SharePermission.READ);
        ShareRecipientEntity recipientRow = new ShareRecipientEntity();
        recipientRow.setId(UUID.randomUUID());
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));
        givenSharesFor("recipient@test.com", existing);
        Grant before = new Grant(List.of(new ShareScope(BUCKET, "", SharePermission.FULL)));

        Optional<ShareChangeNotification> notification = service.describeChangeNotification(
                owner, new GrantedShare(existing, recipientRow, InvitationMail.NOT_DUE, null), before);

        assertThat(notification).isPresent();
        assertThat(notification.get().newPermission()).isEqualTo(SharePermission.READ);
    }

    /** Unreachable in practice — record() precedes every grant — but a missing ledger row must
     *  404 rather than NPE or 500, exactly like describeNotification. */
    @Test
    void describingAChangeWithNoLedgerRowIs404() {
        ConnectionShareEntity existing = share(BUCKET, "", SharePermission.READ);

        assertStatus(
                HttpStatus.NOT_FOUND,
                () -> service.describeChangeNotification(
                        owner, new GrantedShare(existing, null, InvitationMail.NOT_DUE, null), Grant.NONE));
    }

    // --- multi-scope effective-access comparisons ----------------------------------------

    /**
     * Two scopes at the same level that do not overlap at all: revoking one must mail, because the
     * survivor covers none of what was lost. This is the hole a connection-wide comparison leaves —
     * {@code reports/} shares nothing with {@code projects/alpha/}, so it cannot stand in for it.
     */
    @Test
    void revokingOneOfTwoDisjointScopesAtTheSameLevelMailsTheLoss() {
        ConnectionShareEntity alpha = share(BUCKET, "projects/alpha/", SharePermission.WRITE);
        ConnectionShareEntity beta = share(BUCKET, "reports/", SharePermission.WRITE);
        ShareRecipientEntity recipientRow = new ShareRecipientEntity();
        recipientRow.setId(UUID.randomUUID());
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));
        // alpha is gone, deleted by the revoke; reports/ never reached projects/alpha/ and still
        // doesn't.
        givenSharesFor("recipient@test.com", beta);
        Grant before = new Grant(List.of(
                new ShareScope(BUCKET, "projects/alpha/", SharePermission.WRITE),
                new ShareScope(BUCKET, "reports/", SharePermission.WRITE)));

        Optional<ShareChangeNotification> notification = service.describeChangeNotification(
                owner, new GrantedShare(alpha, recipientRow, InvitationMail.NOT_DUE, null), before);

        assertThat(notification).isPresent();
        assertThat(notification.get().scope()).isEqualTo("s3://" + BUCKET + "/projects/alpha/");
        assertThat(notification.get().newPermission()).isNull();
    }

    /**
     * A scope revoked that a wider scope at the same level genuinely covers must not mail — the
     * recipient's effective access at that path is unaffected, because the wider scope reaches
     * every key the narrower one did.
     */
    @Test
    void revokingAScopeThatAWiderScopeAlreadyCoversSendsNoNotification() {
        ConnectionShareEntity alpha = share(BUCKET, "projects/alpha/", SharePermission.WRITE);
        ConnectionShareEntity beta = share(BUCKET, "", SharePermission.WRITE);
        ShareRecipientEntity recipientRow = new ShareRecipientEntity();
        recipientRow.setId(UUID.randomUUID());
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));
        // alpha is gone, deleted by the revoke; the whole-bucket beta scope already reached
        // projects/alpha/ before the revoke and still does.
        givenSharesFor("recipient@test.com", beta);
        Grant before = new Grant(List.of(
                new ShareScope(BUCKET, "projects/alpha/", SharePermission.WRITE),
                new ShareScope(BUCKET, "", SharePermission.WRITE)));

        Optional<ShareChangeNotification> notification = service.describeChangeNotification(
                owner, new GrantedShare(alpha, recipientRow, InvitationMail.NOT_DUE, null), before);

        assertThat(notification).isEmpty();
    }

    /** Revoking the narrower of two genuinely overlapping scopes leaves the recipient at the wider
     *  survivor's lower level, not with nothing — the mail must describe that level, not report a
     *  removal. */
    @Test
    void revokingTheNarrowerOfTwoOverlappingScopesMailsTheWidersLowerLevel() {
        ConnectionShareEntity alpha = share(BUCKET, "projects/alpha/", SharePermission.FULL);
        ConnectionShareEntity beta = share(BUCKET, "projects/", SharePermission.READ);
        ShareRecipientEntity recipientRow = new ShareRecipientEntity();
        recipientRow.setId(UUID.randomUUID());
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));
        givenSharesFor("recipient@test.com", beta);
        Grant before = new Grant(List.of(
                new ShareScope(BUCKET, "projects/alpha/", SharePermission.FULL),
                new ShareScope(BUCKET, "projects/", SharePermission.READ)));

        Optional<ShareChangeNotification> notification = service.describeChangeNotification(
                owner, new GrantedShare(alpha, recipientRow, InvitationMail.NOT_DUE, null), before);

        assertThat(notification).isPresent();
        assertThat(notification.get().newPermission()).isEqualTo(SharePermission.READ);
    }

    /** Revoking the very last scope is the removal case, whether or not other scopes ever existed
     *  on the connection — {@code describesARevokeWithNoPermissionAtAll} above covers the
     *  single-scope shape; this is the same outcome reached from a pair that used to hold two. */
    @Test
    void revokingTheLastOfTwoScopesNotifiesRemoval() {
        ConnectionShareEntity alpha = share(BUCKET, "projects/alpha/", SharePermission.READ);
        ShareRecipientEntity recipientRow = new ShareRecipientEntity();
        recipientRow.setId(UUID.randomUUID());
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));
        // Both scopes are gone now; the "after" read for the pair comes back empty.
        Grant before = new Grant(List.of(new ShareScope(BUCKET, "projects/alpha/", SharePermission.READ)));

        Optional<ShareChangeNotification> notification = service.describeChangeNotification(
                owner, new GrantedShare(alpha, recipientRow, InvitationMail.NOT_DUE, null), before);

        assertThat(notification).isPresent();
        assertThat(notification.get().scope()).isNull();
        assertThat(notification.get().newPermission()).isNull();
    }

    /** A downgrade at a path a wider scope covers must not mail — the recipient's effective access
     *  there is unaffected, because the wider scope's own level was already the higher one. */
    @Test
    void aDowngradeAtAPathAWiderScopeCoversSendsNoNotification() {
        ConnectionShareEntity alpha = share(BUCKET, "projects/alpha/", SharePermission.READ);
        ConnectionShareEntity beta = share(BUCKET, "", SharePermission.FULL);
        ShareRecipientEntity recipientRow = new ShareRecipientEntity();
        recipientRow.setId(UUID.randomUUID());
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));
        givenSharesFor("recipient@test.com", alpha, beta);
        Grant before = new Grant(List.of(
                new ShareScope(BUCKET, "projects/alpha/", SharePermission.FULL),
                new ShareScope(BUCKET, "", SharePermission.FULL)));

        Optional<ShareChangeNotification> notification = service.describeChangeNotification(
                owner, new GrantedShare(alpha, recipientRow, InvitationMail.NOT_DUE, null), before);

        assertThat(notification).isEmpty();
    }

    /**
     * A share naming no scope at all ("the whole connection") still has to be compared against a
     * scoped connection's own real bucket/prefix, not the wildcard values stored on the row — a
     * {@code Grant} built from a scoped connection never has a bare {@code ""} scope left to match
     * against, since narrowing rewrites it to the connection's own bucket and prefix.
     */
    @Test
    void revokingAWholeConnectionShareOnAScopedConnectionStillMails() {
        S3ConnectionEntity connection = connection(owner.getId());
        connection.setBucketPath(BUCKET + "/projects/alpha/");
        ConnectionShareEntity existing = share("", "", SharePermission.READ);
        ShareRecipientEntity recipientRow = new ShareRecipientEntity();
        recipientRow.setId(UUID.randomUUID());
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection));
        // Nothing left for the pair after the delete — findAllByConnectionIdAndRecipientEmail
        // defaults to empty.
        Grant before = new Grant(List.of(new ShareScope(BUCKET, "projects/alpha/", SharePermission.READ)));

        Optional<ShareChangeNotification> notification = service.describeChangeNotification(
                owner, new GrantedShare(existing, recipientRow, InvitationMail.NOT_DUE, null), before);

        assertThat(notification).isPresent();
        assertThat(notification.get().newPermission()).isNull();
    }

    // --- partial survival: a narrower scope inside the touched one (#2 above) -------------------

    /**
     * Revoking {@code projects/} while {@code projects/alpha/} is separately shared: the effective
     * permission at {@code projects/} itself is gone, but the recipient still reaches everything
     * under {@code projects/alpha/}. The mail must say so rather than reading as a total loss.
     */
    @Test
    void revokingAWiderScopeWhileANarrowerOneSurvivesFlagsThePartialSurvival() {
        ConnectionShareEntity wide = share(BUCKET, "projects/", SharePermission.WRITE);
        ConnectionShareEntity narrow = share(BUCKET, "projects/alpha/", SharePermission.WRITE);
        ShareRecipientEntity recipientRow = new ShareRecipientEntity();
        recipientRow.setId(UUID.randomUUID());
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));
        // wide is gone, deleted by the revoke; narrow was never touched and still reaches its own
        // subtree.
        givenSharesFor("recipient@test.com", narrow);
        Grant before = new Grant(List.of(
                new ShareScope(BUCKET, "projects/", SharePermission.WRITE),
                new ShareScope(BUCKET, "projects/alpha/", SharePermission.WRITE)));

        Optional<ShareChangeNotification> notification = service.describeChangeNotification(
                owner, new GrantedShare(wide, recipientRow, InvitationMail.NOT_DUE, null), before);

        assertThat(notification).isPresent();
        assertThat(notification.get().scope()).isEqualTo("s3://" + BUCKET + "/projects/");
        assertThat(notification.get().newPermission()).isNull();
        assertThat(notification.get().narrowerScopeSurvives()).isTrue();
    }

    /**
     * Revoking the whole-connection share while one bucket stays separately shared. The survivor is
     * narrower in the bucket, not in the key prefix, which is the dimension a prefix comparison
     * cannot see — without it the mail reports losing the whole connection to someone who still
     * reaches everything in that bucket.
     */
    @Test
    void revokingTheWholeConnectionWhileOneBucketSurvivesFlagsThePartialSurvival() {
        ConnectionShareEntity whole = share("", "", SharePermission.FULL);
        ConnectionShareEntity oneBucket = share(BUCKET, "", SharePermission.FULL);
        ShareRecipientEntity recipientRow = new ShareRecipientEntity();
        recipientRow.setId(UUID.randomUUID());
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));
        givenSharesFor("recipient@test.com", oneBucket);
        Grant before = new Grant(List.of(
                new ShareScope("", "", SharePermission.FULL), new ShareScope(BUCKET, "", SharePermission.FULL)));

        Optional<ShareChangeNotification> notification = service.describeChangeNotification(
                owner, new GrantedShare(whole, recipientRow, InvitationMail.NOT_DUE, null), before);

        assertThat(notification).isPresent();
        assertThat(notification.get().narrowerScopeSurvives()).isTrue();
    }

    /** The mirror of the disjoint-scopes test above: a sibling scope elsewhere must not flag
     *  survival — it is not nested inside the touched one. */
    @Test
    void revokingAScopeWithNoNestedSurvivorDoesNotFlagPartialSurvival() {
        ConnectionShareEntity alpha = share(BUCKET, "projects/alpha/", SharePermission.WRITE);
        ConnectionShareEntity beta = share(BUCKET, "reports/", SharePermission.WRITE);
        ShareRecipientEntity recipientRow = new ShareRecipientEntity();
        recipientRow.setId(UUID.randomUUID());
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));
        givenSharesFor("recipient@test.com", beta);
        Grant before = new Grant(List.of(
                new ShareScope(BUCKET, "projects/alpha/", SharePermission.WRITE),
                new ShareScope(BUCKET, "reports/", SharePermission.WRITE)));

        Optional<ShareChangeNotification> notification = service.describeChangeNotification(
                owner, new GrantedShare(alpha, recipientRow, InvitationMail.NOT_DUE, null), before);

        assertThat(notification).isPresent();
        assertThat(notification.get().narrowerScopeSurvives()).isFalse();
    }

    /**
     * Same shape as the revoke case, but for a downgrade: {@code projects/} drops from FULL to
     * READ while {@code projects/alpha/} keeps its own, separately-granted FULL. The mail must not
     * read as though the whole subtree dropped to READ.
     */
    @Test
    void downgradingAWiderScopeWhileANarrowerOneSurvivesFlagsThePartialSurvival() {
        ConnectionShareEntity wide = share(BUCKET, "projects/", SharePermission.READ);
        ConnectionShareEntity narrow = share(BUCKET, "projects/alpha/", SharePermission.FULL);
        ShareRecipientEntity recipientRow = new ShareRecipientEntity();
        recipientRow.setId(UUID.randomUUID());
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));
        // wide is already downgraded on the row itself; narrow is untouched and keeps FULL.
        givenSharesFor("recipient@test.com", wide, narrow);
        Grant before = new Grant(List.of(
                new ShareScope(BUCKET, "projects/", SharePermission.FULL),
                new ShareScope(BUCKET, "projects/alpha/", SharePermission.FULL)));

        Optional<ShareChangeNotification> notification = service.describeChangeNotification(
                owner, new GrantedShare(wide, recipientRow, InvitationMail.NOT_DUE, null), before);

        assertThat(notification).isPresent();
        assertThat(notification.get().newPermission()).isEqualTo(SharePermission.READ);
        assertThat(notification.get().narrowerScopeSurvives()).isTrue();
    }

    /**
     * The false-positive Finding 1 is about: {@code projects/} drops from FULL to READ while {@code
     * projects/alpha/} survives at exactly READ. The descendant is still "below" the touched path,
     * but it gives the recipient nothing beyond what {@code projects/} itself now leaves them, so
     * this is a total loss at that level, not a partial one — the mail must not say otherwise.
     */
    @Test
    void downgradingAWiderScopeWhileANarrowerOneAtTheNewLevelDoesNotFlagPartialSurvival() {
        ConnectionShareEntity wide = share(BUCKET, "projects/", SharePermission.READ);
        ConnectionShareEntity narrow = share(BUCKET, "projects/alpha/", SharePermission.READ);
        ShareRecipientEntity recipientRow = new ShareRecipientEntity();
        recipientRow.setId(UUID.randomUUID());
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));
        givenSharesFor("recipient@test.com", wide, narrow);
        Grant before = new Grant(List.of(
                new ShareScope(BUCKET, "projects/", SharePermission.FULL),
                new ShareScope(BUCKET, "projects/alpha/", SharePermission.READ)));

        Optional<ShareChangeNotification> notification = service.describeChangeNotification(
                owner, new GrantedShare(wide, recipientRow, InvitationMail.NOT_DUE, null), before);

        assertThat(notification).isPresent();
        assertThat(notification.get().newPermission()).isEqualTo(SharePermission.READ);
        assertThat(notification.get().narrowerScopeSurvives()).isFalse();
    }

    /** Same false-positive shape, with the descendant strictly below the new level rather than
     *  merely equal to it — {@code projects/} drops to WRITE while {@code projects/alpha/} only
     *  ever held READ, so it was already giving the recipient less than {@code projects/} does now. */
    @Test
    void downgradingAWiderScopeWhileANarrowerOneBelowTheNewLevelDoesNotFlagPartialSurvival() {
        ConnectionShareEntity wide = share(BUCKET, "projects/", SharePermission.WRITE);
        ConnectionShareEntity narrow = share(BUCKET, "projects/alpha/", SharePermission.READ);
        ShareRecipientEntity recipientRow = new ShareRecipientEntity();
        recipientRow.setId(UUID.randomUUID());
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));
        givenSharesFor("recipient@test.com", wide, narrow);
        Grant before = new Grant(List.of(
                new ShareScope(BUCKET, "projects/", SharePermission.FULL),
                new ShareScope(BUCKET, "projects/alpha/", SharePermission.READ)));

        Optional<ShareChangeNotification> notification = service.describeChangeNotification(
                owner, new GrantedShare(wide, recipientRow, InvitationMail.NOT_DUE, null), before);

        assertThat(notification).isPresent();
        assertThat(notification.get().newPermission()).isEqualTo(SharePermission.WRITE);
        assertThat(notification.get().narrowerScopeSurvives()).isFalse();
    }

    /**
     * The ledger write must sit after the ownership check and after every validation.
     * Hoisted above them it becomes a probe endpoint — it writes a row and burns the per-owner
     * ceiling for a connection the caller does not own — and the existing 404/400 tests would all
     * still pass.
     */
    @Test
    void recordsNoLedgerRowWhenTheCallerDoesNotOwnTheConnection() {
        when(connectionRepository.findByIdAndUserId(CONNECTION_ID, owner.getId()))
                .thenReturn(Optional.empty());

        assertThatThrownBy(() -> service.share(owner, CONNECTION_ID, "r@test.com", BUCKET, null, SharePermission.READ))
                .isInstanceOf(ResponseStatusException.class);

        verify(shareRecipientService, never()).record(any(), any(), anyString());
    }

    @Test
    void recordsNoLedgerRowWhenAnArgumentIsRejected() {
        when(connectionRepository.findByIdAndUserId(CONNECTION_ID, owner.getId()))
                .thenReturn(Optional.of(connection(owner.getId())));

        // Self-share, blank bucket, over-long prefix and prefix-without-bucket all 400 after the
        // ownership check and before any write. A 400 must leave no trace.
        assertThatThrownBy(
                        () -> service.share(owner, CONNECTION_ID, owner.getEmail(), BUCKET, null, SharePermission.READ))
                .isInstanceOf(ResponseStatusException.class);
        assertThatThrownBy(() -> service.share(owner, CONNECTION_ID, "r@test.com", "   ", null, SharePermission.READ))
                .isInstanceOf(ResponseStatusException.class);
        assertThatThrownBy(
                        () -> service.share(owner, CONNECTION_ID, "r@test.com", null, "prefix", SharePermission.READ))
                .isInstanceOf(ResponseStatusException.class);

        verify(shareRecipientService, never()).record(any(), any(), anyString());
    }

    @Test
    void recordsTheLedgerRowWithTheNormalisedEmail() {
        when(connectionRepository.findByIdAndUserId(CONNECTION_ID, owner.getId()))
                .thenReturn(Optional.of(connection(owner.getId())));
        when(shareRepository.findByConnectionIdAndRecipientEmailAndBucketAndKeyPrefix(
                        any(), anyString(), anyString(), anyString()))
                .thenReturn(Optional.empty());
        when(shareRepository.saveAndFlush(any())).thenAnswer(i -> i.getArgument(0));

        service.share(owner, CONNECTION_ID, "Recipient@Test.com", BUCKET, null, SharePermission.READ);

        // A mixed-case ledger key would break the unique constraint's dedupe, the decline join and
        // every per-recipient ceiling at once.
        verify(shareRecipientService).record(owner.getId(), CONNECTION_ID, "recipient@test.com");
    }

    private static ShareInvitationEntity invitation(InvitationStatus status) {
        ShareInvitationEntity row = new ShareInvitationEntity();
        row.setConnectionId(CONNECTION_ID);
        row.setRecipientEmail("r@test.com");
        row.setStatus(status);
        return row;
    }

    /** A ledger row whose invitation mail has, or has not yet, reached the recipient. */
    private void givenRecipientRow(boolean mailed) {
        ShareRecipientEntity row = new ShareRecipientEntity();
        row.setId(UUID.randomUUID());
        row.setNotifiedAt(mailed ? Instant.now() : null);
        when(shareRecipientService.record(owner.getId(), CONNECTION_ID, "r@test.com"))
                .thenReturn(row);
    }

    /**
     * Sets up one grant to "r@test.com": whether the owner already shared something with them on
     * this connection, what the invitation upsert reports, the invitation it leaves behind, and
     * whether the invitation mail already reached them.
     */
    private GrantedShare grantWith(
            boolean alreadyShared, boolean invitationOpened, InvitationStatus statusAfter, boolean mailed) {
        givenOwnedConnection();
        givenRecipientRow(mailed);
        when(shareRepository.saveAndFlush(any())).thenAnswer(call -> call.getArgument(0));
        when(shareRepository.existsByConnectionIdAndOwnerUserIdAndRecipientEmail(
                        CONNECTION_ID, owner.getId(), "r@test.com"))
                .thenReturn(alreadyShared);
        when(shareInvitationService.grant(owner.getId(), CONNECTION_ID, "r@test.com"))
                .thenReturn(invitationOpened);
        when(shareInvitationService.find(CONNECTION_ID, "r@test.com")).thenReturn(Optional.of(invitation(statusAfter)));
        return service.share(owner, CONNECTION_ID, "r@test.com", BUCKET, "projects/beta", SharePermission.READ);
    }

    @Test
    void aFirstGrantMailsTheInvitation() {
        GrantedShare granted = grantWith(false, true, InvitationStatus.PENDING, false);

        verify(shareInvitationService).grant(owner.getId(), CONNECTION_ID, "r@test.com");
        assertThat(granted.invitationMail()).isEqualTo(InvitationMail.FIRST_INVITATION);
    }

    /**
     * Also what a grant that silently re-offered a declined, already-mailed invitation sees: the
     * upsert reports no insert, so it reads exactly like an ignored one. Resend mails a re-offer.
     */
    @Test
    void aSecondScopeOnAnInvitationAlreadyMailedStaysSilent() {
        assertThat(grantWith(true, false, InvitationStatus.PENDING, true).invitationMail())
                .isEqualTo(InvitationMail.NOT_DUE);
    }

    /** The owner removed every scope of an unanswered invitation, then shared again. */
    @Test
    void sharingAgainAfterRemovingEverythingIsARepeatCountedAsAResend() {
        assertThat(grantWith(false, false, InvitationStatus.PENDING, true).invitationMail())
                .isEqualTo(InvitationMail.REPEAT_INVITATION);
    }

    /**
     * The first mail failed or was held back; the next grant tries again, counted against the daily
     * resends, so an address the provider rejects cannot be retried without bound.
     */
    @Test
    void aGrantRetriesAnInvitationMailThatNeverArrivedUnderTheDailyLimit() {
        assertThat(grantWith(true, false, InvitationStatus.PENDING, false).invitationMail())
                .isEqualTo(InvitationMail.REPEAT_INVITATION);
    }

    @Test
    void aGrantToAnAcceptedPairStaysSilentEvenAfterRemovingEverything() {
        assertThat(grantWith(false, false, InvitationStatus.ACCEPTED, true).invitationMail())
                .isEqualTo(InvitationMail.NOT_DUE);
    }

    /** The per-pair ceiling refused the re-offer, so the invitation stays declined: no mail. */
    @Test
    void aDeclinedPairTheCeilingRefusedStaysSilent() {
        assertThat(grantWith(false, false, InvitationStatus.DECLINED, false).invitationMail())
                .isEqualTo(InvitationMail.NOT_DUE);
    }

    private ConnectionShareEntity givenShareToResend(boolean resendAllowed) {
        ConnectionShareEntity existing = share(BUCKET, "", SharePermission.READ);
        when(shareRepository.findByIdAndOwnerUserId(existing.getId(), owner.getId()))
                .thenReturn(Optional.of(existing));
        ShareRecipientEntity row = new ShareRecipientEntity();
        row.setId(UUID.randomUUID());
        when(shareRecipientService.find(CONNECTION_ID, "recipient@test.com")).thenReturn(row);
        when(shareRecipientService.resendLimitReached(row))
                .thenReturn(resendAllowed ? Optional.empty() : Optional.of(Instant.parse("2026-12-16T10:00:00Z")));
        return existing;
    }

    @Test
    void aResendReOffersTheInvitationFirst() {
        ConnectionShareEntity existing = givenShareToResend(true);

        service.prepareResend(owner, existing.getId());

        verify(shareInvitationService).reofferIfDeclined(CONNECTION_ID, "recipient@test.com");
    }

    /** Past the daily limit the owner is told, and a resend that will not send re-offers nothing. */
    @Test
    void aResendPastTheDailyLimitIsRefusedAndReOffersNothing() {
        ConnectionShareEntity existing = givenShareToResend(false);

        assertThatThrownBy(() -> service.prepareResend(owner, existing.getId()))
                .isInstanceOf(InvitationEmailLimitException.class)
                .extracting(e -> ((InvitationEmailLimitException) e).getResendAvailableAt())
                .isEqualTo(Instant.parse("2026-12-16T10:00:00Z"));
        verify(shareInvitationService, never()).reofferIfDeclined(any(), any());
    }

    /** Only a grant that was due the email, a repeat, says the daily limit held it back. */
    @Test
    void theInvitationEmailIsWithheldOnlyFromAGrantThatWasDueIt() {
        ShareRecipientEntity row = new ShareRecipientEntity();
        when(shareRecipientService.resendLimitReached(row))
                .thenReturn(Optional.of(Instant.parse("2026-12-16T10:00:00Z")));
        ConnectionShareEntity share = share(BUCKET, "", SharePermission.READ);

        assertThat(service.invitationEmailWithheld(
                        new GrantedShare(share, row, InvitationMail.REPEAT_INVITATION, null)))
                .isTrue();
        assertThat(service.invitationEmailWithheld(new GrantedShare(share, row, InvitationMail.NOT_DUE, null)))
                .isFalse();
    }

    @Test
    void anAcceptedShareReportsNoEmailLimit() {
        ShareRecipientEntity row = new ShareRecipientEntity();
        GrantedShare accepted =
                new GrantedShare(share(BUCKET, "", SharePermission.READ), row, InvitationMail.NOT_DUE, Instant.now());

        assertThat(service.invitationResendAvailableAt(accepted)).isEmpty();
        verify(shareRecipientService, never()).resendLimitReached(any());
    }
    // --- the share's History setting ---------------------------------------------------------------

    private ConnectionShareEntity regrant(
            ConnectionShareEntity existing, SharePermission level, HistoryAccess history) {
        givenOwnedConnection();
        givenScope(existing.getKeyPrefix(), existing);
        when(shareRepository.save(any())).thenAnswer(call -> call.getArgument(0));
        return service.share(
                        owner, CONNECTION_ID, "recipient@test.com", BUCKET, existing.getKeyPrefix(), level, history)
                .share();
    }

    @Test
    void aNewGrantWithoutAHistoryHasNone() {
        givenOwnedConnection();
        givenScope("projects/alpha/");
        when(shareRepository.saveAndFlush(any())).thenAnswer(call -> call.getArgument(0));

        ConnectionShareEntity saved = service.share(
                        owner, CONNECTION_ID, "recipient@test.com", BUCKET, "projects/alpha", SharePermission.FULL)
                .share();

        assertThat(saved.getHistoryAccess()).isEqualTo(HistoryAccess.NONE);
    }

    @Test
    void aNewGrantStoresTheHistoryAsked() {
        givenOwnedConnection();
        givenScope("projects/alpha/");
        when(shareRepository.saveAndFlush(any())).thenAnswer(call -> call.getArgument(0));

        ConnectionShareEntity saved = service.share(
                        owner,
                        CONNECTION_ID,
                        "recipient@test.com",
                        BUCKET,
                        "projects/alpha",
                        SharePermission.READ,
                        HistoryAccess.SEE)
                .share();

        assertThat(saved.getHistoryAccess()).isEqualTo(HistoryAccess.SEE);
    }

    @Test
    void aRegrantWithoutTheFieldKeepsNoHistory() {
        ConnectionShareEntity existing = share(BUCKET, "projects/alpha/", SharePermission.READ);

        assertThat(regrant(existing, SharePermission.FULL, null).getHistoryAccess())
                .isEqualTo(HistoryAccess.NONE);
    }

    @Test
    void aRegrantWithoutTheFieldKeepsTheHistorySet() {
        ConnectionShareEntity existing = share(BUCKET, "projects/alpha/", SharePermission.READ);
        existing.setHistoryAccess(HistoryAccess.SEE);

        assertThat(regrant(existing, SharePermission.WRITE, null).getHistoryAccess())
                .isEqualTo(HistoryAccess.SEE);
    }

    @Test
    void aRegrantToUploadOnlyDropsTheHistory() {
        ConnectionShareEntity existing = share(BUCKET, "projects/alpha/", SharePermission.READ);
        existing.setHistoryAccess(HistoryAccess.SEE);

        assertThat(regrant(existing, SharePermission.WRITE_ONLY, null).getHistoryAccess())
                .isEqualTo(HistoryAccess.NONE);
    }

    /** Converting a share the recipient added from a public link is an ordinary grant: it starts with no history. */
    @Test
    void aRegrantOverALinkAddedShareStartsWithNoHistory() {
        ConnectionShareEntity existing = share(BUCKET, "projects/alpha/", SharePermission.READ);
        existing.setPublicLinkId(UUID.randomUUID());
        existing.setHistoryAccess(HistoryAccess.SEE);

        ConnectionShareEntity saved = regrant(existing, SharePermission.READ, null);

        assertThat(saved.getHistoryAccess()).isEqualTo(HistoryAccess.NONE);
        assertThat(saved.getPublicLinkId()).isNull();
    }

    @Test
    void anUploadOnlyShareCannotBeGivenHistory() {
        givenOwnedConnection();

        assertStatus(
                HttpStatus.BAD_REQUEST,
                () -> service.share(
                        owner,
                        CONNECTION_ID,
                        "recipient@test.com",
                        BUCKET,
                        "drop/",
                        SharePermission.WRITE_ONLY,
                        HistoryAccess.SEE));
        verify(shareRepository, never()).saveAndFlush(any());
    }

    /** Purge is not offered until each one is recorded in the connection's activity log. */
    @Test
    void purgeIsRefusedBelowFullOnEveryWritePath() {
        givenOwnedConnection();
        ConnectionShareEntity existing = share(BUCKET, "", SharePermission.WRITE);
        when(shareRepository.findByIdAndOwnerUserId(existing.getId(), owner.getId()))
                .thenReturn(Optional.of(existing));

        assertStatus(
                HttpStatus.BAD_REQUEST,
                () -> service.share(
                        owner,
                        CONNECTION_ID,
                        "recipient@test.com",
                        BUCKET,
                        "",
                        SharePermission.WRITE,
                        HistoryAccess.PURGE));
        assertStatus(
                HttpStatus.BAD_REQUEST,
                () -> service.updatePermission(owner, existing.getId(), SharePermission.WRITE, HistoryAccess.PURGE));
        verify(shareRepository, never()).save(any());
    }

    @Test
    void anAzureShareIsGivenNoHistory() {
        S3ConnectionEntity azure = connection(owner.getId());
        azure.setConnector(Connector.AZURE);
        when(connectionRepository.findByIdAndUserId(CONNECTION_ID, owner.getId()))
                .thenReturn(Optional.of(azure));
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(azure));
        ConnectionShareEntity existing = share(BUCKET, "", SharePermission.READ);
        when(shareRepository.findByIdAndOwnerUserId(existing.getId(), owner.getId()))
                .thenReturn(Optional.of(existing));

        assertStatus(
                HttpStatus.BAD_REQUEST,
                () -> service.share(
                        owner,
                        CONNECTION_ID,
                        "recipient@test.com",
                        BUCKET,
                        "",
                        SharePermission.READ,
                        HistoryAccess.SEE));
        assertStatus(
                HttpStatus.BAD_REQUEST,
                () -> service.updatePermission(owner, existing.getId(), SharePermission.READ, HistoryAccess.SEE));
        verify(shareRepository, never()).save(any());
    }

    @Test
    void aFullShareTakesThePurgeChoiceAndTheOwnersActivityRecordsIt() {
        ConnectionShareEntity existing = share(BUCKET, "team/", SharePermission.FULL);
        when(shareRepository.findByIdAndOwnerUserId(existing.getId(), owner.getId()))
                .thenReturn(Optional.of(existing));
        when(shareRepository.save(any())).thenAnswer(i -> i.getArgument(0));

        service.updatePermission(owner, existing.getId(), SharePermission.FULL, HistoryAccess.PURGE);

        assertThat(existing.getHistoryAccess()).isEqualTo(HistoryAccess.PURGE);
        verify(activity)
                .recordShareHistoryChanged(
                        ConnectionActor.owner(CONNECTION_ID, owner.getId()),
                        existing.getRecipientEmail(),
                        BUCKET,
                        "team/",
                        HistoryAccess.PURGE);
    }

    @Test
    void anUpdateThatLeavesTheHistoryAloneRecordsNothing() {
        ConnectionShareEntity existing = share(BUCKET, "", SharePermission.READ);
        existing.setHistoryAccess(HistoryAccess.SEE);
        when(shareRepository.findByIdAndOwnerUserId(existing.getId(), owner.getId()))
                .thenReturn(Optional.of(existing));
        when(shareRepository.save(any())).thenAnswer(i -> i.getArgument(0));

        service.updatePermission(owner, existing.getId(), SharePermission.WRITE);

        verify(activity, never()).recordShareHistoryChanged(any(), any(), any(), any(), any());
    }

    @Test
    void anUpdateWithoutTheHistoryKeepsItClampedToTheNewLevel() {
        ConnectionShareEntity existing = share(BUCKET, "", SharePermission.FULL);
        existing.setHistoryAccess(HistoryAccess.PURGE);
        when(shareRepository.findByIdAndOwnerUserId(existing.getId(), owner.getId()))
                .thenReturn(Optional.of(existing));
        when(shareRepository.save(any())).thenAnswer(i -> i.getArgument(0));
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));

        service.updatePermission(owner, existing.getId(), SharePermission.WRITE);

        assertThat(existing.getHistoryAccess()).isEqualTo(HistoryAccess.SEE);
    }

    @Test
    void anUpdateSetsTheHistoryAsked() {
        ConnectionShareEntity existing = share(BUCKET, "", SharePermission.READ);
        when(shareRepository.findByIdAndOwnerUserId(existing.getId(), owner.getId()))
                .thenReturn(Optional.of(existing));
        when(shareRepository.save(any())).thenAnswer(i -> i.getArgument(0));

        service.updatePermission(owner, existing.getId(), SharePermission.READ, HistoryAccess.SEE);

        assertThat(existing.getHistoryAccess()).isEqualTo(HistoryAccess.SEE);
    }

    @Test
    void aRecipientsGrantCarriesTheSharesHistory() {
        ConnectionShareEntity seen = share(BUCKET, "team/", SharePermission.READ);
        seen.setHistoryAccess(HistoryAccess.SEE);
        givenSharesFor("recipient@test.com", seen);
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));

        Grant grant = service.resolveAccess(recipient, CONNECTION_ID).grant();

        assertThat(grant.historyAt(BUCKET, "team/a.txt")).isEqualTo(HistoryAccess.SEE);
    }

    /** A share added from a public link reads as no history whatever its row says. */
    @Test
    void aLinkAddedShareGrantsNoHistory() {
        ConnectionShareEntity added = share(BUCKET, "team/", SharePermission.READ);
        added.setPublicLinkId(UUID.randomUUID());
        added.setHistoryAccess(HistoryAccess.SEE);
        givenSharesFor("recipient@test.com", added);
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));

        Grant grant = service.resolveAccess(recipient, CONNECTION_ID).grant();

        assertThat(grant.historyAt(BUCKET, "team/a.txt")).isEqualTo(HistoryAccess.NONE);
    }

    @Test
    void aStoredPurgeGrantsPurge() {
        ConnectionShareEntity full = share(BUCKET, "", SharePermission.FULL);
        full.setHistoryAccess(HistoryAccess.PURGE);
        givenSharesFor("recipient@test.com", full);
        when(connectionRepository.findById(CONNECTION_ID)).thenReturn(Optional.of(connection(owner.getId())));

        Grant grant = service.resolveAccess(recipient, CONNECTION_ID).grant();

        assertThat(grant.historyAt(BUCKET, "a.txt")).isEqualTo(HistoryAccess.PURGE);
    }
}
