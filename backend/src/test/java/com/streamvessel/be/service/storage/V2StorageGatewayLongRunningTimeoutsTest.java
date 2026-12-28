package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.service.S3ClientProvider;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.ArgumentMatchers;
import software.amazon.awssdk.awscore.AwsRequestOverrideConfiguration;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.CompleteMultipartUploadRequest;
import software.amazon.awssdk.services.s3.model.CompleteMultipartUploadResponse;
import software.amazon.awssdk.services.s3.model.CopyObjectRequest;
import software.amazon.awssdk.services.s3.model.CopyObjectResponse;
import software.amazon.awssdk.services.s3.model.CopyObjectResult;
import software.amazon.awssdk.services.s3.model.CopyPartResult;
import software.amazon.awssdk.services.s3.model.UploadPartCopyRequest;
import software.amazon.awssdk.services.s3.model.UploadPartCopyResponse;

/**
 * {@code copyObject}, {@code replaceObjectMetadata}'s self-copy, {@code completeMultipartUpload}
 * and {@code uploadPartCopy} carry a per-request override when the gateway was built with one, and
 * none at all when it was not — the worker's own client-level bound must govern these same
 * calls unmodified, since a wider per-request override here would let a stalled
 * write outlive the heartbeat.
 */
class V2StorageGatewayLongRunningTimeoutsTest {

    private static final String BUCKET = "bucket";
    private static final String KEY = "videos/big.mp4";
    private static final S3ClientProvider.ClientTimeouts LONG_RUNNING =
            new S3ClientProvider.ClientTimeouts(Duration.ofMinutes(10), Duration.ofMinutes(5));

    private final S3Client s3 = mock(S3Client.class);

    @Test
    void copyObject_carriesTheLongRunningOverrideWhenTheGatewayWasBuiltWithOne() {
        V2StorageGateway gateway = new V2StorageGateway(s3, bucket -> null, LONG_RUNNING);
        stubCopyObject();

        gateway.copyObject(BUCKET, "src.mp4", BUCKET, "dst.mp4");

        CopyObjectRequest sent = capturedCopyObjectRequest();
        assertThat(sent.overrideConfiguration()).isPresent();
        assertThat(sent.overrideConfiguration().get().apiCallTimeout()).contains(Duration.ofMinutes(10));
        assertThat(sent.overrideConfiguration().get().apiCallAttemptTimeout()).contains(Duration.ofMinutes(5));
    }

    /** The transfer worker's own gateway — its client-level bound must be what governs this call,
     *  not a wider per-request one layered on top of it. */
    @Test
    void copyObject_carriesNoOverrideWhenTheGatewayHasNoLongRunningTimeouts() {
        V2StorageGateway gateway = new V2StorageGateway(s3, bucket -> null);
        stubCopyObject();

        gateway.copyObject(BUCKET, "src.mp4", BUCKET, "dst.mp4");

        assertNoTimeoutOverrideSet(capturedCopyObjectRequest().overrideConfiguration());
    }

    @Test
    void replaceObjectMetadata_carriesTheLongRunningOverrideWhenTheGatewayWasBuiltWithOne() {
        V2StorageGateway gateway = new V2StorageGateway(s3, bucket -> null, LONG_RUNNING);

        gateway.replaceObjectMetadata(BUCKET, KEY, Map.of("author", "ana"), Map.of(), null);

        CopyObjectRequest sent = capturedCopyObjectRequest();
        assertThat(sent.overrideConfiguration()).isPresent();
        assertThat(sent.overrideConfiguration().get().apiCallTimeout()).contains(Duration.ofMinutes(10));
    }

    @Test
    void replaceObjectMetadata_carriesNoOverrideWhenTheGatewayHasNoLongRunningTimeouts() {
        V2StorageGateway gateway = new V2StorageGateway(s3, bucket -> null);

        gateway.replaceObjectMetadata(BUCKET, KEY, Map.of("author", "ana"), Map.of(), null);

        assertNoTimeoutOverrideSet(capturedCopyObjectRequest().overrideConfiguration());
    }

    @Test
    void completeMultipartUpload_carriesTheLongRunningOverrideWhenTheGatewayWasBuiltWithOne() {
        V2StorageGateway gateway = new V2StorageGateway(s3, bucket -> null, LONG_RUNNING);
        when(s3.completeMultipartUpload(ArgumentMatchers.any(CompleteMultipartUploadRequest.class)))
                .thenReturn(CompleteMultipartUploadResponse.builder().build());

        gateway.completeMultipartUpload(BUCKET, KEY, "upload-1", List.of(new MultipartPart(1, "\"etag-1\"")));

        ArgumentCaptor<CompleteMultipartUploadRequest> captor =
                ArgumentCaptor.forClass(CompleteMultipartUploadRequest.class);
        verify(s3).completeMultipartUpload(captor.capture());
        assertThat(captor.getValue().overrideConfiguration()).isPresent();
        assertThat(captor.getValue().overrideConfiguration().get().apiCallAttemptTimeout())
                .contains(Duration.ofMinutes(5));
    }

