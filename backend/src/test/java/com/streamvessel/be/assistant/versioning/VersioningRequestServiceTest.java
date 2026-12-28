package com.streamvessel.be.assistant.versioning;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.assistant.versioning.dto.VersioningRequestBody;
import com.streamvessel.be.controller.dto.BucketVersioningDto;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.ConnectionShareEntity;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.storage.BucketVersioning;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.versioning.BucketVersioningService;
import com.streamvessel.be.service.versioning.BucketVersioningTurnedOn;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.support.TransactionOperations;

class VersioningRequestServiceTest {

    private static final UUID CONNECTION = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final Instant NOW = Instant.parse("2026-12-15T10:00:00Z");

    private final VersioningRequestRepository repository = mock(VersioningRequestRepository.class);
    private final ConnectionShareService shares = mock(ConnectionShareService.class);
    private final UserRepository users = mock(UserRepository.class);
    private final VersioningRequestMailer mailer = mock(VersioningRequestMailer.class);
    private final BucketVersioningService versioning = mock(BucketVersioningService.class);
    private final VersioningRequestService service = new VersioningRequestService(
            repository,
            shares,
            users,
            mailer,
            versioning,
            TransactionOperations.withoutTransaction(),
            Clock.fixed(NOW, ZoneOffset.UTC));
    private final User recipient = user(7L, "recipient@example.com");
    private final S3ConnectionEntity connection = new S3ConnectionEntity();

    @BeforeEach
    void setUp() {
        connection.setId(CONNECTION);
        connection.setUserId(42L);
        connection.setConnectionName("store");
        when(users.findById(42L)).thenReturn(Optional.of(user(42L, "owner@example.com")));
        when(repository.findFirstByRequesterUserIdAndConnectionIdAndBucketAndSentAtAfterOrderBySentAtDesc(
                        any(), any(), any(), any()))
                .thenReturn(Optional.empty());
        when(versioning.read(any(), any())).thenReturn(new BucketVersioningDto(BucketVersioning.NEVER_ON));
    }

    private static User user(Long id, String email) {
        User user = new User();
        user.setId(id);
        user.setEmail(email);
        return user;
    }

    private void sharedAs(SharePermission permission, UUID publicLinkId) {
        ConnectionShareEntity share = new ConnectionShareEntity();
        share.setBucket("photos");
        share.setPermission(permission);
        share.setPublicLinkId(publicLinkId);
        when(shares.resolveAccess(recipient, CONNECTION))
                .thenReturn(ConnectionAccess.asRecipient(connection, Grant.UNRESTRICTED, List.of(share)));
    }

    private VersioningRequestBody photos() {
        return new VersioningRequestBody(CONNECTION, "photos");
    }

    @Test
    void anInvitedWriterAsksAndTheOwnerIsMailed() {
        sharedAs(SharePermission.WRITE, null);

        assertThat(service.request(recipient, photos()).sentAt()).isEqualTo(NOW);
        verify(mailer).send("owner@example.com", "recipient@example.com", "store", "photos");
    }

    @Test
    void aReadOnlyRecipientCannotAsk() {
        sharedAs(SharePermission.READ, null);

        assertThatThrownBy(() -> service.request(recipient, photos()))
                .isInstanceOf(VersioningRequestNotOfferedException.class);
    }

    @Test
    void aShareFromAPublicLinkCannotAsk() {
        sharedAs(SharePermission.FULL, UUID.randomUUID());

        assertThatThrownBy(() -> service.request(recipient, photos()))
                .isInstanceOf(VersioningRequestNotOfferedException.class);
    }

    @Test
    void anOwnerWithNoEmailCannotBeAsked() {
        sharedAs(SharePermission.WRITE, null);
        when(users.findById(42L)).thenReturn(Optional.of(user(42L, null)));

        assertThatThrownBy(() -> service.request(recipient, photos()))
                .isInstanceOf(VersioningRequestNotOfferedException.class);
    }

    @Test
    void aRepeatWithinAWeekAnswersTheEarlierDateAndSendsNothing() {
        sharedAs(SharePermission.WRITE, null);
        VersioningRequest earlier = new VersioningRequest();
        earlier.setSentAt(NOW.minusSeconds(3600));
        when(repository.findFirstByRequesterUserIdAndConnectionIdAndBucketAndSentAtAfterOrderBySentAtDesc(
                        any(), any(), any(), any()))
                .thenReturn(Optional.of(earlier));

        assertThat(service.request(recipient, photos()).sentAt()).isEqualTo(earlier.getSentAt());
        verify(mailer, never()).send(anyString(), anyString(), anyString(), anyString());
        verify(repository, never()).save(any());
    }

    @Test
    void anOwnerIsAskedAtMostTwentyTimesADay() {
        sharedAs(SharePermission.WRITE, null);
        when(repository.countByOwnerUserIdAndSentAtAfter(42L, NOW.minus(VersioningRequestService.OWNER_WINDOW)))
                .thenReturn(20L);

        assertThatThrownBy(() -> service.request(recipient, photos()))
                .isInstanceOf(TooManyVersioningRequestsException.class);
    }

    @Test
    void turningVersioningOnAnswersTheOpenRequestsForThatBucket() {
        VersioningRequest photos = new VersioningRequest();
        photos.setConnectionId(CONNECTION);
        photos.setBucket("photos");
        VersioningRequest other = new VersioningRequest();
        other.setConnectionId(CONNECTION);
        other.setBucket("other");
        when(repository.findByOwnerUserIdAndDismissedAtIsNullOrderBySentAtDesc(42L))
                .thenReturn(List.of(photos, other));

        service.versioningTurnedOn(new BucketVersioningTurnedOn(42L, CONNECTION, "photos"));

        assertThat(photos.getDismissedAt()).isEqualTo(NOW);
        assertThat(other.getDismissedAt()).isNull();
    }

    @Test
    void aBucketThatDoesNotExistOrIsOutsideTheShareCannotBeAskedAbout() {
        sharedAs(SharePermission.WRITE, null);
        when(versioning.read(any(), any()))
                .thenThrow(StorageException.service("NoSuchBucket", 404, "The specified bucket does not exist", null));

        assertThatThrownBy(() -> service.request(recipient, photos()))
                .isInstanceOf(VersioningRequestNotOfferedException.class);
        verify(mailer, never()).send(anyString(), anyString(), anyString(), anyString());
    }

    @Test
    void aBucketWithVersioningOnNeedsNoRequest() {
        sharedAs(SharePermission.WRITE, null);
        when(versioning.read(any(), any())).thenReturn(new BucketVersioningDto(BucketVersioning.ON));

        assertThatThrownBy(() -> service.request(recipient, photos()))
                .isInstanceOf(VersioningRequestNotOfferedException.class);
    }

    @Test
    void aRecipientAsksAtMostFiveTimesADayOnOneConnection() {
        sharedAs(SharePermission.WRITE, null);
        when(repository.countByRequesterUserIdAndConnectionIdAndSentAtAfter(
                        7L, CONNECTION, NOW.minus(VersioningRequestService.OWNER_WINDOW)))
                .thenReturn(5L);

        assertThatThrownBy(() -> service.request(recipient, photos()))
                .isInstanceOf(TooManyVersioningRequestsException.class);
    }
}
