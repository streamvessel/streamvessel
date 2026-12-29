package com.streamvessel.be.service.share.upload;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.repository.ConnectionShareRepository;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.ConnectionShareEntity;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.ShareScope;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.web.server.ResponseStatusException;

class ShareUploadServiceTest {

    private static final Instant NOW = Instant.parse("2026-12-17T10:00:00Z");
    private static final String BUCKET = "b";

    private final ShareUploadRepository uploads = mock(ShareUploadRepository.class);
    private final ConnectionShareRepository shares = mock(ConnectionShareRepository.class);
    private final S3ConnectionRepository connections = mock(S3ConnectionRepository.class);
    private final S3ClientProvider clients = mock(S3ClientProvider.class);
    private final StorageGateway owners = mock(StorageGateway.class);
    private final ShareUploadService service =
            new ShareUploadService(uploads, shares, connections, clients, Clock.fixed(NOW, ZoneOffset.UTC));

    private final S3ConnectionEntity connection = new S3ConnectionEntity();
    private final ConnectionShareEntity uploadOnly = share("drop/", SharePermission.WRITE_ONLY);
    private final User owner = new User();

    @BeforeEach
    void setUp() {
        connection.setId(UUID.randomUUID());
        connection.setUserId(1L);
        owner.setId(1L);
        uploadOnly.setConnectionId(connection.getId());
        when(clients.getStorageGateway(any(S3ConnectionEntity.class), anyString()))
                .thenReturn(owners);
        when(uploads.findAllByShareIdAndBucketAndObjectKeyIn(any(), any(), anyCollection()))
                .thenReturn(List.of());
    }

    private static ConnectionShareEntity share(String prefix, SharePermission permission) {
        ConnectionShareEntity share = new ConnectionShareEntity();
        share.setId(UUID.randomUUID());
        share.setBucket(BUCKET);
        share.setKeyPrefix(prefix);
        share.setPermission(permission);
        return share;
    }

    private ConnectionAccess recipient(ConnectionShareEntity... held) {
        List<ShareScope> scopes = new ArrayList<>();
        for (ConnectionShareEntity share : held) {
            scopes.add(new ShareScope(share.getBucket(), share.getKeyPrefix(), share.getPermission()));
        }
        return ConnectionAccess.asRecipient(connection, new Grant(scopes), List.of(held));
    }

    private static ObjectMeta object(long size, Instant modified) {
        return new ObjectMeta(Map.of("Content-Length", size, "Last-Modified", Date.from(modified)), Map.of(), null);
    }

    private static ShareUpload waiting(ConnectionShareEntity share, String key, Instant signedAt) {
        ShareUpload row = new ShareUpload();
        row.setShareId(share.getId());
        row.setBucket(BUCKET);
        row.setObjectKey(key);
        row.setSignedAt(signedAt);
        row.setLinkExpiresAt(signedAt.plus(Duration.ofMinutes(60)));
        return row;
    }

    @Test
    void aSignedUploadOnlyLinkIsRecordedAsWaitingAndAskedToBeConfirmed() {
        var confirm = service.linksSigned(recipient(uploadOnly), BUCKET, List.of("drop/a.pdf"), 60);

        assertThat(confirm).containsExactly("drop/a.pdf");
        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<ShareUpload>> saved = ArgumentCaptor.forClass(List.class);
        verify(uploads).saveAll(saved.capture());
        ShareUpload row = saved.getValue().getFirst();
        assertThat(row.getShareId()).isEqualTo(uploadOnly.getId());
        assertThat(row.getSignedAt()).isEqualTo(NOW);
        assertThat(row.getLinkExpiresAt()).isEqualTo(NOW.plus(Duration.ofMinutes(60)));
        assertThat(row.getUploadedAt()).isNull();
    }

    @Test
    void nothingIsRecordedForTheOwner() {
        var confirm = service.linksSigned(ConnectionAccess.asOwner(connection), BUCKET, List.of("drop/a.pdf"), 60);

        assertThat(confirm).isEmpty();
        verify(uploads, never()).saveAll(any());
    }

    @Test
    void nothingIsRecordedWhereThePersonCanAlsoReadTheFolder() {
        var confirm = service.linksSigned(
                recipient(uploadOnly, share("drop/", SharePermission.READ)), BUCKET, List.of("drop/a.pdf"), 60);

        assertThat(confirm).isEmpty();
        verify(uploads, never()).saveAll(any());
    }

