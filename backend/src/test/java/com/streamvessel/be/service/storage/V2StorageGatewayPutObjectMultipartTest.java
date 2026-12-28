package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.service.S3ClientProvider;
import java.io.ByteArrayInputStream;
import java.time.Duration;
import java.util.Map;
import java.util.function.Consumer;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import software.amazon.awssdk.awscore.exception.AwsErrorDetails;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.CompleteMultipartUploadRequest;
import software.amazon.awssdk.services.s3.model.CompleteMultipartUploadResponse;
import software.amazon.awssdk.services.s3.model.CreateMultipartUploadRequest;
import software.amazon.awssdk.services.s3.model.CreateMultipartUploadResponse;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;
import software.amazon.awssdk.services.s3.model.PutObjectResponse;
import software.amazon.awssdk.services.s3.model.S3Exception;
import software.amazon.awssdk.services.s3.model.UploadPartResponse;

/**
 * Finding C: the {@code ObjectAttributes} overload of {@code putObject} used to have neither the
 * bare overload's 5 GB single-PUT ceiling and multipart fallback, nor its long-running timeout
 * override. Both matter once an object can reach this overload larger than
 * {@code V2StorageGateway}'s 16 MiB single-PUT threshold — a misconfigured
 * {@code transfer.worker.part-size-bytes}, or a source that grew between enumeration and the copy
 * (finding 4), can each independently put one here.
 */
class V2StorageGatewayPutObjectMultipartTest {

    private static final String BUCKET = "bucket";
    private static final String KEY = "videos/big.mp4";
    private static final long SINGLE_PUT_CEILING = 16L * 1024 * 1024;

    private final S3Client s3 = mock(S3Client.class);
    private final V2StorageGateway gateway = new V2StorageGateway(
            s3, bucket -> null, new S3ClientProvider.ClientTimeouts(Duration.ofMinutes(10), Duration.ofMinutes(5)));

    @BeforeEach
    void putAnswersAnETag() {
        lenient()
                .when(s3.putObject(any(PutObjectRequest.class), any(RequestBody.class)))
                .thenReturn(PutObjectResponse.builder().eTag("\"put\"").build());
    }

    @Test
    void aContentLengthAtTheSinglePutCeilingSendsOnePutObjectRequestCarryingTheOverride() {
        byte[] body = new byte[1024];
        ObjectAttributes attributes = new ObjectAttributes("text/plain", null, null, null, null, Map.of("k", "v"));

        gateway.putObject(BUCKET, KEY, new ByteArrayInputStream(body), attributes, body.length);

        ArgumentCaptor<PutObjectRequest> captor = ArgumentCaptor.forClass(PutObjectRequest.class);
        verify(s3).putObject(captor.capture(), any(RequestBody.class));
        assertThat(captor.getValue().overrideConfiguration()).isPresent();
        assertThat(captor.getValue().overrideConfiguration().get().apiCallTimeout())
                .contains(Duration.ofMinutes(10));
        verify(s3, never()).createMultipartUpload(any(CreateMultipartUploadRequest.class));
    }

    @Test
    void aContentLengthPastTheSinglePutCeilingFallsBackToMultipartCarryingEveryAttribute() {
        long size = SINGLE_PUT_CEILING + 1;
        ObjectAttributes attributes = new ObjectAttributes(
                "video/mp4",
                "gzip",
                "en-GB",
                "max-age=60",
                "attachment; filename=big.mp4",
                Map.of("origin", "unit"),
                "STANDARD_IA");
        when(s3.createMultipartUpload(any(CreateMultipartUploadRequest.class)))
                .thenReturn(
                        CreateMultipartUploadResponse.builder().uploadId("u-1").build());
        when(s3.uploadPart(any(Consumer.class), any(RequestBody.class)))
                .thenReturn(UploadPartResponse.builder().eTag("\"etag\"").build());
        when(s3.completeMultipartUpload(any(CompleteMultipartUploadRequest.class)))
                .thenReturn(CompleteMultipartUploadResponse.builder().build());

        gateway.putObject(BUCKET, KEY, new ByteArrayInputStream(new byte[(int) size]), attributes, size);

        ArgumentCaptor<CreateMultipartUploadRequest> captor =
                ArgumentCaptor.forClass(CreateMultipartUploadRequest.class);
        verify(s3).createMultipartUpload(captor.capture());
        CreateMultipartUploadRequest sent = captor.getValue();
        assertThat(sent.contentType()).isEqualTo("video/mp4");
        assertThat(sent.contentEncoding()).isEqualTo("gzip");
        assertThat(sent.contentLanguage()).isEqualTo("en-GB");
        assertThat(sent.cacheControl()).isEqualTo("max-age=60");
        assertThat(sent.contentDisposition()).isEqualTo("attachment; filename=big.mp4");
        assertThat(sent.metadata()).containsEntry("origin", "unit");
        assertThat(sent.storageClassAsString()).isEqualTo("STANDARD_IA");
        verify(s3, atLeastOnce()).uploadPart(any(Consumer.class), any(RequestBody.class));
        verify(s3).completeMultipartUpload(any(CompleteMultipartUploadRequest.class));
        // Never a single PutObjectRequest for an object past the ceiling - the whole point of the
        // fallback is that a single PUT this large is what S3 rejects outright.
        verify(s3, never()).putObject(any(PutObjectRequest.class), any(RequestBody.class));
    }

