package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.controller.dto.FolderDeletePageDto;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.model.DeleteResult;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.core.sync.RequestBody;

/**
 * Guards the first-page-only trap: gw.listKeys returns one page, so a naive
 * delete-by-prefix silently leaves everything past object ~1000 in place.
 */
class S3ServicePagedDeleteIT extends AbstractMiniStackGatewayIT {

    private static final String BUCKET = "paged-delete-it";
    private static final int OBJECT_COUNT = 1200;

    private final S3Service s3Service = new S3Service();

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
        // Parallel: 1200 sequential PUTs per test (x2 tests) is slow enough to hurt the suite.
        IntStream.range(0, OBJECT_COUNT)
                .parallel()
                .forEach(i -> adminS3()
                        .putObject(
                                b -> b.bucket(BUCKET).key("bulk/obj-%04d".formatted(i)), RequestBody.fromString("x")));
    }

    @Test
    void deleteObjectsByPrefixPagedRemovesEveryObjectPastTheFirstPage() {
        DeleteResult result = s3Service.deleteObjectsByPrefixPaged(gateway(), BUCKET, "bulk/", 10_000, ignored -> {});

        assertThat(result.deleted()).isEqualTo(OBJECT_COUNT);
        assertThat(result.truncated()).isFalse();
        assertThat(adminS3()
                        .listObjectsV2(b -> b.bucket(BUCKET).prefix("bulk/"))
                        .contents())
                .isEmpty();
    }

    @Test
    void deleteFolderPageEmptiesTheFolderWhenTheTokenIsFollowedToTheEnd() {
        List<String> deletedKeys = new ArrayList<>();
        int requests = 0;
        String token = null;
        do {
            FolderDeletePageDto page = s3Service.deleteFolderPage(gateway(), BUCKET, "bulk/", token);
            assertThat(page.refused()).isEmpty();
            assertThat(page.deletedKeys()).hasSize(page.deleted());
            deletedKeys.addAll(page.deletedKeys());
            token = page.nextContinuationToken();
            requests++;
        } while (token != null && requests < OBJECT_COUNT);

        assertThat(token).isNull();
        assertThat(deletedKeys)
                .doesNotHaveDuplicates()
                .containsExactlyInAnyOrderElementsOf(IntStream.range(0, OBJECT_COUNT)
                        .mapToObj("bulk/obj-%04d"::formatted)
                        .toList());
        assertThat(requests).isGreaterThan(1);
        assertThat(adminS3()
                        .listObjectsV2(b -> b.bucket(BUCKET).prefix("bulk/"))
                        .contents())
                .isEmpty();
    }

    @Test
    void deleteObjectsByPrefixPagedStopsAtTheCeilingAndReportsTruncation() {
        DeleteResult result = s3Service.deleteObjectsByPrefixPaged(gateway(), BUCKET, "bulk/", 500, ignored -> {});

        assertThat(result.deleted()).isEqualTo(500);
        assertThat(result.truncated()).isTrue();
        assertThat(adminS3()
                        .listObjectsV2(b -> b.bucket(BUCKET).prefix("bulk/"))
                        .contents())
                .hasSize(OBJECT_COUNT - 500);
    }
}