    @Test
    void nothingIsRecordedForAReadAndWriteShare() {
        var confirm = service.linksSigned(
                recipient(share("drop/", SharePermission.WRITE)), BUCKET, List.of("drop/a.pdf"), 60);

        assertThat(confirm).isEmpty();
    }

    @Test
    void aShareWithTooManyWaitingUploadsSignsWithoutRecording() {
        when(uploads.countByShareIdAndUploadedAtIsNull(uploadOnly.getId()))
                .thenReturn((long) ShareUploadService.MAX_WAITING_PER_SHARE);

        assertThat(service.linksSigned(recipient(uploadOnly), BUCKET, List.of("drop/a.pdf"), 60))
                .isEmpty();
        verify(uploads, never()).saveAll(any());
    }

    @Test
    void aConfirmedPutIsSettledWithTheSizeAndTimeTheOwnersStorageReports() {
        ShareUpload row = waiting(uploadOnly, "drop/a.pdf", NOW.minusSeconds(30));
        when(uploads.findAllByShareIdAndBucketAndObjectKeyIn(uploadOnly.getId(), BUCKET, List.of("drop/a.pdf")))
                .thenReturn(List.of(row));
        when(owners.getObjectMetadata(BUCKET, "drop/a.pdf")).thenReturn(object(42, NOW.minusSeconds(5)));

        service.confirmed(recipient(uploadOnly), BUCKET, List.of("drop/a.pdf"));

        assertThat(row.getSize()).isEqualTo(42L);
        assertThat(row.getUploadedAt()).isEqualTo(NOW.minusSeconds(5));
        verify(uploads).save(row);
    }

    @Test
    void aKeyThatWasNeverSignedCannotBeClaimed() {
        service.confirmed(recipient(uploadOnly), BUCKET, List.of("drop/owners-report.pdf"));

        verify(owners, never()).getObjectMetadata(any(), any());
        verify(uploads, never()).save(any());
    }

    @Test
    void anObjectOlderThanTheLinkIsNotTheUpload() {
        ShareUpload row = waiting(uploadOnly, "drop/a.pdf", NOW.minusSeconds(30));
        when(uploads.findAllByShareIdAndBucketAndObjectKeyIn(uploadOnly.getId(), BUCKET, List.of("drop/a.pdf")))
                .thenReturn(List.of(row));
        when(owners.getObjectMetadata(BUCKET, "drop/a.pdf")).thenReturn(object(42, NOW.minus(Duration.ofDays(1))));

        service.confirmed(recipient(uploadOnly), BUCKET, List.of("drop/a.pdf"));

        assertThat(row.getUploadedAt()).isNull();
        verify(uploads, never()).save(any());
        verify(uploads, never()).delete(any());
    }

    @Test
    void aCompletedMultipartUploadIsRecordedAtOnce() {
        when(owners.getObjectMetadata(BUCKET, "drop/big.iso")).thenReturn(object(7_000_000_000L, NOW));

        service.multipartCompleted(recipient(uploadOnly), BUCKET, "drop/big.iso");

        ArgumentCaptor<ShareUpload> saved = ArgumentCaptor.forClass(ShareUpload.class);
        verify(uploads).save(saved.capture());
        assertThat(saved.getValue().getShareId()).isEqualTo(uploadOnly.getId());
        assertThat(saved.getValue().getSize()).isEqualTo(7_000_000_000L);
        assertThat(saved.getValue().getUploadedAt()).isEqualTo(NOW);
    }

    @Test
    void aMultipartUploadIsRecordedEvenWhenItsSizeCannotBeRead() {
        when(owners.getObjectMetadata(any(), any())).thenThrow(new IllegalStateException("unreachable"));

        service.multipartCompleted(recipient(uploadOnly), BUCKET, "drop/big.iso");

        ArgumentCaptor<ShareUpload> saved = ArgumentCaptor.forClass(ShareUpload.class);
        verify(uploads).save(saved.capture());
        assertThat(saved.getValue().getSize()).isNull();
        assertThat(saved.getValue().getUploadedAt()).isEqualTo(NOW);
    }

