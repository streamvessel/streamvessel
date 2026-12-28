package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.io.ByteArrayInputStream;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.CompleteMultipartUploadRequest;
import software.amazon.awssdk.services.s3.model.CompleteMultipartUploadResponse;
import software.amazon.awssdk.services.s3.model.CopyObjectRequest;
import software.amazon.awssdk.services.s3.model.CopyObjectResponse;
import software.amazon.awssdk.services.s3.model.CopyObjectResult;
import software.amazon.awssdk.services.s3.model.CreateMultipartUploadRequest;
import software.amazon.awssdk.services.s3.model.CreateMultipartUploadResponse;
import software.amazon.awssdk.services.s3.model.ListObjectsV2Request;
import software.amazon.awssdk.services.s3.model.ListObjectsV2Response;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;
import software.amazon.awssdk.services.s3.model.PutObjectResponse;

/**
 * The requests the transfer worker's writes actually send — stubbed at the SDK, the same
 * pattern as {@link V2StorageGatewayMetadataTest}, since MiniStack cannot show this either way.
 */
class V2StorageGatewayStorageClassTest {

    private static final String BUCKET = "bucket";
    private static final String KEY = "videos/big.mp4";

    private final S3Client s3 = mock(S3Client.class);
    private final V2StorageGateway gateway = new V2StorageGateway(s3, bucket -> null);

    /** One entry from the key itself: the key sorts ahead of every longer key it prefixes. */
    @Test
    void listedStorageClassListsOneEntryFromTheKey() {
        when(s3.listObjectsV2(any(ListObjectsV2Request.class)))
                .thenReturn(ListObjectsV2Response.builder()
                        .contents(software.amazon.awssdk.services.s3.model.S3Object.builder()
                                .key(KEY)
                                .storageClass("STANDARD_IA")
                                .build())
                        .build());

        assertThat(gateway.listedStorageClass(BUCKET, KEY)).isEqualTo("STANDARD_IA");

        ArgumentCaptor<ListObjectsV2Request> captor = ArgumentCaptor.forClass(ListObjectsV2Request.class);
        verify(s3).listObjectsV2(captor.capture());
        assertThat(captor.getValue().prefix()).isEqualTo(KEY);
        assertThat(captor.getValue().maxKeys()).isEqualTo(1);
    }

    /** A listing whose first entry is a longer key means the key itself is not there. */
    @Test
    void listedStorageClassIgnoresAnotherKey() {
        when(s3.listObjectsV2(any(ListObjectsV2Request.class)))
                .thenReturn(ListObjectsV2Response.builder()
                        .contents(software.amazon.awssdk.services.s3.model.S3Object.builder()
                                .key(KEY + ".part")
                                .storageClass("STANDARD")
                                .build())
                        .build());

        assertThat(gateway.listedStorageClass(BUCKET, KEY)).isNull();
    }

    @Test
    void aPinnedCompletionSendsIfMatch() {
        when(s3.completeMultipartUpload(any(CompleteMultipartUploadRequest.class)))
                .thenReturn(CompleteMultipartUploadResponse.builder().build());

        gateway.completeMultipartUpload(BUCKET, KEY, "u-1", java.util.List.of(new MultipartPart(1, "\"p\"")), "\"e1\"");

        ArgumentCaptor<CompleteMultipartUploadRequest> captor =
                ArgumentCaptor.forClass(CompleteMultipartUploadRequest.class);
        verify(s3).completeMultipartUpload(captor.capture());
        assertThat(captor.getValue().ifMatch()).isEqualTo("\"e1\"");
    }

    @Test
    void copyObjectRequestsTheGivenStorageClass() {
        when(s3.copyObject(any(CopyObjectRequest.class)))
                .thenReturn(CopyObjectResponse.builder()
                        .copyObjectResult(CopyObjectResult.builder().build())
                        .build());

        gateway.copyObject("src", "a.txt", "dst", "b.txt", "STANDARD_IA", null);

        ArgumentCaptor<CopyObjectRequest> captor = ArgumentCaptor.forClass(CopyObjectRequest.class);
        verify(s3).copyObject(captor.capture());
        assertThat(captor.getValue().storageClassAsString()).isEqualTo("STANDARD_IA");
    }

    /** Every non-worker caller still uses this overload and must keep sending no preference at all. */
    @Test
    void theBareCopyObjectOverloadSendsNoStorageClassPreference() {
        when(s3.copyObject(any(CopyObjectRequest.class)))
                .thenReturn(CopyObjectResponse.builder()
                        .copyObjectResult(CopyObjectResult.builder().build())
                        .build());

        gateway.copyObject("src", "a.txt", "dst", "b.txt");

        ArgumentCaptor<CopyObjectRequest> captor = ArgumentCaptor.forClass(CopyObjectRequest.class);
        verify(s3).copyObject(captor.capture());
        assertThat(captor.getValue().storageClassAsString()).isNull();
    }

    @Test
    void createMultipartUploadRequestsTheGivenStorageClass() {
        when(s3.createMultipartUpload(any(CreateMultipartUploadRequest.class)))
                .thenReturn(
                        CreateMultipartUploadResponse.builder().uploadId("u-1").build());

        gateway.createMultipartUpload(
                BUCKET, KEY, new ObjectAttributes(null, null, null, null, null, Map.of(), "GLACIER_IR"));

        ArgumentCaptor<CreateMultipartUploadRequest> captor =
                ArgumentCaptor.forClass(CreateMultipartUploadRequest.class);
        verify(s3).createMultipartUpload(captor.capture());
        assertThat(captor.getValue().storageClassAsString()).isEqualTo("GLACIER_IR");
    }

    @Test
    void putObjectWithAttributesRequestsTheGivenStorageClass() {
        when(s3.putObject(any(PutObjectRequest.class), any(RequestBody.class)))
                .thenReturn(PutObjectResponse.builder().build());
        gateway.putObject(
                BUCKET,
                KEY,
                new ByteArrayInputStream(new byte[] {1, 2, 3}),
                new ObjectAttributes(null, null, null, null, null, Map.of(), "STANDARD_IA"),
                3);

        ArgumentCaptor<PutObjectRequest> captor = ArgumentCaptor.forClass(PutObjectRequest.class);
        verify(s3).putObject(captor.capture(), any(RequestBody.class));
        assertThat(captor.getValue().storageClassAsString()).isEqualTo("STANDARD_IA");
    }
}
