package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.BucketSizeChunkDto;
import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;

/** The bounded, resumable chunk behind bucket-size measurement: {@link S3Service#measureBucketChunk}. */
class S3ServiceBucketSizeChunkTest {

    private static final String BUCKET = "bucket";

    private final StorageGateway gateway = mock(StorageGateway.class);

    private final S3Service s3Service = new S3Service();

    @Test
    void sumsTheSizesTheGatewayReturnsWithANullSizeCountedAsZero() {
        when(gateway.listPage(eq(BUCKET), eq(""), isNull(), anyInt(), isNull()))
                .thenReturn(new ObjectPage(
                        List.of(
                                new S3ObjectBrief(BUCKET, "a", 10L, null),
                                new S3ObjectBrief(BUCKET, "b", null, null),
                                new S3ObjectBrief(BUCKET, "c", 5L, null)),
                        List.of(),
                        null));

        BucketSizeChunkDto chunk = s3Service.measureBucketChunk(gateway, BUCKET, "", null);

        assertThat(chunk.bucket()).isEqualTo(BUCKET);
        assertThat(chunk.bytes()).isEqualTo(15L);
        assertThat(chunk.objects()).isEqualTo(3);
        assertThat(chunk.nextToken()).isNull();
        assertThat(chunk.restarted()).isFalse();
    }

    @Test
    void stopsAtTheChunkCeilingAndReturnsTheTokenToResumeFrom() {
        when(gateway.listPage(any(), any(), any(), anyInt(), any())).thenReturn(pageOfSize(1000, "still-more"));

        BucketSizeChunkDto chunk = s3Service.measureBucketChunk(gateway, BUCKET, "", null);

        assertThat(chunk.objects()).isEqualTo(S3Service.CHUNK_OBJECTS);
        assertThat(chunk.bytes()).isEqualTo((long) S3Service.CHUNK_OBJECTS);
        assertThat(chunk.nextToken()).isEqualTo("still-more");
    }

    /** However few objects a chunk counted, a null token from the gateway is the end of the listing. */
    @Test
    void aNullTokenEndsTheChunkHoweverFewObjectsItCounted() {
        when(gateway.listPage(eq(BUCKET), eq(""), isNull(), anyInt(), isNull()))
                .thenReturn(new ObjectPage(List.of(new S3ObjectBrief(BUCKET, "solo", 3L, null)), List.of(), null));

        BucketSizeChunkDto chunk = s3Service.measureBucketChunk(gateway, BUCKET, "", null);

        assertThat(chunk.objects()).isEqualTo(1);
        assertThat(chunk.nextToken()).isNull();
    }

    @Test
    void aRefusedContinuationTokenRestartsTheCountFromTheBeginning() {
        when(gateway.listPage(eq(BUCKET), eq(""), isNull(), anyInt(), eq("stale-token")))
                .thenThrow(StorageException.service("InvalidToken", 400, "The continuation token is invalid", null));
        when(gateway.listPage(eq(BUCKET), eq(""), isNull(), anyInt(), isNull()))
                .thenReturn(new ObjectPage(List.of(new S3ObjectBrief(BUCKET, "a", 4L, null)), List.of(), null));

        BucketSizeChunkDto chunk = s3Service.measureBucketChunk(gateway, BUCKET, "", "stale-token");

        assertThat(chunk.restarted()).isTrue();
        assertThat(chunk.bytes()).isEqualTo(4L);
        assertThat(chunk.objects()).isEqualTo(1);
        assertThat(chunk.nextToken()).isNull();
        verify(gateway).listPage(eq(BUCKET), eq(""), isNull(), anyInt(), eq("stale-token"));
        verify(gateway, times(1)).listPage(eq(BUCKET), eq(""), isNull(), anyInt(), isNull());
    }