    @Test
    void anETagToMatchConditionsTheSinglePut() {
        byte[] body = new byte[1024];

        String written = gateway.putObject(
                BUCKET, KEY, new ByteArrayInputStream(body), ObjectAttributes.NONE, body.length, "\"v1\"");

        assertThat(written).isEqualTo("\"put\"");
        ArgumentCaptor<PutObjectRequest> captor = ArgumentCaptor.forClass(PutObjectRequest.class);
        verify(s3).putObject(captor.capture(), any(RequestBody.class));
        assertThat(captor.getValue().ifMatch()).isEqualTo("\"v1\"");
    }

    @Test
    void withoutAnETagToMatchTheSinglePutIsUnconditional() {
        byte[] body = new byte[1024];

        gateway.putObject(BUCKET, KEY, new ByteArrayInputStream(body), ObjectAttributes.NONE, body.length);

        ArgumentCaptor<PutObjectRequest> captor = ArgumentCaptor.forClass(PutObjectRequest.class);
        verify(s3).putObject(captor.capture(), any(RequestBody.class));
        assertThat(captor.getValue().ifMatch()).isNull();
    }

    /** The completion is when a multipart write replaces the object, so that is where the condition goes. */
    @Test
    void anETagToMatchConditionsTheMultipartCompletion() {
        long size = SINGLE_PUT_CEILING + 1;
        when(s3.createMultipartUpload(any(CreateMultipartUploadRequest.class)))
                .thenReturn(
                        CreateMultipartUploadResponse.builder().uploadId("u-1").build());
        when(s3.uploadPart(any(Consumer.class), any(RequestBody.class)))
                .thenReturn(UploadPartResponse.builder().eTag("\"etag\"").build());
        when(s3.completeMultipartUpload(any(CompleteMultipartUploadRequest.class)))
                .thenReturn(CompleteMultipartUploadResponse.builder()
                        .eTag("\"done-3\"")
                        .build());

        String written = gateway.putObject(
                BUCKET, KEY, new ByteArrayInputStream(new byte[(int) size]), ObjectAttributes.NONE, size, "\"v1\"");

        assertThat(written).isEqualTo("\"done-3\"");
        ArgumentCaptor<CompleteMultipartUploadRequest> captor =
                ArgumentCaptor.forClass(CompleteMultipartUploadRequest.class);
        verify(s3).completeMultipartUpload(captor.capture());
        assertThat(captor.getValue().ifMatch()).isEqualTo("\"v1\"");
    }

    /** A lost condition at completion must not leave the uploaded parts billing. */
    @Test
    void aConflictAtCompletionAbortsTheUploadAndSurfacesAsAWriteConflict() {
        long size = SINGLE_PUT_CEILING + 1;
        when(s3.createMultipartUpload(any(CreateMultipartUploadRequest.class)))
                .thenReturn(
                        CreateMultipartUploadResponse.builder().uploadId("u-1").build());
        when(s3.uploadPart(any(Consumer.class), any(RequestBody.class)))
                .thenReturn(UploadPartResponse.builder().eTag("\"etag\"").build());
        when(s3.completeMultipartUpload(any(CompleteMultipartUploadRequest.class)))
                .thenThrow(S3Exception.builder()
                        .statusCode(412)
                        .awsErrorDetails(AwsErrorDetails.builder()
                                .errorCode("PreconditionFailed")
                                .errorMessage("At least one of the pre-conditions you specified did not hold")
                                .serviceName("S3")
                                .build())
                        .build());

        assertThatThrownBy(() -> gateway.putObject(
                        BUCKET,
                        KEY,
                        new ByteArrayInputStream(new byte[(int) size]),
                        ObjectAttributes.NONE,
                        size,
                        "\"stale\""))
                .isInstanceOfSatisfying(
                        StorageException.class,
                        e -> assertThat(e.isWriteConflict()).isTrue());
        verify(s3).abortMultipartUpload(any(Consumer.class));
    }
}
