package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.repository.entity.HistoryAccess;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.model.ListMode;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.ShareScope;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.ScopedStorageGateway;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.Date;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * A listing has to answer "what may I do in the folder I just listed", not only "what may I do to
 * each row in it". Clients gate a folder's own actions — create, upload, paste — on that answer,
 * and the only row that used to carry it was a real zero-byte folder marker. Folders created
 * outside the app have none and a bucket root can never have one, so a share recipient landing at
 * the root had nothing to read and had to fall back to the connection's widest level — offering
 * actions that then 403.
 *
 * Companion to {@link com.streamvessel.be.service.storage.PermissionAgreementTest}, which pins
 * that a reported level matches what the gateway allows. This pins that the level for the listed
 * prefix is reported at all. Both drive the real {@link ScopedStorageGateway} rather than stubbing
 * {@code permissionAt}, so the level under test is the one the enforcement path computes.
 */
class S3ServiceListedPrefixPermissionTest {

    private static final String BUCKET = "shared-bucket";

    /** Stands in for a gateway holding the connection's own credentials — FULL everywhere, so the
     *  decorator narrows from something rather than from null. */
    private static StorageGateway unrestrictedDelegate() {
        StorageGateway delegate = mock(StorageGateway.class);
        when(delegate.permissionAt(anyString(), anyString())).thenReturn(SharePermission.FULL);
        when(delegate.historyAt(anyString(), anyString())).thenReturn(HistoryAccess.PURGE);
        return delegate;
    }

    private static ScopedStorageGateway grantedGateway(ShareScope scope, ObjectPage listing) {
        StorageGateway delegate = unrestrictedDelegate();
        when(delegate.listPage(anyString(), anyString(), any(), anyInt(), any()))
                .thenReturn(listing);
        return new ScopedStorageGateway(delegate, new Grant(List.of(scope)));
    }

    private static S3ObjectBrief rowFor(List<S3ObjectBrief> rows, String key) {
        List<S3ObjectBrief> matches =
                rows.stream().filter(r -> key.equals(r.getKey())).toList();
        assertThat(matches)
                .withFailMessage(
                        "expected exactly one row keyed '%s', got %s",
                        key, rows.stream().map(S3ObjectBrief::getKey).toList())
                .hasSize(1);
        return matches.getFirst();
    }

    /** The case the whole change exists for: no object can ever be keyed "", so a root listing
     *  carried no level at all. */
    @Test
    void aBucketRootReportsTheLevelTheCallerHoldsThere() {
        var gateway = grantedGateway(
                new ShareScope(BUCKET, "", SharePermission.READ),
                new ObjectPage(List.of(new S3ObjectBrief(BUCKET, "top.txt", 4L, new Date())), List.of("docs/"), null));

        List<S3ObjectBrief> rows = list(gateway, "", ListMode.CHILDREN);

        assertThat(rowFor(rows, "").getPermission()).isEqualTo(SharePermission.READ);
    }

    /** A folder created through the app already has a marker object of its own; the listing must
     *  not grow a second row for it. */
    @Test
    void aFolderWithARealMarkerIsNotDuplicated() {
        var marker = new S3ObjectBrief(BUCKET, "docs/", 0L, new Date());
        var gateway = grantedGateway(
                new ShareScope(BUCKET, "", SharePermission.WRITE),
                new ObjectPage(
                        List.of(marker, new S3ObjectBrief(BUCKET, "docs/a.txt", 4L, new Date())), List.of(), null));

        List<S3ObjectBrief> rows = list(gateway, "docs", ListMode.CHILDREN);

        S3ObjectBrief self = rowFor(rows, "docs/");
        assertThat(self.getPermission()).isEqualTo(SharePermission.WRITE);
        // The real object, not a synthetic stand-in that would blank its size and date.
        assertThat(self.getSize()).isEqualTo(0L);
        assertThat(self.getLastModified()).isNotNull();
    }

    /** A folder that exists only because objects live under it has no marker to stamp. */
    @Test
    void aFolderWithoutAMarkerStillReportsALevel() {
        var gateway = grantedGateway(
                new ShareScope(BUCKET, "docs", SharePermission.FULL),
                new ObjectPage(
                        List.of(new S3ObjectBrief(BUCKET, "docs/a.txt", 4L, new Date())), List.of("docs/sub/"), null));

        List<S3ObjectBrief> rows = list(gateway, "docs", ListMode.CHILDREN);

        assertThat(rowFor(rows, "docs/").getPermission()).isEqualTo(SharePermission.FULL);
    }

    /**
     * Browsing above a prefix share: the root is reachable but nothing may happen there. The row
     * has to be present and say null — that is a different answer from an absent row, which a
     * client can only read as "this backend does not tell me".
     */
    @Test
    void aFolderOnTheWayDownToAGrantReportsNothing() {
        StorageGateway delegate = unrestrictedDelegate();
        var gateway = new ScopedStorageGateway(
                delegate, new Grant(List.of(new ShareScope(BUCKET, "projects/alpha", SharePermission.READ))));

        List<S3ObjectBrief> rows = list(gateway, "", ListMode.CHILDREN);

        assertThat(rowFor(rows, "").getPermission()).isNull();
        assertThat(rowFor(rows, "projects/").getPermission()).isNull();
    }

    /** Folder-only and recursive listings do not gain the row. */
    @Test
    void theOtherTwoModesDoNotGainTheRow() {
        var scope = new ShareScope(BUCKET, "", SharePermission.FULL);
        var folders = grantedGateway(
                scope,
                new ObjectPage(
                        List.of(new S3ObjectBrief(BUCKET, "docs/a.txt", 4L, new Date())), List.of("docs/sub/"), null));
        var all = grantedGateway(
                scope,
                new ObjectPage(List.of(new S3ObjectBrief(BUCKET, "docs/a.txt", 4L, new Date())), List.of(), null));

        assertThat(list(folders, "docs", ListMode.FOLDERS))
                .extracting(S3ObjectBrief::getKey)
                .containsExactly("docs/sub/");
        assertThat(list(all, "docs/", ListMode.ALL))
                .extracting(S3ObjectBrief::getKey)
                .containsExactly("docs/a.txt");
    }

    private static List<S3ObjectBrief> list(StorageGateway gateway, String path, ListMode mode) {
        return new S3Service()
                .listPage(gateway, BUCKET, path, mode, S3Service.MAX_PAGE_SIZE, null)
                .items();
    }
}
