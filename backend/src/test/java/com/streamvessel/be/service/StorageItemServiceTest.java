package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.model.StorageItem;
import com.streamvessel.be.service.share.Grant;
import com.streamvessel.be.service.share.ShareScope;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.ScopedStorageGateway;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.time.Instant;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

/**
 * One key described in at most two requests, at the level a listing of its folder would stamp on
 * it. The share cases drive the real {@link ScopedStorageGateway}, so the level under test is the
 * one the enforcement path computes.
 */
class StorageItemServiceTest {

    private static final String BUCKET = "bucket";

    private final StorageItemService service = new StorageItemService();
    private final StorageGateway gateway = mock(StorageGateway.class);

    private static StorageException notFound() {
        return StorageException.service("NotFound", 404, "Not Found", null);
    }

    private static ObjectPage holding(String key) {
        return new ObjectPage(List.of(new S3ObjectBrief(BUCKET, key, 1L, new Date())), List.of(), null);
    }

    private static ObjectPage empty() {
        return new ObjectPage(List.of(), List.of(), null);
    }

    @Test
    void anObjectIsDescribedByItsHeadAloneWithItsLevel() {
        Map<String, Object> raw = new LinkedHashMap<>();
        raw.put("Content-Length", 12L);
        raw.put("ETag", "\"v1\"");
        raw.put("Content-Type", "text/markdown");
        raw.put("Last-Modified", Date.from(Instant.parse("2026-11-01T00:00:00Z")));
        when(gateway.getObjectMetadata(BUCKET, "docs/a.md")).thenReturn(new ObjectMeta(raw, Map.of(), null));
        when(gateway.permissionAt(BUCKET, "docs/a.md")).thenReturn(SharePermission.FULL);

        StorageItem item = service.describe(gateway, BUCKET, "docs/a.md");

        assertThat(item.exists()).isTrue();
        assertThat(item.folder()).isFalse();
        assertThat(item.size()).isEqualTo(12L);
        assertThat(item.etag()).isEqualTo("\"v1\"");
        assertThat(item.contentType()).isEqualTo("text/markdown");
        assertThat(item.lastModified()).isEqualTo(Instant.parse("2026-11-01T00:00:00Z"));
        assertThat(item.permission()).isEqualTo(SharePermission.FULL);
        verify(gateway, never()).listPage(anyString(), anyString(), anyString(), anyInt(), any());
    }

    @Test
    void aKeyWithNoObjectButKeysUnderItIsAFolderAtTheFoldersLevel() {
        when(gateway.getObjectMetadata(BUCKET, "docs/guide")).thenThrow(notFound());
        when(gateway.listPage(BUCKET, "docs/guide/", "/", 1, null)).thenReturn(holding("docs/guide/a.md"));
        when(gateway.permissionAt(BUCKET, "docs/guide/")).thenReturn(SharePermission.WRITE);

        StorageItem item = service.describe(gateway, BUCKET, "docs/guide");

        assertThat(item.exists()).isTrue();
        assertThat(item.folder()).isTrue();
        assertThat(item.size()).isNull();
        assertThat(item.etag()).isNull();
        assertThat(item.permission()).isEqualTo(SharePermission.WRITE);
    }

    /** "docs/" names the folder, so an object written at "docs" is not the answer. */
    @Test
    void aKeyEndingInASlashIsAskedOnlyAsAFolder() {
        when(gateway.getObjectMetadata(BUCKET, "docs")).thenReturn(new ObjectMeta(Map.of(), Map.of(), null));
        when(gateway.listPage(BUCKET, "docs/", "/", 1, null)).thenReturn(holding("docs/a.md"));
        when(gateway.permissionAt(BUCKET, "docs/")).thenReturn(SharePermission.FULL);

        StorageItem item = service.describe(gateway, BUCKET, "docs/");

        assertThat(item.folder()).isTrue();
        verify(gateway, never()).getObjectMetadata(anyString(), anyString());
    }

    @Test
    void aFolderHoldingOnlyFoldersIsAFolderToo() {
        when(gateway.getObjectMetadata(BUCKET, "docs")).thenThrow(notFound());
        when(gateway.listPage(BUCKET, "docs/", "/", 1, null))
                .thenReturn(new ObjectPage(List.of(), List.of("docs/sub/"), null));

        assertThat(service.describe(gateway, BUCKET, "docs").folder()).isTrue();
    }

    @Test
    void nothingThereIsAnAnswerWithTheLevelAWriteThereWouldHave() {
        when(gateway.getObjectMetadata(BUCKET, "docs/gone.md")).thenThrow(notFound());
        when(gateway.listPage(BUCKET, "docs/gone.md/", "/", 1, null)).thenReturn(empty());
        when(gateway.permissionAt(BUCKET, "docs/gone.md")).thenReturn(SharePermission.WRITE);

        StorageItem item = service.describe(gateway, BUCKET, "docs/gone.md");

        assertThat(item.exists()).isFalse();
        assertThat(item.folder()).isFalse();
        assertThat(item.permission()).isEqualTo(SharePermission.WRITE);
    }

