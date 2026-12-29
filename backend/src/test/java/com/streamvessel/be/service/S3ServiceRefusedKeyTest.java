package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.FolderDeletePageDto;
import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.service.model.DeleteResult;
import com.streamvessel.be.service.storage.BulkDeleteResponse;
import com.streamvessel.be.service.storage.DeleteFailure;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.Date;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/**
 * Keys a bulk delete refused. The backend answers 200 and names them in the body, so neither
 * delete-by-prefix variant learns about them by failing — each has to look, and each surfaces
 * them in the only shape its caller can receive.
 */
class S3ServiceRefusedKeyTest {

    private final StorageGateway gw = mock(StorageGateway.class);
    private final S3Service s3Service = new S3Service();

    private static final DeleteFailure LOCKED = new DeleteFailure("bulk/locked.txt", "AccessDenied", "Access Denied");

    @Test
    void deleteByPrefixFailsRatherThanAnsweringOkForObjectsThatSurvived() {
        when(gw.listKeys("b", "bulk/")).thenReturn(List.of("bulk/a.txt", "bulk/locked.txt"));
        when(gw.deleteObjects("b", List.of("bulk/a.txt", "bulk/locked.txt"))).thenReturn(List.of(LOCKED));

        assertThatThrownBy(() -> s3Service.deleteObjectsByPrefix(gw, "b", "bulk/"))
                .isInstanceOf(ResponseStatusException.class)
                // The status is this half's whole external contract — the message is the detail.
                .satisfies(e -> {
                    assertThat(((ResponseStatusException) e).getStatusCode()).isEqualTo(HttpStatus.BAD_GATEWAY);
                    assertThat(((ResponseStatusException) e).getReason())
                            .contains("bulk/locked.txt")
                            .contains("AccessDenied");
                });
    }

    /** Under-reporting the count would read as a stray failure rather than a wholesale refusal. */
    @Test
    void deleteByPrefixCountsEveryRefusedKeyNotJustTheOneItNames() {
        when(gw.listKeys("b", "bulk/")).thenReturn(List.of("a", "b", "c"));
        when(gw.deleteObjects("b", List.of("a", "b", "c")))
                .thenReturn(List.of(
                        LOCKED,
                        new DeleteFailure("bulk/held.txt", "AccessDenied", "Access Denied"),
                        new DeleteFailure("bulk/kept.txt", "AccessDenied", "Access Denied")));

        assertThatThrownBy(() -> s3Service.deleteObjectsByPrefix(gw, "b", "bulk/"))
                .hasMessageContaining("3 object(s)");
    }

    @Test
    void deleteByPrefixStaysSilentWhenTheBackendTookEveryKey() {
        when(gw.listKeys("b", "bulk/")).thenReturn(List.of("bulk/a.txt"));
        when(gw.deleteObjects("b", List.of("bulk/a.txt"))).thenReturn(List.of());

        assertThatCode(() -> s3Service.deleteObjectsByPrefix(gw, "b", "bulk/")).doesNotThrowAnyException();
    }

    @Test
    void aFolderDeletePageCountsOnlyWhatTheBackendTookAndNamesTheRest() {
        when(gw.listPageAfter("b", "bulk/", S3Service.MAX_PAGE_SIZE, null))
                .thenReturn(page(List.of("bulk/a.txt", "bulk/locked.txt"), "more"));
        when(gw.bulkDelete("b", List.of("bulk/a.txt", "bulk/locked.txt")))
                .thenReturn(new BulkDeleteResponse(List.of("bulk/a.txt"), List.of(LOCKED)));

        FolderDeletePageDto result = s3Service.deleteFolderPage(gw, "b", "bulk/", null);

        assertThat(result.deleted()).isEqualTo(1);
        assertThat(result.deletedKeys()).containsExactly("bulk/a.txt");
        assertThat(result.refused())
                .containsExactly(new FolderDeletePageDto.RefusedKey("bulk/locked.txt", "AccessDenied"));
        assertThat(result.nextContinuationToken()).isNotNull();
    }

    @Test
    void aKeyRefusedMidPageIsLeftOutOfTheDeletedKeysWhichKeepListingOrder() {
        when(gw.listPageAfter("b", "bulk/", S3Service.MAX_PAGE_SIZE, null))
                .thenReturn(page(List.of("bulk/a.txt", "bulk/locked.txt", "bulk/z.txt"), null));
        when(gw.bulkDelete("b", List.of("bulk/a.txt", "bulk/locked.txt", "bulk/z.txt")))
                .thenReturn(new BulkDeleteResponse(List.of("bulk/z.txt", "bulk/a.txt"), List.of(LOCKED)));

        FolderDeletePageDto result = s3Service.deleteFolderPage(gw, "b", "bulk/", null);

        assertThat(result.deletedKeys()).containsExactly("bulk/a.txt", "bulk/z.txt");
        assertThat(result.deleted()).isEqualTo(2);
        assertThat(result.refused())
                .extracting(FolderDeletePageDto.RefusedKey::key)
                .containsExactly("bulk/locked.txt");
    }

