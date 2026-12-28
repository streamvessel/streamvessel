package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.service.storage.StoredObjectContent;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.core.sync.RequestBody;

class StorageGatewayRangeIT extends AbstractMiniStackGatewayIT {

    private static final String BUCKET = "range-it";
    private static final String BODY = "0123456789abcdefghij";

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
        adminS3().putObject(b -> b.bucket(BUCKET).key("data.txt"), RequestBody.fromString(BODY));
    }

    @Test
    void getObjectRangeReturnsOnlyTheRequestedBytes() throws Exception {
        try (StoredObjectContent range = gateway().getObjectRange(BUCKET, "data.txt", 0, 4)) {
            assertThat(new String(range.content().readAllBytes(), StandardCharsets.UTF_8))
                    .isEqualTo("01234");
        }
    }

    @Test
    void getObjectRangeReadsASuffixForTailSemantics() throws Exception {
        long size = BODY.length();
        try (StoredObjectContent range = gateway().getObjectRange(BUCKET, "data.txt", size - 5, size - 1)) {
            assertThat(new String(range.content().readAllBytes(), StandardCharsets.UTF_8))
                    .isEqualTo("fghij");
        }
    }

    @Test
    void getObjectRangeReportsTheRangeLengthNotTheObjectLength() throws Exception {
        try (StoredObjectContent range = gateway().getObjectRange(BUCKET, "data.txt", 0, 4)) {
            assertThat(range.contentLength()).isEqualTo(5);
        }
    }
}