    @Test
    void onlyTheOwnerReadsAShare() {
        User someoneElse = new User();
        someoneElse.setId(2L);
        when(shares.findByIdAndOwnerUserId(uploadOnly.getId(), 2L)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> service.uploadsFor(someoneElse, uploadOnly.getId()))
                .isInstanceOfSatisfying(
                        ResponseStatusException.class,
                        e -> assertThat(e.getStatusCode().value()).isEqualTo(404));
        verify(uploads, never()).findAllByShareIdAndUploadedAtIsNotNullOrderByUploadedAtDesc(any(), any());
    }

    @Test
    void theOwnersReadSettlesWhatWasNeverConfirmedAndDropsALinkThatWasNeverUsed() {
        when(shares.findByIdAndOwnerUserId(uploadOnly.getId(), 1L)).thenReturn(Optional.of(uploadOnly));
        when(connections.findByIdAndUserId(connection.getId(), 1L)).thenReturn(Optional.of(connection));
        ShareUpload arrived = waiting(uploadOnly, "drop/a.pdf", NOW.minus(Duration.ofMinutes(10)));
        ShareUpload unused = waiting(uploadOnly, "drop/never.pdf", NOW.minus(Duration.ofHours(3)));
        ShareUpload stillOpen = waiting(uploadOnly, "drop/later.pdf", NOW.minus(Duration.ofMinutes(1)));
        when(uploads.findAllByShareIdAndUploadedAtIsNullOrderBySignedAtDesc(eq(uploadOnly.getId()), any()))
                .thenReturn(List.of(arrived, unused, stillOpen));
        when(owners.getObjectMetadata(BUCKET, "drop/a.pdf")).thenReturn(object(9, NOW.minus(Duration.ofMinutes(9))));
        StorageException missing = StorageException.service("NoSuchKey", 404, "Not Found", null);
        when(owners.getObjectMetadata(BUCKET, "drop/never.pdf")).thenThrow(missing);
        when(owners.getObjectMetadata(BUCKET, "drop/later.pdf")).thenThrow(missing);
        when(uploads.findAllByShareIdAndUploadedAtIsNotNullOrderByUploadedAtDesc(eq(uploadOnly.getId()), any()))
                .thenReturn(List.of(arrived));

        var read = service.uploadsFor(owner, uploadOnly.getId());

        assertThat(arrived.getSize()).isEqualTo(9L);
        verify(uploads).save(arrived);
        verify(uploads).delete(unused);
        verify(uploads, never()).delete(stillOpen);
        assertThat(read.lastUploadAt()).isEqualTo(NOW.minus(Duration.ofMinutes(9)));
        assertThat(read.files()).containsExactly(arrived);
    }

    @Test
    void aFailedCheckLeavesTheUploadWaiting() {
        when(shares.findByIdAndOwnerUserId(uploadOnly.getId(), 1L)).thenReturn(Optional.of(uploadOnly));
        when(connections.findByIdAndUserId(connection.getId(), 1L)).thenReturn(Optional.of(connection));
        ShareUpload row = waiting(uploadOnly, "drop/a.pdf", NOW.minus(Duration.ofHours(3)));
        when(uploads.findAllByShareIdAndUploadedAtIsNullOrderBySignedAtDesc(eq(uploadOnly.getId()), any()))
                .thenReturn(List.of(row));
        when(owners.getObjectMetadata(BUCKET, "drop/a.pdf"))
                .thenThrow(StorageException.service("AccessDenied", 403, "Access Denied", null));

        service.uploadsFor(owner, uploadOnly.getId());

        verify(uploads, never()).delete(any());
        verify(uploads, never()).save(any());
    }

    @Test
    void theLastUploadIsReportedForUploadOnlySharesAlone() {
        ConnectionShareEntity readOnly = share("docs/", SharePermission.READ);
        when(uploads.findLastUploads(List.of(uploadOnly.getId()))).thenReturn(List.of(lastUpload(uploadOnly, NOW)));

        assertThat(service.lastUploads(List.of(uploadOnly, readOnly))).isEqualTo(Map.of(uploadOnly.getId(), NOW));
        assertThat(service.lastUploads(List.of(readOnly))).isEmpty();
    }

    private static ShareUploadRepository.LastUpload lastUpload(ConnectionShareEntity share, Instant at) {
        return new ShareUploadRepository.LastUpload() {
            @Override
            public UUID getShareId() {
                return share.getId();
            }

            @Override
            public Instant getLastUploadAt() {
                return at;
            }
        };
    }
}