    /** A restart that is refused again must not restart a second time — it propagates instead. */
    @Test
    void aRefusalOnTheRestartedCallPropagatesRatherThanRestartingAgain() {
        StorageException secondRefusal =
                StorageException.service("InvalidToken", 400, "The continuation token is invalid", null);
        when(gateway.listPage(eq(BUCKET), eq(""), isNull(), anyInt(), eq("stale-token")))
                .thenThrow(StorageException.service("InvalidToken", 400, "The continuation token is invalid", null));
        when(gateway.listPage(eq(BUCKET), eq(""), isNull(), anyInt(), isNull())).thenThrow(secondRefusal);

        assertThat(catchThrowable(() -> s3Service.measureBucketChunk(gateway, BUCKET, "", "stale-token")))
                .isSameAs(secondRefusal);
        verify(gateway, times(1)).listPage(eq(BUCKET), eq(""), isNull(), anyInt(), isNull());
    }

    /**
     * The restarted call's failure is mapped like any other, not left raw: nothing above this
     * service maps a {@code StorageException}, so an uncaught one answers 500 where the first
     * attempt's identical failure answers 403.
     */
    @Test
    void aFailureOnTheRestartedCallIsMappedLikeAnyOther() {
        when(gateway.listPage(eq(BUCKET), eq(""), isNull(), anyInt(), eq("stale-token")))
                .thenThrow(StorageException.service("InvalidToken", 400, "The continuation token is invalid", null));
        when(gateway.listPage(eq(BUCKET), eq(""), isNull(), anyInt(), isNull()))
                .thenThrow(StorageException.service("AccessDenied", 403, "denied", null));

        assertThatThrownBy(() -> s3Service.measureBucketChunk(gateway, BUCKET, "", "stale-token"))
                .isInstanceOf(MultipartUploadException.class)
                .hasMessageContaining("AccessDenied");
        verify(gateway, times(1)).listPage(eq(BUCKET), eq(""), isNull(), anyInt(), isNull());
    }

    /**
     * Half of the restart trigger is that a token was supplied. A refused-token error on a count
     * that started at the beginning has no position to have been refused, so restarting would
     * re-walk the same prefix and report `restarted` for a failure the caller never caused.
     */
    @Test
    void aRefusedTokenErrorWithNoTokenSuppliedDoesNotRestart() {
        StorageException refusal =
                StorageException.service("InvalidArgument", 400, "The continuation token is invalid", null);
        when(gateway.listPage(eq(BUCKET), eq(""), isNull(), anyInt(), isNull())).thenThrow(refusal);

        assertThat(catchThrowable(() -> s3Service.measureBucketChunk(gateway, BUCKET, "", null)))
                .isSameAs(refusal);
        verify(gateway, times(1)).listPage(eq(BUCKET), eq(""), isNull(), anyInt(), isNull());
    }

    /** A server error is not a refused token: it must propagate as-is and never trigger a restart. */
    @Test
    void aServerErrorPropagatesUnchangedAndNeverRestarts() {
        StorageException serverError = StorageException.service("InternalError", 500, "internal error", null);
        when(gateway.listPage(eq(BUCKET), eq(""), isNull(), anyInt(), eq("some-token")))
                .thenThrow(serverError);

        assertThat(catchThrowable(() -> s3Service.measureBucketChunk(gateway, BUCKET, "", "some-token")))
                .isSameAs(serverError);
        verify(gateway, times(1)).listPage(eq(BUCKET), eq(""), isNull(), anyInt(), eq("some-token"));
    }

    @Test
    void aForbiddenResponseMapsThroughTheMaintenanceFailureMapping() {
        when(gateway.listPage(eq(BUCKET), eq(""), isNull(), anyInt(), isNull()))
                .thenThrow(StorageException.service("AccessDenied", 403, "Access Denied", null));

        assertThatThrownBy(() -> s3Service.measureBucketChunk(gateway, BUCKET, "", null))
                .isInstanceOfSatisfying(MultipartUploadException.class, e -> {
                    assertThat(e.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
                    assertThat(e.getS3ErrorCode()).isEqualTo("AccessDenied");
                });
    }

    private static ObjectPage pageOfSize(int count, String token) {
        List<S3ObjectBrief> objects = new ArrayList<>();
        for (int i = 0; i < count; i++) {
            objects.add(new S3ObjectBrief(BUCKET, "k" + i, 1L, null));
        }
        return new ObjectPage(objects, List.of(), token);
    }
}
