package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.service.storage.BucketVersioning;
import com.streamvessel.be.service.storage.StorageGateway;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInfo;
import software.amazon.awssdk.services.s3.model.ExpirationStatus;
import software.amazon.awssdk.services.s3.model.LifecycleRule;

/** Versioning and the old-version expiry rule against a real S3 backend. */
class BucketVersioningIT extends AbstractMiniStackGatewayIT {

    private static final String RULE = "stream-vessel-expire-old-versions";

    /** A bucket per test: versioning, once on, cannot be taken off a bucket. */
    private String bucket;

    @BeforeEach
    void seed(TestInfo test) {
        bucket = "versioning-it-" + test.getTestMethod().orElseThrow().getName().length() + "-"
                + Integer.toHexString(test.getDisplayName().hashCode());
        freshBucket(bucket);
    }

    @Test
    void aNewBucketWasNeverVersionedAndCanBeTurnedOnAndSuspended() {
        StorageGateway gw = gateway();
        assertThat(gw.getBucketVersioning(bucket)).isEqualTo(BucketVersioning.NEVER_ON);

        gw.setBucketVersioning(bucket, true);
        assertThat(gw.getBucketVersioning(bucket)).isEqualTo(BucketVersioning.ON);

        gw.setBucketVersioning(bucket, false);
        assertThat(gw.getBucketVersioning(bucket)).isEqualTo(BucketVersioning.SUSPENDED);
    }

    /** A write replaces the whole configuration, so a rule someone else set must survive ours. */
    @Test
    void theExpiryRuleIsAddedBesideTheBucketsOtherRulesAndRemovedAlone() {
        StorageGateway gw = gateway();
        gw.setBucketVersioning(bucket, true);
        adminS3()
                .putBucketLifecycleConfiguration(b -> b.bucket(bucket)
                        .lifecycleConfiguration(c -> c.rules(LifecycleRule.builder()
                                .id("someone-elses")
                                .status(ExpirationStatus.ENABLED)
                                .filter(f -> f.prefix("logs/"))
                                .expiration(e -> e.days(7))
                                .build())));

        gw.expireNoncurrentVersions(bucket, RULE, 30);

        var rules =
                adminS3().getBucketLifecycleConfiguration(b -> b.bucket(bucket)).rules();
        assertThat(rules).extracting(LifecycleRule::id).containsExactlyInAnyOrder("someone-elses", RULE);
        assertThat(rules.stream()
                        .filter(rule -> rule.id().equals(RULE))
                        .findFirst()
                        .orElseThrow()
                        .noncurrentVersionExpiration()
                        .noncurrentDays())
                .isEqualTo(30);

        gw.expireNoncurrentVersions(bucket, RULE, null);

        assertThat(adminS3()
                        .getBucketLifecycleConfiguration(b -> b.bucket(bucket))
                        .rules())
                .extracting(LifecycleRule::id)
                .containsExactly("someone-elses");
    }

    @Test
    void theExpiryRuleOnABucketWithNoLifecycleIsItsOnlyRule() {
        StorageGateway gw = gateway();
        gw.setBucketVersioning(bucket, true);

        gw.expireNoncurrentVersions(bucket, RULE, 14);

        assertThat(adminS3()
                        .getBucketLifecycleConfiguration(b -> b.bucket(bucket))
                        .rules())
                .extracting(LifecycleRule::id)
                .containsExactly(RULE);
    }

    @Test
    void removingARuleThatWasNeverThereLeavesTheBucketAlone() {
        StorageGateway gw = gateway();
        gw.setBucketVersioning(bucket, true);
        adminS3()
                .putBucketLifecycleConfiguration(b -> b.bucket(bucket)
                        .lifecycleConfiguration(c -> c.rules(LifecycleRule.builder()
                                .id("someone-elses")
                                .status(ExpirationStatus.ENABLED)
                                .filter(f -> f.prefix("logs/"))
                                .expiration(e -> e.days(7))
                                .build())));

        gw.expireNoncurrentVersions(bucket, RULE, null);

        assertThat(adminS3()
                        .getBucketLifecycleConfiguration(b -> b.bucket(bucket))
                        .rules())
                .extracting(LifecycleRule::id)
                .containsExactly("someone-elses");
    }
}