    @Test
    void aFailureOtherThanNotFoundOrForbiddenIsTheProvidersAnswerNotAFolderProbe() {
        when(gateway.getObjectMetadata(BUCKET, "docs/a.md"))
                .thenThrow(StorageException.service("SlowDown", 503, "Slow Down", null));

        assertThatThrownBy(() -> service.describe(gateway, BUCKET, "docs/a.md")).isInstanceOf(StorageException.class);
        verify(gateway, never()).listPage(anyString(), anyString(), anyString(), anyInt(), any());
    }

    /** Under a policy granting ListBucket only beneath a prefix, S3 answers a HEAD on a folder
     *  written without its slash with 403: the probe still answers it as a folder. */
    @Test
    void aForbiddenHeadStillFindsAFolder() {
        when(gateway.getObjectMetadata(BUCKET, "docs"))
                .thenThrow(StorageException.service("AccessDenied", 403, "Access Denied", null));
        when(gateway.listPage(BUCKET, "docs/", "/", 1, null)).thenReturn(holding("docs/a.md"));

        assertThat(service.describe(gateway, BUCKET, "docs").folder()).isTrue();
    }

    /** Nothing under it, and the HEAD refused: missing and unreadable look the same, so the provider's
     *  refusal stands rather than a guess that nothing is there. */
    @Test
    void aForbiddenHeadWithNothingUnderItKeepsTheRefusal() {
        StorageException forbidden = StorageException.service("AccessDenied", 403, "Access Denied", null);
        when(gateway.getObjectMetadata(BUCKET, "docs/a.md")).thenThrow(forbidden);
        when(gateway.listPage(BUCKET, "docs/a.md/", "/", 1, null)).thenReturn(empty());

        assertThatThrownBy(() -> service.describe(gateway, BUCKET, "docs/a.md")).isSameAs(forbidden);
    }

    @Test
    void aBlankBucketOrKeyIsRefusedBeforeAnyStorageCall() {
        assertThatThrownBy(() -> service.describe(gateway, " ", "a.md")).isInstanceOf(ResponseStatusException.class);
        assertThatThrownBy(() -> service.describe(gateway, BUCKET, "/")).isInstanceOf(ResponseStatusException.class);
        verifyNoInteractions(gateway);
    }

    @Test
    void aShareRecipientGetsTheLevelTheirGrantHoldsThere() {
        StorageGateway owner = mock(StorageGateway.class);
        when(owner.permissionAt(anyString(), anyString())).thenReturn(SharePermission.FULL);
        when(owner.getObjectMetadata(BUCKET, "team/a.md")).thenReturn(new ObjectMeta(Map.of(), Map.of(), null));
        var recipient = new ScopedStorageGateway(
                owner, new Grant(List.of(new ShareScope(BUCKET, "team/", SharePermission.READ))));

        assertThat(service.describe(recipient, BUCKET, "team/a.md").permission())
                .isEqualTo(SharePermission.READ);
    }

    /** A folder that only leads toward a grant is browsable, and a listing stamps it null: so does this. */
    @Test
    void aFolderAboveAShareRecipientsGrantIsBrowseOnly() {
        StorageGateway owner = mock(StorageGateway.class);
        when(owner.permissionAt(anyString(), anyString())).thenReturn(SharePermission.FULL);
        var recipient = new ScopedStorageGateway(
                owner, new Grant(List.of(new ShareScope(BUCKET, "projects/team/", SharePermission.WRITE))));

        StorageItem item = service.describe(recipient, BUCKET, "projects");

        assertThat(item.folder()).isTrue();
        assertThat(item.permission()).isNull();
    }

    @Test
    void aKeyOutsideAShareRecipientsGrantIsRefusedNotReportedMissing() {
        StorageGateway owner = mock(StorageGateway.class);
        when(owner.permissionAt(anyString(), anyString())).thenReturn(SharePermission.FULL);
        var recipient = new ScopedStorageGateway(
                owner, new Grant(List.of(new ShareScope(BUCKET, "team/", SharePermission.READ))));

        assertThatThrownBy(() -> service.describe(recipient, BUCKET, "other/a.md"))
                .isInstanceOf(ScopeDeniedException.class);
    }

    /** "a//" is a prefix of its own: only the one slash that marks a folder is dropped. */
    @Test
    void onlyOneTrailingSlashIsDropped() {
        when(gateway.listPage(BUCKET, "a//", "/", 1, null)).thenReturn(empty());

        assertThat(service.describe(gateway, BUCKET, "a//").exists()).isFalse();
        verify(gateway, never()).getObjectMetadata(anyString(), anyString());
    }

    /** The grant root written without its slash: an object at the bare key is outside the grant and
     *  never reported, and the HEAD's refusal is the one rethrown when the listing is refused too. */
    @Test
    void anObjectBesideAShareRecipientsGrantRootIsNotReported() {
        StorageGateway owner = mock(StorageGateway.class);
        when(owner.permissionAt(anyString(), anyString())).thenReturn(SharePermission.FULL);
        when(owner.listPage(BUCKET, "a/b/", "/", 1, null)).thenReturn(empty());
        var recipient = new ScopedStorageGateway(
                owner, new Grant(List.of(new ShareScope(BUCKET, "a/b/", SharePermission.READ))));

        StorageItem item = service.describe(recipient, BUCKET, "a/b");

        assertThat(item.exists()).isFalse();
        verify(owner, never()).getObjectMetadata(anyString(), anyString());
    }
}