    /** The backend may spell a refused key differently from the listing; the key still survived. */
    @Test
    void aRefusalNamingNoListedKeyStillKeepsThatKeyOutOfTheDeletedKeys() {
        when(gw.listPageAfter("b", "bulk/", S3Service.MAX_PAGE_SIZE, null))
                .thenReturn(page(List.of("bulk/a.txt", "bulk/a b.txt"), null));
        when(gw.bulkDelete("b", List.of("bulk/a.txt", "bulk/a b.txt")))
                .thenReturn(new BulkDeleteResponse(
                        List.of("bulk/a.txt"), List.of(new DeleteFailure("bulk/a%20b.txt", "AccessDenied", "no"))));

        FolderDeletePageDto result = s3Service.deleteFolderPage(gw, "b", "bulk/", null);

        assertThat(result.deletedKeys()).containsExactly("bulk/a.txt");
        assertThat(result.deleted()).isEqualTo(1);
        assertThat(result.refused())
                .containsExactly(new FolderDeletePageDto.RefusedKey("bulk/a%20b.txt", "AccessDenied"));
    }

    @Test
    void aBackendThatNamesNeitherDeletionsNorRefusalsTookTheWholePage() {
        when(gw.listPageAfter("b", "bulk/", S3Service.MAX_PAGE_SIZE, null))
                .thenReturn(page(List.of("bulk/a.txt", "bulk/b.txt"), null));
        when(gw.bulkDelete("b", List.of("bulk/a.txt", "bulk/b.txt")))
                .thenReturn(new BulkDeleteResponse(List.of(), List.of()));

        FolderDeletePageDto result = s3Service.deleteFolderPage(gw, "b", "bulk/", null);

        assertThat(result.deletedKeys()).containsExactly("bulk/a.txt", "bulk/b.txt");
        assertThat(result.deleted()).isEqualTo(2);
    }

    @Test
    void aBackendThatNamesOnlyRefusalsTookEveryOtherKey() {
        when(gw.listPageAfter("b", "bulk/", S3Service.MAX_PAGE_SIZE, null))
                .thenReturn(page(List.of("bulk/a.txt", "bulk/locked.txt", "bulk/z.txt"), null));
        when(gw.bulkDelete("b", List.of("bulk/a.txt", "bulk/locked.txt", "bulk/z.txt")))
                .thenReturn(new BulkDeleteResponse(List.of(), List.of(LOCKED)));

        FolderDeletePageDto result = s3Service.deleteFolderPage(gw, "b", "bulk/", null);

        assertThat(result.deletedKeys()).containsExactly("bulk/a.txt", "bulk/z.txt");
        assertThat(result.deleted()).isEqualTo(2);
        assertThat(result.refused())
                .extracting(FolderDeletePageDto.RefusedKey::key)
                .containsExactly("bulk/locked.txt");
    }

    @Test
    void theNextPageResumesAfterTheKeyThisOneEndedOn() {
        when(gw.listPageAfter("b", "bulk/", S3Service.MAX_PAGE_SIZE, null))
                .thenReturn(page(List.of("bulk/a+b.txt"), "more"));
        when(gw.listPageAfter("b", "bulk/", S3Service.MAX_PAGE_SIZE, "bulk/a+b.txt"))
                .thenReturn(page(List.of("bulk/z.txt"), null));
        when(gw.bulkDelete("b", List.of("bulk/a+b.txt")))
                .thenReturn(new BulkDeleteResponse(List.of("bulk/a+b.txt"), List.of()));
        when(gw.bulkDelete("b", List.of("bulk/z.txt")))
                .thenReturn(new BulkDeleteResponse(List.of("bulk/z.txt"), List.of()));

        String token = s3Service.deleteFolderPage(gw, "b", "bulk/", null).nextContinuationToken();
        FolderDeletePageDto last = s3Service.deleteFolderPage(gw, "b", "bulk/", token);

        assertThat(last.deleted()).isEqualTo(1);
        assertThat(last.deletedKeys()).containsExactly("bulk/z.txt");
        assertThat(last.nextContinuationToken()).isNull();
    }

    @Test
    void emptyFoldersArePagedAfterTheFiles() {
        when(gw.listPageAfter("b", "bulk/", S3Service.MAX_PAGE_SIZE, null))
                .thenReturn(page(List.of("bulk/a.txt"), null));
        when(gw.bulkDelete("b", List.of("bulk/a.txt")))
                .thenReturn(new BulkDeleteResponse(List.of("bulk/a.txt"), List.of()));
        when(gw.permissionAt("b", "bulk/")).thenReturn(SharePermission.FULL);
        when(gw.deleteEmptyFolders("b", "bulk/", null)).thenReturn("second");

        FolderDeletePageDto files = s3Service.deleteFolderPage(gw, "b", "bulk/", null);
        assertThat(files.deletedKeys()).containsExactly("bulk/a.txt");

        FolderDeletePageDto folders = s3Service.deleteFolderPage(gw, "b", "bulk/", files.nextContinuationToken());
        assertThat(folders.deleted()).isZero();
        assertThat(folders.nextContinuationToken()).isNull();
        verify(gw).deleteEmptyFolders("b", "bulk/", "second");
    }

