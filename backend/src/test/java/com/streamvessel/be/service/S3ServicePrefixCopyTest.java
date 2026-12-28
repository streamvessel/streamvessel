package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.service.model.PartialPrefixCopyException;
import com.streamvessel.be.service.model.PrefixCopy;
import com.streamvessel.be.service.model.PrefixCopyResult;
import com.streamvessel.be.service.storage.DeleteFailure;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.ScopeDeniedException;
import com.streamvessel.be.service.storage.ScopedStorageGateway;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;

/** The paged walk behind copy_prefix and move_prefix. */
class S3ServicePrefixCopyTest {

    private final StorageGateway gw = mock(StorageGateway.class);
    private final S3Service s3Service = new S3Service();

    private static final PrefixCopy COPY = new PrefixCopy("src", "logs/", "dst", "archive/", false);
    private static final PrefixCopy MOVE = new PrefixCopy("src", "logs/", "dst", "archive/", true);

    /** The layout below the source prefix is what makes this a folder copy rather than a flatten. */
    @Test
    void everyObjectKeepsItsPathBelowTheSourcePrefix() {
        onePageOf("logs/a.txt", "logs/2026/b.txt");

        PrefixCopyResult result = s3Service.copyObjectsByPrefixPaged(gw, COPY, 500, ignored -> {});

        assertThat(result.copied()).isEqualTo(2);
        verify(gw).copyObject("src", "logs/a.txt", "dst", "archive/a.txt");
        verify(gw).copyObject("src", "logs/2026/b.txt", "dst", "archive/2026/b.txt");
        verify(gw, never()).deleteObjects(anyString(), any());
    }

    /** The copy has to land before the source goes, or a failure loses the object outright. */
    @Test
    void aMoveDeletesEachPagesSourcesOnlyAfterTheirCopiesLanded() {
        onePageOf("logs/a.txt", "logs/b.txt");
        when(gw.deleteObjects(eq("src"), any())).thenReturn(List.of());

        PrefixCopyResult result = s3Service.copyObjectsByPrefixPaged(gw, MOVE, 500, ignored -> {});

        assertThat(result.copied()).isEqualTo(2);
        assertThat(result.undeleted()).isEmpty();
        // The order is the assertion: verifying the call alone passes just as well if the delete
        // runs first, which is the one arrangement that loses data.
        InOrder inOrder = inOrder(gw);
        inOrder.verify(gw).copyObject("src", "logs/b.txt", "dst", "archive/b.txt");
        inOrder.verify(gw).deleteObjects("src", List.of("logs/a.txt", "logs/b.txt"));
    }

    /** The page's sources go in one batch after every copy in it, so a failure part-way through
     *  removes nothing from that page — the objects are still where the caller left them. */
    @Test
    void aMoveDeletesNothingFromAPageWhoseCopiesDidNotAllLand() {
        onePageOf("logs/a.txt", "logs/b.txt");
        when(gw.copyObject("src", "logs/b.txt", "dst", "archive/b.txt"))
                .thenThrow(StorageException.service("AccessDenied", 403, "Access Denied", null));

        assertThatThrownBy(() -> s3Service.copyObjectsByPrefixPaged(gw, MOVE, 500, ignored -> {}))
                .isInstanceOfSatisfying(PartialPrefixCopyException.class, e -> {
                    assertThat(e.getCopied()).isEqualTo(1);
                    assertThat(e.getSourcesDeleted()).isZero();
                });

        verify(gw, never()).deleteObjects(anyString(), any());
    }

    /**
     * A share at WRITE copies happily and is refused at the first delete, which arrives after the
     * page's copies have landed. Letting it escape would report a bare permission error to a caller
     * whose folder had just been duplicated.
     */
    @Test
    void aScopeRefusalOnTheDeleteStillCarriesOutWhatWasAlreadyCopied() {
        onePageOf("logs/a.txt");
        when(gw.deleteObjects(eq("src"), any()))
                .thenThrow(new ScopeDeniedException(ScopedStorageGateway.Scoping.SHARE, "nope"));

        assertThatThrownBy(() -> s3Service.copyObjectsByPrefixPaged(gw, MOVE, 500, ignored -> {}))
                .isInstanceOfSatisfying(PartialPrefixCopyException.class, e -> {
                    assertThat(e.getCopied()).isEqualTo(1);
                    assertThat(e.getRunCause()).isInstanceOf(ScopeDeniedException.class);
                });
    }

