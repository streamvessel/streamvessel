package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.junit.jupiter.api.Test;

/** The one paged walk behind delete_prefix, find_objects and stat_prefix. */
class PrefixScanTest {

    private final StorageGateway gateway = mock(StorageGateway.class);

    @Test
    void aWalkVisitsEveryPageUntilTheListingIsExhausted() {
        when(gateway.listPage(eq("bucket"), eq("logs/"), isNull(), anyInt(), any()))
                .thenReturn(page("t1", "logs/a", "logs/b"), page(null, "logs/c"));
        List<String> seen = new ArrayList<>();

        PrefixScan.Result result = PrefixScan.scan(gateway, "bucket", "logs/", 100, objects -> {
            objects.forEach(o -> seen.add(o.getKey()));
            return true;
        });

        assertThat(seen).containsExactly("logs/a", "logs/b", "logs/c");
        assertThat(result).isEqualTo(new PrefixScan.Result(3, false));
        verify(gateway).listPage("bucket", "logs/", null, 98, "t1");
    }

    /**
     * {@code scan} takes no delimiter, and that is the point: a "/" there would roll nested keys
     * into common prefixes, which the visitor never sees, so a deep prefix would scan as empty.
     */
    @Test
    void theWalkIsFlat() {
        when(gateway.listPage(any(), any(), any(), anyInt(), any())).thenReturn(page(null, "a"));

        PrefixScan.scan(gateway, "bucket", "", 100, objects -> true);

        verify(gateway).listPage("bucket", "", null, 100, null);
    }

    @Test
    void aLevelWalkListsOneLevelAndCountsItsSubFolders() {
        when(gateway.listPage(eq("bucket"), eq("in/"), eq("/"), anyInt(), any()))
                .thenReturn(new ObjectPage(
                        List.of(new S3ObjectBrief("bucket", "in/a", 1L, null)), List.of("in/x/", "in/y/"), "t1"));
        List<String> seen = new ArrayList<>();

        PrefixScan.Result result = PrefixScan.scanOneLevel(gateway, "bucket", "in/", 3, objects -> {
            objects.forEach(o -> seen.add(o.getKey()));
            return true;
        });

        assertThat(seen).containsExactly("in/a");
        // One file and two sub-folders spend the ceiling of 3, so the level is reported unfinished.
        assertThat(result).isEqualTo(new PrefixScan.Result(3, true));
        verify(gateway).listPage("bucket", "in/", "/", 3, null);
    }

    @Test
    void theCeilingEndsTheWalkAndReportsThatKeysRemain() {
        when(gateway.listPage(any(), any(), any(), anyInt(), any())).thenReturn(page("t1", "a", "b"));

        PrefixScan.Result result = PrefixScan.scan(gateway, "bucket", "", 2, objects -> true);

        assertThat(result).isEqualTo(new PrefixScan.Result(2, true));
        verify(gateway, times(1)).listPage(any(), any(), any(), anyInt(), any());
    }

    /** Asking for a full page when three keys of budget remain would overshoot the ceiling. */
    @Test
    void aPageIsNeverAskedForMoreKeysThanTheCeilingHasLeft() {
        when(gateway.listPage(any(), any(), any(), anyInt(), any())).thenReturn(page("t1", "a", "b"), page(null, "c"));

        PrefixScan.scan(gateway, "bucket", "", 3, objects -> true);

        verify(gateway).listPage("bucket", "", null, 3, null);
        verify(gateway).listPage("bucket", "", null, 1, "t1");
    }

    @Test
    void aVisitorThatStopsWithPagesLeftLeavesTheWalkTruncated() {
        when(gateway.listPage(any(), any(), any(), anyInt(), any())).thenReturn(page("t1", "a", "b"));

        PrefixScan.Result result = PrefixScan.scan(gateway, "bucket", "", 100, objects -> false);

        assertThat(result).isEqualTo(new PrefixScan.Result(2, true));
        verify(gateway, times(1)).listPage(any(), any(), any(), anyInt(), any());
    }

    /** Stopping on the last page is not truncation: there was nothing left to look at. */
    @Test
    void aVisitorThatStopsOnTheFinalPageLeavesTheWalkComplete() {
        when(gateway.listPage(any(), any(), any(), anyInt(), any())).thenReturn(page(null, "a", "b"));

        PrefixScan.Result result = PrefixScan.scan(gateway, "bucket", "", 100, objects -> false);

        assertThat(result).isEqualTo(new PrefixScan.Result(2, false));
    }

