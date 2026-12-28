package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.service.model.StorageClassReading;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.ServerSideMultipartCopy;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

@ExtendWith(MockitoExtension.class)
class S3ServiceStorageClassTest {

    private static final String BUCKET = "bucket";
    private static final String KEY = "logs/2026.tar";

    @Mock
    private StorageGateway gateway;

    private final S3Service s3Service = new S3Service();

    @Test
    void aClassTheHeadNames_isReadFromTheHeadAlone() {
        when(gateway.getObjectMetadata(BUCKET, KEY)).thenReturn(head("STANDARD_IA", 10L));

        StorageClassReading reading = s3Service.readStorageClass(gateway, BUCKET, KEY);

        assertThat(reading.storageClass()).isEqualTo("STANDARD_IA");
        assertThat(reading.reportedBy()).isEqualTo(StorageClassReading.Source.OBJECT_HEADERS);
        verify(gateway, never()).listedStorageClass(any(), any());
    }

    /** AWS and R2 leave the default class out of a HEAD; their listings name it. */
    @Test
    void aHeadWithoutAClass_fallsBackToTheListing() {
        when(gateway.getObjectMetadata(BUCKET, KEY)).thenReturn(head(null, 10L));
        when(gateway.listedStorageClass(BUCKET, KEY)).thenReturn("STANDARD");

        StorageClassReading reading = s3Service.readStorageClass(gateway, BUCKET, KEY);

        assertThat(reading.storageClass()).isEqualTo("STANDARD");
        assertThat(reading.reportedBy()).isEqualTo(StorageClassReading.Source.BUCKET_LISTING);
    }

    @Test
    void neitherTheHeadNorTheListingNamingAClass_isNotReported() {
        when(gateway.getObjectMetadata(BUCKET, KEY)).thenReturn(head(null, 10L));

        StorageClassReading reading = s3Service.readStorageClass(gateway, BUCKET, KEY);

        assertThat(reading.storageClass()).isNull();
        assertThat(reading.reportedBy()).isEqualTo(StorageClassReading.Source.NOT_REPORTED);
    }

    /** A key that may not list the bucket still gets an answer: the class cannot be read here. */
    @Test
    void aListingTheProviderRefuses_isAnAnswerNotAFailure() {
        when(gateway.getObjectMetadata(BUCKET, KEY)).thenReturn(head(null, 10L));
        when(gateway.listedStorageClass(BUCKET, KEY))
                .thenThrow(StorageException.service("AccessDenied", 403, "denied", "denied", null, null));

        StorageClassReading reading = s3Service.readStorageClass(gateway, BUCKET, KEY);

        assertThat(reading.storageClass()).isNull();
        assertThat(reading.reportedBy()).isEqualTo(StorageClassReading.Source.LISTING_REFUSED);
    }

    @Test
    void anyOtherListingFailure_isStillAFailure() {
        when(gateway.getObjectMetadata(BUCKET, KEY)).thenReturn(head(null, 10L));
        when(gateway.listedStorageClass(BUCKET, KEY))
                .thenThrow(StorageException.service("InternalError", 500, "boom", "boom", null, null));

        assertThatThrownBy(() -> s3Service.readStorageClass(gateway, BUCKET, KEY))
                .isInstanceOf(StorageException.class);
    }

    /** Pinned to the revision read, so a file replaced in between is refused, not rewritten. */
    @Test
    void aChange_copiesTheObjectOntoItselfPinnedToItsETag() {
        StorageClassReading before =
                new StorageClassReading("STANDARD", StorageClassReading.Source.BUCKET_LISTING, head(null, 10L));

        s3Service.changeStorageClass(gateway, BUCKET, KEY, before, "STANDARD_IA");

        verify(gateway).copyObject(BUCKET, KEY, BUCKET, KEY, "STANDARD_IA", "\"e1\"");
    }

    @Test
    void aChangePastTheSingleCopyCap_goesInPartsCarryingTheNewClass() {
        long size = ServerSideMultipartCopy.SINGLE_COPY_MAX_BYTES + 1;
        when(gateway.createMultipartUpload(eq(BUCKET), eq(KEY), any())).thenReturn("upload-1");
        when(gateway.uploadPartCopy(
                        eq(BUCKET),
                        eq(KEY),
                        eq("upload-1"),
                        anyInt(),
                        eq(BUCKET),
                        eq(KEY),
                        anyLong(),
                        anyLong(),
                        eq("\"e1\"")))
                .thenReturn("\"part\"");
        StorageClassReading before =
                new StorageClassReading("STANDARD", StorageClassReading.Source.BUCKET_LISTING, head(null, size));

        s3Service.changeStorageClass(gateway, BUCKET, KEY, before, "STANDARD_IA");

        ArgumentCaptor<ObjectAttributes> attributes = ArgumentCaptor.forClass(ObjectAttributes.class);
        verify(gateway).createMultipartUpload(eq(BUCKET), eq(KEY), attributes.capture());
        assertThat(attributes.getValue().storageClass()).isEqualTo("STANDARD_IA");
        assertThat(attributes.getValue().contentType()).isEqualTo("application/x-tar");
        // In place, the completion is pinned to the revision read, as the parts are.
        verify(gateway).completeMultipartUpload(eq(BUCKET), eq(KEY), eq("upload-1"), any(), eq("\"e1\""));
        verify(gateway, never()).copyObject(any(), any(), any(), any(), any(), any());
        verify(gateway, never()).getObjectMetadata(any(), any());
    }

    private static ObjectMeta head(String storageClass, long size) {
        return new ObjectMeta(
                Map.of("Content-Length", size, "ETag", "\"e1\"", "Content-Type", "application/x-tar"),
                Map.of("owner", "ops"),
                storageClass);
    }
}