    /** Copied but not removed: the object is in both places, which is not a loss but is half done. */
    @Test
    void aMoveReportsSourcesTheProviderWouldNotDelete() {
        onePageOf("logs/a.txt", "logs/locked.txt");
        when(gw.deleteObjects(eq("src"), any()))
                .thenReturn(List.of(new DeleteFailure("logs/locked.txt", "AccessDenied", "Access Denied")));

        PrefixCopyResult result = s3Service.copyObjectsByPrefixPaged(gw, MOVE, 500, ignored -> {});

        assertThat(result.copied()).isEqualTo(2);
        assertThat(result.undeleted()).extracting(DeleteFailure::key).containsExactly("logs/locked.txt");
    }

    @Test
    void reachingTheCeilingIsReportedAsTruncatedRatherThanAsAFinishedRun() {
        when(gw.listPage(eq("src"), eq("logs/"), any(), anyInt(), any()))
                .thenReturn(new ObjectPage(List.of(object("logs/a.txt")), List.of(), "more"));

        PrefixCopyResult result = s3Service.copyObjectsByPrefixPaged(gw, COPY, 1, ignored -> {});

        assertThat(result.copied()).isEqualTo(1);
        assertThat(result.truncated()).isTrue();
    }

    /**
     * Each copy is its own request, so a failure is a real error rather than one key the provider
     * singled out — and the count is the only recoverable fact about how far it got.
     */
    @Test
    void aFailurePartwayThroughCarriesOutHowManyWereAlreadyCopied() {
        onePageOf("logs/a.txt", "logs/b.txt");
        when(gw.copyObject("src", "logs/b.txt", "dst", "archive/b.txt"))
                .thenThrow(StorageException.service("AccessDenied", 403, "Access Denied", null));

        assertThatThrownBy(() -> s3Service.copyObjectsByPrefixPaged(gw, COPY, 500, ignored -> {}))
                .isInstanceOfSatisfying(
                        PartialPrefixCopyException.class,
                        e -> assertThat(e.getCopied()).isEqualTo(1));
    }

    /** Nothing copied is not a partial anything: the storage error already describes it. */
    @Test
    void aFailureBeforeTheFirstCopyRethrowsTheStorageError() {
        onePageOf("logs/a.txt");
        when(gw.copyObject(any(), any(), any(), any()))
                .thenThrow(StorageException.service("AccessDenied", 403, "Access Denied", null));

        assertThatThrownBy(() -> s3Service.copyObjectsByPrefixPaged(gw, COPY, 500, ignored -> {}))
                .isInstanceOf(StorageException.class);
    }

    /** Once per page, and the page's own size - the running total is the reporter's job. One page
     *  cannot tell a per-page emit from a per-object one, so this walks two. */
    @Test
    void progressIsReportedOncePerPageWithThatPagesCount() {
        when(gw.listPage(eq("src"), eq("logs/"), any(), anyInt(), any()))
                .thenReturn(new ObjectPage(List.of(object("logs/a.txt"), object("logs/b.txt")), List.of(), "more"))
                .thenReturn(new ObjectPage(List.of(object("logs/c.txt")), List.of(), null));
        List<Integer> reported = new ArrayList<>();

        s3Service.copyObjectsByPrefixPaged(gw, COPY, 500, reported::add);

        assertThat(reported).containsExactly(2, 1);
    }

    private void onePageOf(String... keys) {
        when(gw.listPage(eq("src"), eq("logs/"), any(), anyInt(), any()))
                .thenReturn(new ObjectPage(
                        List.of(keys).stream()
                                .map(S3ServicePrefixCopyTest::object)
                                .toList(),
                        List.of(),
                        null));
    }

    private static S3ObjectBrief object(String key) {
        return new S3ObjectBrief("src", key, 1L, null);
    }
}