    /** A share may reach below a moved folder without covering it. */
    @Test
    void onlyEmptiedFoldersTheCallerFullyHoldsAreRemoved() {
        when(gw.permissionAt("b", "a/")).thenReturn(null);
        when(gw.permissionAt("b", "a/mine/")).thenReturn(SharePermission.FULL);
        when(gw.deleteEmptiedFolders("b", List.of("a/mine/"))).thenReturn(List.of("a/mine/"));

        assertThat(s3Service.deleteEmptiedFolders(gw, "b", List.of("a/", "a/mine/")))
                .containsExactly("a/", "a/mine/");
    }

    /** Without its folder name the address would be the whole bucket's. */
    @Test
    void anEmptiedFolderMustBeNamedAsAFolder() {
        for (String notAFolder : List.of("", "/", "a", "//")) {
            assertThatThrownBy(() -> s3Service.deleteEmptiedFolders(gw, "b", List.of("a/", notAFolder)))
                    .isInstanceOf(ResponseStatusException.class);
        }
    }

    /** A provider that ignores StartAfter answers the same refused page forever. */
    @Test
    void aPageThatEndsWhereItStartedEndsTheWalk() {
        when(gw.listPageAfter(eq("b"), eq("bulk/"), anyInt(), any()))
                .thenReturn(page(List.of("bulk/locked.txt"), "more"));
        when(gw.bulkDelete("b", List.of("bulk/locked.txt")))
                .thenReturn(new BulkDeleteResponse(List.of(), List.of(LOCKED)));

        String token = s3Service.deleteFolderPage(gw, "b", "bulk/", null).nextContinuationToken();

        assertThat(s3Service.deleteFolderPage(gw, "b", "bulk/", token).nextContinuationToken())
                .isNull();
    }

    @Test
    void aBlankNextTokenFromTheProviderEndsTheWalk() {
        when(gw.listPageAfter("b", "bulk/", S3Service.MAX_PAGE_SIZE, null)).thenReturn(page(List.of("bulk/a"), ""));
        when(gw.bulkDelete("b", List.of("bulk/a"))).thenReturn(new BulkDeleteResponse(List.of("bulk/a"), List.of()));

        assertThat(s3Service.deleteFolderPage(gw, "b", "bulk/", null).nextContinuationToken())
                .isNull();
    }

    @Test
    void aTokenThisCallDidNotIssueIsA400() {
        assertThatThrownBy(() -> s3Service.deleteFolderPage(gw, "b", "bulk/", "not base64!"))
                .isInstanceOf(ResponseStatusException.class)
                .satisfies(e -> assertThat(((ResponseStatusException) e).getStatusCode())
                        .isEqualTo(HttpStatus.BAD_REQUEST));
    }

    /** The paged variant reports instead: its caller renders the count, so it can carry both. */
    @Test
    void thePagedVariantCountsOnlyWhatTheBackendTookAndKeepsTheRefusals() {
        when(gw.listPage(anyString(), anyString(), isNull(), anyInt(), isNull()))
                .thenReturn(page(List.of("bulk/a.txt", "bulk/locked.txt"), null));
        when(gw.deleteObjects("b", List.of("bulk/a.txt", "bulk/locked.txt"))).thenReturn(List.of(LOCKED));

        DeleteResult result = s3Service.deleteObjectsByPrefixPaged(gw, "b", "bulk/", 10_000, ignored -> {});

        assertThat(result.deleted()).isEqualTo(1);
        assertThat(result.failures()).containsExactly(LOCKED);
        assertThat(result.truncated()).isFalse();
    }

    /**
     * The ceiling counts attempts, not deletions. Counting deletions would let a prefix the backend
     * refuses wholesale walk every page looking for a key it is allowed to remove.
     */
    @Test
    void aBatchRefusedInFullStillSpendsItsShareOfTheCeiling() {
        when(gw.listPage(anyString(), anyString(), isNull(), anyInt(), isNull()))
                .thenReturn(page(List.of("bulk/a.txt", "bulk/b.txt"), "next-page"));
        when(gw.deleteObjects(anyString(), anyList()))
                .thenReturn(List.of(LOCKED, new DeleteFailure("bulk/b.txt", "AccessDenied", "no")));

        DeleteResult result = s3Service.deleteObjectsByPrefixPaged(gw, "b", "bulk/", 2, ignored -> {});

        assertThat(result.deleted()).isZero();
        assertThat(result.failures()).hasSize(2);
        assertThat(result.truncated()).isTrue();
    }

    private static ObjectPage page(List<String> keys, String nextToken) {
        return new ObjectPage(
                keys.stream()
                        .map(k -> new S3ObjectBrief("b", k, 1L, new Date()))
                        .toList(),
                List.of(),
                nextToken);
    }
}
