package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.BucketHistorySizeChunkDto;
import com.streamvessel.be.service.storage.ObjectVersion;
import com.streamvessel.be.service.storage.ObjectVersionPage;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/** The bounded, resumable walk behind a bucket's history size: {@link S3Service#measureBucketHistoryChunk}. */
class S3ServiceBucketHistorySizeChunkTest {

    private static final String BUCKET = "bucket";

    private final StorageGateway gateway = mock(StorageGateway.class);

    private final S3Service s3Service = new S3Service();

    @Test
    void countsOldVersionsAndDeleteMarkersButNotTheFilesAsTheyAreNow() {
        when(gateway.listVersionsPage(eq(BUCKET), eq(""), isNull(), anyInt(), isNull(), isNull()))
                .thenReturn(new ObjectVersionPage(
                        List.of(
                                version("a", true, 100L),
                                version("a", false, 40L),
                                version("a", false, null),
                                marker("b", true),
                                version("b", false, 7L),
                                marker("c", false),
                                version("c", true, 9L)),
                        List.of(),
                        null,
                        null));

        BucketHistorySizeChunkDto chunk = s3Service.measureBucketHistoryChunk(gateway, BUCKET, "", null, null);

        assertThat(chunk.noncurrentBytes()).isEqualTo(47L);
        assertThat(chunk.noncurrentVersions()).isEqualTo(3);
        assertThat(chunk.deleteMarkers()).isEqualTo(2);
        assertThat(chunk.entries()).isEqualTo(7);
        assertThat(chunk.nextKeyMarker()).isNull();
        assertThat(chunk.nextVersionIdMarker()).isNull();
    }

    @Test
    void followsBothMarkersPageByPageAndStopsAtTheCeilingWithThePositionToResumeFrom() {
        when(gateway.listVersionsPage(eq(BUCKET), eq("p/"), isNull(), eq(2), isNull(), isNull()))
                .thenReturn(page(2, "k1", "v1"));
        when(gateway.listVersionsPage(eq(BUCKET), eq("p/"), isNull(), eq(2), eq("k1"), eq("v1")))
                .thenReturn(page(2, "k2", "v2"));

        BucketHistorySizeChunkDto chunk = s3Service.measureBucketHistoryChunk(gateway, BUCKET, "p/", null, null, 2, 4);

        assertThat(chunk.entries()).isEqualTo(4);
        assertThat(chunk.noncurrentVersions()).isEqualTo(4);
        assertThat(chunk.nextKeyMarker()).isEqualTo("k2");
        assertThat(chunk.nextVersionIdMarker()).isEqualTo("v2");
    }

    @Test
    void resumesFromThePositionHandedIn() {
        when(gateway.listVersionsPage(eq(BUCKET), eq(""), isNull(), anyInt(), eq("k2"), eq("v2")))
                .thenReturn(page(1, null, null));

        BucketHistorySizeChunkDto chunk = s3Service.measureBucketHistoryChunk(gateway, BUCKET, "", "k2", "v2");

        assertThat(chunk.entries()).isEqualTo(1);
        assertThat(chunk.nextKeyMarker()).isNull();
    }

    /** The last page asked for asks only for what is left under the ceiling. */
    @Test
    void neverListsPastTheCeiling() {
        when(gateway.listVersionsPage(any(), any(), any(), anyInt(), any(), any()))
                .thenAnswer(call -> page(call.getArgument(3), "more", "more-v"));

        BucketHistorySizeChunkDto chunk = s3Service.measureBucketHistoryChunk(gateway, BUCKET, "", null, null, 3, 5);

        assertThat(chunk.entries()).isEqualTo(5);
        verify(gateway).listVersionsPage(BUCKET, "", null, 2, "more", "more-v");
    }

    /** On a share the gateway drops entries outside the grant: empty pages still end the chunk. */
    @Test
    void stopsAfterThePagesTheCeilingWouldFillEvenWhenTheyCountNothing() {
        int[] asked = {0};
        when(gateway.listVersionsPage(any(), any(), any(), anyInt(), any(), any()))
                .thenAnswer(call -> page(0, "more-" + ++asked[0], "v"));

        BucketHistorySizeChunkDto chunk = s3Service.measureBucketHistoryChunk(gateway, BUCKET, "", null, null, 3, 7);

        assertThat(chunk.entries()).isZero();
        assertThat(chunk.nextKeyMarker()).isEqualTo("more-3");
        verify(gateway, times(3)).listVersionsPage(any(), any(), any(), anyInt(), any(), any());
    }

    /** A provider whose markers never move would be walked for ever. */
    @Test
    void endsTheWalkWhenTheMarkersDoNotMove() {
        when(gateway.listVersionsPage(any(), any(), any(), anyInt(), eq("k"), eq("v")))
                .thenReturn(page(1, "k", "v"));

        BucketHistorySizeChunkDto chunk = s3Service.measureBucketHistoryChunk(gateway, BUCKET, "", "k", "v");

        assertThat(chunk.nextKeyMarker()).isNull();
        verify(gateway, times(1)).listVersionsPage(any(), any(), any(), anyInt(), any(), any());
    }

    @Test
    void aRefusalIsTheMaintenanceForbidden() {
        when(gateway.listVersionsPage(any(), any(), any(), anyInt(), any(), any()))
                .thenThrow(StorageException.service("AccessDenied", 403, "Access Denied", null));

        Throwable thrown = catchThrowable(() -> s3Service.measureBucketHistoryChunk(gateway, BUCKET, "", null, null));

        assertThat(thrown).isInstanceOf(ResponseStatusException.class);
        assertThat(((ResponseStatusException) thrown).getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
    }

    @Test
    void aProviderWithoutVersionListingsIsNotImplemented() {
        when(gateway.listVersionsPage(any(), any(), any(), anyInt(), any(), any()))
                .thenThrow(StorageException.service("NotImplemented", 501, "Not implemented", null));

        Throwable thrown = catchThrowable(() -> s3Service.measureBucketHistoryChunk(gateway, BUCKET, "", null, null));

        assertThat(((ResponseStatusException) thrown).getStatusCode()).isEqualTo(HttpStatus.NOT_IMPLEMENTED);
    }

    private static ObjectVersionPage page(int noncurrent, String nextKey, String nextVersion) {
        List<ObjectVersion> entries = new ArrayList<>();
        for (int i = 0; i < noncurrent; i++) {
            entries.add(version("k" + i, false, 1L));
        }
        return new ObjectVersionPage(entries, List.of(), nextKey, nextVersion);
    }

    private static ObjectVersion version(String key, boolean latest, Long size) {
        return new ObjectVersion(key, "v-" + key, latest, false, size, Instant.EPOCH, "e", "STANDARD");
    }

    private static ObjectVersion marker(String key, boolean latest) {
        return new ObjectVersion(key, "m-" + key, latest, true, null, Instant.EPOCH, null, null);
    }
}
