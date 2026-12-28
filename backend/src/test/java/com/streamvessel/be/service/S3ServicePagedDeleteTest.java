package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.service.model.PartialDeleteException;
import com.streamvessel.be.service.storage.DeleteFailure;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.Date;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * The paging loop's failure behaviour. The whole point of the paged variant is a count the caller
 * can report, and a run that dies on page 2 has already deleted page 1 irreversibly — so the count
 * has to leave with the exception rather than with the stack frame that held it.
 *
 * <p>The success paths run against a real backend in {@code S3ServicePagedDeleteIT}; a mid-run
 * backend failure is not reproducible there, which is what this class is for.
 */
class S3ServicePagedDeleteTest {

    private final StorageGateway gw = mock(StorageGateway.class);
    private final S3Service s3Service = new S3Service();

    @Test
    void aFailurePartwayThroughCarriesTheCountAlreadyDeleted() {
        when(gw.listPage(eq("b"), eq("bulk/"), isNull(), anyInt(), isNull()))
                .thenReturn(page(List.of("bulk/a", "bulk/b"), "page-2"));
        when(gw.listPage(eq("b"), eq("bulk/"), isNull(), anyInt(), eq("page-2")))
                .thenReturn(page(List.of("bulk/c"), null));
        doThrow(StorageException.service("AccessDenied", 403, "Access Denied", null))
                .when(gw)
                .deleteObjects("b", List.of("bulk/c"));

        assertThatThrownBy(() -> s3Service.deleteObjectsByPrefixPaged(gw, "b", "bulk/", 10_000, ignored -> {}))
                .isInstanceOf(PartialDeleteException.class)
                .satisfies(e -> {
                    assertThat(((PartialDeleteException) e).getDeleted()).isEqualTo(2);
                    assertThat(((PartialDeleteException) e).getStorageCause().getErrorCode())
                            .isEqualTo("AccessDenied");
                });
    }

    /**
     * Refused keys are not deletions. The run reached the backend and came back empty-handed, so
     * nothing is irreversible and there is still no partial delete to report.
     */
    @Test
    void aFailureAfterEveryKeySoFarWasRefusedStaysAPlainStorageError() {
        when(gw.listPage(eq("b"), eq("bulk/"), isNull(), anyInt(), isNull()))
                .thenReturn(page(List.of("bulk/a"), "page-2"));
        when(gw.deleteObjects("b", List.of("bulk/a")))
                .thenReturn(List.of(new DeleteFailure("bulk/a", "AccessDenied", "Access Denied")));
        when(gw.listPage(eq("b"), eq("bulk/"), isNull(), anyInt(), eq("page-2")))
                .thenThrow(StorageException.service("AccessDenied", 403, "Access Denied", null));

        assertThatThrownBy(() -> s3Service.deleteObjectsByPrefixPaged(gw, "b", "bulk/", 10_000, ignored -> {}))
                .isInstanceOf(StorageException.class)
                .isNotInstanceOf(PartialDeleteException.class);
    }

    /** Nothing was destroyed, so there is no count worth wrapping — the storage error says it all. */
    @Test
    void aFailureBeforeAnyBatchWentOutStaysAPlainStorageError() {
        when(gw.listPage(anyString(), anyString(), isNull(), anyInt(), any()))
                .thenThrow(StorageException.service("AccessDenied", 403, "Access Denied", null));

        assertThatThrownBy(() -> s3Service.deleteObjectsByPrefixPaged(gw, "b", "bulk/", 10_000, ignored -> {}))
                .isInstanceOf(StorageException.class)
                .isNotInstanceOf(PartialDeleteException.class);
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
