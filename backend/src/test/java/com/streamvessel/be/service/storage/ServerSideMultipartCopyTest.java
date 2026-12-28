package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class ServerSideMultipartCopyTest {

    private static final long GIB = 1024L * 1024 * 1024;
    private static final long SIZE = 6 * GIB + 7;

    private static ObjectMeta meta(long size) {
        return new ObjectMeta(
                Map.of("Content-Length", size, "Content-Type", "video/mp4", "ETag", "\"src-etag\""),
                Map.of("origin", "unit"),
                "STANDARD_IA");
    }

    @Test
    void everyByteIsCoveredOncePinnedToTheSourceRevision_andTheManifestIsInOrder() {
        StorageGateway gw = mock(StorageGateway.class);
        when(gw.createMultipartUpload(eq("b"), eq("dst.mp4"), any())).thenReturn("up-1");
        List<long[]> ranges = Collections.synchronizedList(new ArrayList<>());
        when(gw.uploadPartCopy(
                        eq("b"),
                        eq("dst.mp4"),
                        eq("up-1"),
                        anyInt(),
                        eq("b"),
                        eq("src.mp4"),
                        anyLong(),
                        anyLong(),
                        eq("\"src-etag\"")))
                .thenAnswer(inv -> {
                    ranges.add(new long[] {inv.<Long>getArgument(6), inv.<Long>getArgument(7)});
                    return "etag-" + inv.getArgument(3);
                });

        ServerSideMultipartCopy.copy(gw, "b", "src.mp4", "b", "dst.mp4", meta(SIZE));

        ranges.sort((a, b) -> Long.compare(a[0], b[0]));
        long expected = 0;
        for (long[] range : ranges) {
            assertThat(range[0]).isEqualTo(expected);
            expected = range[1] + 1;
        }
        assertThat(expected).isEqualTo(SIZE);

        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<MultipartPart>> manifest = ArgumentCaptor.forClass(List.class);
        verify(gw).completeMultipartUpload(eq("b"), eq("dst.mp4"), eq("up-1"), manifest.capture());
        assertThat(manifest.getValue()).extracting(MultipartPart::partNumber).isSorted();
        assertThat(manifest.getValue()).hasSize(ranges.size());
        verify(gw, never()).abortMultipartUpload(anyString(), anyString(), anyString());
    }

    /** A multipart upload starts bare; without these the copy would silently drop them. */
    @Test
    void theNewObjectCarriesTheSourcesHeadersMetadataAndClass() {
        StorageGateway gw = openedGateway();
        when(anyPartCopy(gw)).thenReturn("e");

        ServerSideMultipartCopy.copy(gw, "b", "src.mp4", "b", "dst.mp4", meta(SIZE));

        ArgumentCaptor<ObjectAttributes> attributes = ArgumentCaptor.forClass(ObjectAttributes.class);
        verify(gw).createMultipartUpload(eq("b"), eq("dst.mp4"), attributes.capture());
        assertThat(attributes.getValue().contentType()).isEqualTo("video/mp4");
        assertThat(attributes.getValue().userMetadata()).containsEntry("origin", "unit");
        assertThat(attributes.getValue().storageClass()).isEqualTo("STANDARD_IA");
    }

    @Test
    void aFailedPartAbortsTheUploadAfterTheOthersReturn_andNeverCompletes() {
        StorageGateway gw = openedGateway();
        AtomicInteger inFlight = new AtomicInteger();
        AtomicInteger inFlightAtAbort = new AtomicInteger(-1);
        StorageException refused = StorageException.service("PreconditionFailed", 412, "changed", null);
        when(anyPartCopy(gw)).thenAnswer(inv -> {
            inFlight.incrementAndGet();
            try {
                Thread.sleep(20);
                if (inv.<Integer>getArgument(3) == 3) {
                    throw refused;
                }
                return "e";
            } finally {
                inFlight.decrementAndGet();
            }
        });
        doAnswer(inv -> {
                    inFlightAtAbort.set(inFlight.get());
                    return null;
                })
                .when(gw)
                .abortMultipartUpload("b", "dst.mp4", "up-1");

        assertThatThrownBy(() -> ServerSideMultipartCopy.copy(gw, "b", "src.mp4", "b", "dst.mp4", meta(SIZE)))
                .isSameAs(refused);

        verify(gw).abortMultipartUpload("b", "dst.mp4", "up-1");
        assertThat(inFlightAtAbort.get()).isZero();
        verify(gw, never()).completeMultipartUpload(anyString(), anyString(), anyString(), any());
    }

    @Test
    void aFailedCompletionAbortsToo() {
        StorageGateway gw = openedGateway();
        when(anyPartCopy(gw)).thenReturn("e");
        StorageException failed = StorageException.service("InternalError", 500, "boom", null);
        doThrow(failed).when(gw).completeMultipartUpload(anyString(), anyString(), anyString(), any());

        assertThatThrownBy(() -> ServerSideMultipartCopy.copy(gw, "b", "src.mp4", "b", "dst.mp4", meta(SIZE)))
                .isSameAs(failed);

        verify(gw).abortMultipartUpload("b", "dst.mp4", "up-1");
    }

    @Test
    void partsGrowOnlyWhenTheObjectWouldNeedMoreThanTenThousand() {
        assertThat(ServerSideMultipartCopy.partSizeFor(6 * GIB))
                .isEqualTo(ServerSideMultipartCopy.PREFERRED_PART_BYTES);
        long fiveTib = 5L * 1024 * GIB;
        long partSize = ServerSideMultipartCopy.partSizeFor(fiveTib);
        assertThat(Math.ceilDiv(fiveTib, partSize)).isLessThanOrEqualTo(MultipartRules.MAX_PART_NUMBER);
    }

    /** Any part copy, whatever its range or pin. */
    private static String anyPartCopy(StorageGateway gw) {
        return gw.uploadPartCopy(
                anyString(),
                anyString(),
                anyString(),
                anyInt(),
                anyString(),
                anyString(),
                anyLong(),
                anyLong(),
                anyString());
    }

    /** A gateway whose multipart upload opens as "up-1". */
    private static StorageGateway openedGateway() {
        StorageGateway gw = mock(StorageGateway.class);
        when(gw.createMultipartUpload(anyString(), anyString(), any())).thenReturn("up-1");
        return gw;
    }
}