    @Test
    void completeMultipartUpload_carriesNoOverrideWhenTheGatewayHasNoLongRunningTimeouts() {
        V2StorageGateway gateway = new V2StorageGateway(s3, bucket -> null);
        when(s3.completeMultipartUpload(ArgumentMatchers.any(CompleteMultipartUploadRequest.class)))
                .thenReturn(CompleteMultipartUploadResponse.builder().build());

        gateway.completeMultipartUpload(BUCKET, KEY, "upload-1", List.of(new MultipartPart(1, "\"etag-1\"")));

        ArgumentCaptor<CompleteMultipartUploadRequest> captor =
                ArgumentCaptor.forClass(CompleteMultipartUploadRequest.class);
        verify(s3).completeMultipartUpload(captor.capture());
        assertNoTimeoutOverrideSet(captor.getValue().overrideConfiguration());
    }

    @Test
    void uploadPartCopy_carriesTheLongRunningOverrideWhenTheGatewayWasBuiltWithOne() {
        V2StorageGateway gateway = new V2StorageGateway(s3, bucket -> null, LONG_RUNNING);
        stubUploadPartCopy();

        gateway.uploadPartCopy(BUCKET, KEY, "upload-1", 1, BUCKET, "src.mp4", 0, 1023);

        UploadPartCopyRequest sent = capturedUploadPartCopyRequest();
        assertThat(sent.overrideConfiguration()).isPresent();
        assertThat(sent.overrideConfiguration().get().apiCallTimeout()).contains(Duration.ofMinutes(10));
        assertThat(sent.overrideConfiguration().get().apiCallAttemptTimeout()).contains(Duration.ofMinutes(5));
    }

    /** Not reached by any caller today — only the transfer worker calls {@code uploadPartCopy}, and
     *  its own gateway carries no long-running override at all (see the class javadoc) — but a
     *  future REST or MCP caller reaching this method must not silently inherit the short {@code
     *  ClientTimeouts.API} bound on a call that can legitimately run for as long as {@code
     *  copyObject} does. */
    @Test
    void uploadPartCopy_carriesNoOverrideWhenTheGatewayHasNoLongRunningTimeouts() {
        V2StorageGateway gateway = new V2StorageGateway(s3, bucket -> null);
        stubUploadPartCopy();

        gateway.uploadPartCopy(BUCKET, KEY, "upload-1", 1, BUCKET, "src.mp4", 0, 1023);

        assertNoTimeoutOverrideSet(capturedUploadPartCopyRequest().overrideConfiguration());
    }

    private void stubUploadPartCopy() {
        when(s3.uploadPartCopy(ArgumentMatchers.any(UploadPartCopyRequest.class)))
                .thenReturn(UploadPartCopyResponse.builder()
                        .copyPartResult(
                                CopyPartResult.builder().eTag("\"etag\"").build())
                        .build());
    }

    private UploadPartCopyRequest capturedUploadPartCopyRequest() {
        ArgumentCaptor<UploadPartCopyRequest> captor = ArgumentCaptor.forClass(UploadPartCopyRequest.class);
        verify(s3).uploadPartCopy(captor.capture());
        return captor.getValue();
    }

    /**
     * {@code overrideConfiguration()} itself is present even with nothing to override — the
     * consumer that sets nothing still produces an (empty) {@code AwsRequestOverrideConfiguration}
     * — so what actually matters, and what the SDK's own timeout resolution falls back on, is that
     * neither timeout field inside it carries a value.
     */
    private static void assertNoTimeoutOverrideSet(Optional<AwsRequestOverrideConfiguration> override) {
        assertThat(override.flatMap(AwsRequestOverrideConfiguration::apiCallTimeout))
                .isEmpty();
        assertThat(override.flatMap(AwsRequestOverrideConfiguration::apiCallAttemptTimeout))
                .isEmpty();
    }

    private void stubCopyObject() {
        when(s3.copyObject(ArgumentMatchers.any(CopyObjectRequest.class)))
                .thenReturn(CopyObjectResponse.builder()
                        .copyObjectResult(CopyObjectResult.builder()
                                .lastModified(Instant.now())
                                .build())
                        .build());
    }

    private CopyObjectRequest capturedCopyObjectRequest() {
        ArgumentCaptor<CopyObjectRequest> captor = ArgumentCaptor.forClass(CopyObjectRequest.class);
        verify(s3).copyObject(captor.capture());
        return captor.getValue();
    }
}