    /**
     * A ceiling of zero examines nothing, and saying so is not pedantry: it is the answer
     * delete_prefix gives when its whole budget was already spent, and "not truncated" there would
     * report a prefix as emptied.
     */
    @Test
    void aCeilingOfZeroLooksAtNothingAndSaysKeysRemain() {
        PrefixScan.Result result = PrefixScan.scan(gateway, "bucket", "", 0, objects -> true);

        assertThat(result).isEqualTo(new PrefixScan.Result(0, true));
        verify(gateway, never()).listPage(any(), any(), any(), anyInt(), any());
    }

    /**
     * A page may come back empty while still carrying a continuation token, and a backend that
     * repeats one never runs out. Spending the ceiling only on keys returned would leave the walk
     * looping on a request thread nothing can reclaim.
     */
    @Test
    void aBackendThatReturnsEmptyPagesForEverIsStillBounded() {
        when(gateway.listPage(any(), any(), any(), anyInt(), any())).thenReturn(page("same-token-every-time"));

        PrefixScan.Result result = PrefixScan.scan(gateway, "bucket", "", 10_000, objects -> true);

        assertThat(result).isEqualTo(new PrefixScan.Result(0, true));
        verify(gateway, times(20)).listPage(any(), any(), any(), anyInt(), any());
    }

    /** The request ceiling must not cut a walk that is making progress a page at a time. */
    @Test
    void aWalkReturningShortPagesStillFinishesWithinTheRequestCeiling() {
        when(gateway.listPage(any(), any(), any(), anyInt(), any()))
                .thenReturn(page("t1", "a"), page("t2", "b"), page(null, "c"));

        PrefixScan.Result result = PrefixScan.scan(gateway, "bucket", "", 100, objects -> true);

        assertThat(result).isEqualTo(new PrefixScan.Result(3, false));
    }

    // --- scanFrom / Chunk -------------------------------------------------------

    @Test
    void scanFromPassesTheStartTokenToTheFirstCall() {
        when(gateway.listPage(eq("bucket"), eq("logs/"), isNull(), anyInt(), eq("resume-token")))
                .thenReturn(page(null, "logs/a"));

        PrefixScan.scanFrom(gateway, "bucket", "logs/", 100, "resume-token", objects -> true);

        verify(gateway).listPage("bucket", "logs/", null, 100, "resume-token");
    }

    @Test
    void scanFromPassesNullToTheFirstCallWhenNoStartTokenIsGiven() {
        when(gateway.listPage(any(), any(), any(), anyInt(), any())).thenReturn(page(null, "a"));

        PrefixScan.scanFrom(gateway, "bucket", "", 100, null, objects -> true);

        verify(gateway).listPage("bucket", "", null, 100, null);
    }

    @Test
    void chunkNextTokenIsNullWhenTheListingEnded() {
        when(gateway.listPage(any(), any(), any(), anyInt(), any())).thenReturn(page(null, "a", "b"));

        PrefixScan.Chunk chunk = PrefixScan.scanFrom(gateway, "bucket", "", 100, null, objects -> true);

        assertThat(chunk).isEqualTo(new PrefixScan.Chunk(2, null));
    }

    @Test
    void chunkNextTokenIsWhereTheWalkStoppedShortOfTheListingsEnd() {
        when(gateway.listPage(any(), any(), any(), anyInt(), any())).thenReturn(page("t1", "a", "b"));

        PrefixScan.Chunk chunk = PrefixScan.scanFrom(gateway, "bucket", "", 2, null, objects -> true);

        assertThat(chunk).isEqualTo(new PrefixScan.Chunk(2, "t1"));
    }

    /**
     * A backend that repeats a token forever must still stop at the request ceiling, and the token
     * it hands back is exactly what tells the caller to continue rather than that it finished.
     */
    @Test
    void aBackendThatReturnsEmptyPagesForEverIsStillBoundedAndReportsTheToken() {
        when(gateway.listPage(any(), any(), any(), anyInt(), any())).thenReturn(page("same-token-every-time"));

        PrefixScan.Chunk chunk = PrefixScan.scanFrom(gateway, "bucket", "", 10_000, null, objects -> true);

        assertThat(chunk).isEqualTo(new PrefixScan.Chunk(0, "same-token-every-time"));
        verify(gateway, times(20)).listPage(any(), any(), any(), anyInt(), any());
    }

    private static ObjectPage page(String continuationToken, String... keys) {
        return new ObjectPage(
                Arrays.stream(keys)
                        .map(key -> new S3ObjectBrief("bucket", key, 1L, null))
                        .toList(),
                List.of(),
                continuationToken);
    }
}
