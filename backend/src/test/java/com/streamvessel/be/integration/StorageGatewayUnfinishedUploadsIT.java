package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.service.storage.MultipartUploadPage;
import com.streamvessel.be.service.storage.MultipartUploadSummary;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * The marker round trip against a real provider: the two next-markers one page hands back, given
 * to the next call, continue the listing where that page stopped. A mock cannot prove the SDK
 * fields the gateway maps are the ones the provider fills.
 */
class StorageGatewayUnfinishedUploadsIT extends AbstractMiniStackGatewayIT {

    private static final String BUCKET = "unfinished-uploads-it";

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
    }

    /** freshBucket does not purge open uploads, and an open upload is exactly what this test makes. */
    @AfterEach
    void abortLeftovers() {
        adminS3()
                .listMultipartUploads(b -> b.bucket(BUCKET))
                .uploads()
                .forEach(upload -> adminS3()
                        .abortMultipartUpload(
                                b -> b.bucket(BUCKET).key(upload.key()).uploadId(upload.uploadId())));
    }

    @Test
    void theMarkersOfOnePageStartTheNext() {
        for (String key : List.of("a.bin", "b.bin", "c.bin")) {
            adminS3().createMultipartUpload(b -> b.bucket(BUCKET).key(key));
        }
        StorageGateway gw = gateway();
        List<String> seen = new ArrayList<>();
        int pages = 0;
        String keyMarker = null;
        String uploadIdMarker = null;
        MultipartUploadPage page;
        do {
            page = gw.listMultipartUploads(BUCKET, "", 2, keyMarker, uploadIdMarker);
            page.uploads().stream().map(MultipartUploadSummary::key).forEach(seen::add);
            keyMarker = page.nextKeyMarker();
            uploadIdMarker = page.nextUploadIdMarker();
            pages++;
        } while (page.truncated() && keyMarker != null && pages < 4);

        assertThat(seen).containsExactly("a.bin", "b.bin", "c.bin");
        assertThat(pages)
                .as("two pages of two: the second one started where the first one's markers pointed")
                .isEqualTo(2);
    }
}
