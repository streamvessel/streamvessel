package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.service.storage.ObjectPage;
import com.streamvessel.be.service.storage.StorageGateway;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.core.sync.RequestBody;

class StorageGatewayPagingIT extends AbstractMiniStackGatewayIT {

    private static final String BUCKET = "paging-it";

    @BeforeEach
    void seed() {
        freshBucket(BUCKET);
        for (int i = 0; i < 25; i++) {
            int index = i; // lambda capture needs an effectively-final local
            adminS3()
                    .putObject(
                            b -> b.bucket(BUCKET).key("docs/file-%02d.txt".formatted(index)),
                            RequestBody.fromString("x"));
        }
    }

    @Test
    void listPageReturnsBoundedResultsAndWalksEveryObjectViaTheContinuationToken() {
        StorageGateway gw = gateway();

        ObjectPage first = gw.listPage(BUCKET, "docs/", null, 10, null);
        assertThat(first.objects()).hasSize(10);
        assertThat(first.nextContinuationToken()).isNotNull();

        int total = first.objects().size();
        String token = first.nextContinuationToken();
        while (token != null) {
            ObjectPage next = gw.listPage(BUCKET, "docs/", null, 10, token);
            total += next.objects().size();
            token = next.nextContinuationToken();
        }
        assertThat(total).isEqualTo(25);
    }

    @Test
    void listPageRollsSubfoldersIntoCommonPrefixesWhenADelimiterIsGiven() {
        adminS3().putObject(b -> b.bucket(BUCKET).key("docs/nested/deep.txt"), RequestBody.fromString("x"));

        ObjectPage page = gateway().listPage(BUCKET, "docs/", "/", 100, null);

        assertThat(page.commonPrefixes()).contains("docs/nested/");
    }

    @Test
    void listPageReturnsANullTokenWhenTheListingFitsInOnePage() {
        ObjectPage page = gateway().listPage(BUCKET, "docs/", null, 100, null);

        assertThat(page.objects()).hasSize(25);
        assertThat(page.nextContinuationToken()).isNull();
    }
}
