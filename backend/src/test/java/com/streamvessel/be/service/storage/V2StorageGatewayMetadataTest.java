package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import java.util.Map;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.CopyObjectRequest;

/**
 * The self-copy a metadata edit runs. Stubbed at the SDK because what matters is the request that
 * leaves: CopyObject writes STANDARD when it is given no storage class, so the omission is a
 * silent, billable transition rather than an error any backend would report. MiniStack keeps
 * the class either way, so an integration test cannot show this.
 */
class V2StorageGatewayMetadataTest {

    private static final String BUCKET = "bucket";
    private static final String KEY = "videos/big.mp4";

    private final S3Client s3 = mock(S3Client.class);
    private final V2StorageGateway gateway = new V2StorageGateway(s3, bucket -> null);

    private CopyObjectRequest theCopySentFor(String storageClass) {
        gateway.replaceObjectMetadata(BUCKET, KEY, Map.of("author", "ana"), Map.of(), storageClass);
        ArgumentCaptor<CopyObjectRequest> captor = ArgumentCaptor.forClass(CopyObjectRequest.class);
        verify(s3).copyObject(captor.capture());
        return captor.getValue();
    }

    @Test
    void aMetadataEditKeepsTheObjectsStorageClass() {
        assertThat(theCopySentFor("STANDARD_IA").storageClassAsString()).isEqualTo("STANDARD_IA");
    }

    /** S3 omits the header for STANDARD, so an unreported class must leave the request alone. */
    @Test
    void anObjectWithNoReportedStorageClassSendsNone() {
        assertThat(theCopySentFor(null).storageClassAsString()).isNull();
    }
}
