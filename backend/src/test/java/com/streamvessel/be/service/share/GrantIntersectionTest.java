package com.streamvessel.be.service.share;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.util.BucketPath;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * Composing one restriction with another. Several can apply to a single call — a token's scope, a
 * share, the connection's own — and the caller may exercise only what all of them cover.
 */
class GrantIntersectionTest {

    private static final String BUCKET = "acme-media";

    private static Grant grantOf(ShareScope... scopes) {
        return new Grant(List.of(scopes));
    }

    private static ShareScope scope(String bucket, String prefix, SharePermission permission) {
        return new ShareScope(bucket, prefix, permission);
    }

    // --- buckets -------------------------------------------------------------------------------

    @Test
    void differentBuckets_leaveNothing() {
        var narrowed = grantOf(scope(BUCKET, "", SharePermission.FULL))
                .intersect(grantOf(scope("other-bucket", "", SharePermission.FULL)));

        assertThat(narrowed.scopes()).isEmpty();
    }

    @Test
    void anUnnamedBucketTakesTheOtherSide() {
        var narrowed = grantOf(scope("", "", SharePermission.FULL))
                .intersect(grantOf(scope(BUCKET, "", SharePermission.FULL)));

        assertThat(narrowed.scopes()).containsExactly(scope(BUCKET, "", SharePermission.FULL));
    }

    // --- prefixes ------------------------------------------------------------------------------

    @Test
    void nestedPrefixes_keepTheDeeperOne() {
        var narrowed = grantOf(scope(BUCKET, "projects/", SharePermission.FULL))
                .intersect(grantOf(scope(BUCKET, "projects/alpha/", SharePermission.FULL)));

        assertThat(narrowed.scopes()).containsExactly(scope(BUCKET, "projects/alpha/", SharePermission.FULL));
    }

    /** The trailing slash is the whole point: alpha must not admit alpha-secret. */
    @Test
    void siblingPrefixes_leaveNothing() {
        var narrowed = grantOf(scope(BUCKET, "projects/alpha/", SharePermission.FULL))
                .intersect(grantOf(scope(BUCKET, "projects/alpha-secret/", SharePermission.FULL)));

        assertThat(narrowed.scopes()).isEmpty();
    }

    // --- permission ----------------------------------------------------------------------------

    @Test
    void permissionIsTheLowerOfTheTwo() {
        var narrowed = grantOf(scope(BUCKET, "", SharePermission.FULL))
                .intersect(grantOf(scope(BUCKET, "", SharePermission.READ)));

        assertThat(narrowed.scopes()).containsExactly(scope(BUCKET, "", SharePermission.READ));
    }

    // --- the two identities --------------------------------------------------------------------

    @Test
    void unrestrictedNarrowsNothing() {
        var grant = grantOf(scope(BUCKET, "logs/", SharePermission.WRITE));

        assertThat(grant.intersect(Grant.UNRESTRICTED).scopes()).isEqualTo(grant.scopes());
        assertThat(Grant.UNRESTRICTED.intersect(grant).scopes()).isEqualTo(grant.scopes());
    }

    @Test
    void noAccessStaysNoAccess() {
        var grant = grantOf(scope(BUCKET, "logs/", SharePermission.WRITE));

        assertThat(grant.intersect(Grant.NONE).scopes()).isEmpty();
        assertThat(Grant.NONE.intersect(grant).scopes()).isEmpty();
    }

    /** NONE permits nothing and UNRESTRICTED permits everything, so they must not be equal. */
    @Test
    void theTwoIdentitiesAreDistinct() {
        assertThat(Grant.UNRESTRICTED.isUnrestricted()).isTrue();
        assertThat(Grant.NONE.isUnrestricted()).isFalse();
        assertThat(Grant.NONE).isNotEqualTo(Grant.UNRESTRICTED);
    }

    // --- several scopes a side -----------------------------------------------------------------

    @Test
    void everyPairIsConsidered() {
        var token =
                grantOf(scope(BUCKET, "logs/", SharePermission.FULL), scope("other-bucket", "", SharePermission.FULL));
        var share = grantOf(scope(BUCKET, "", SharePermission.READ));

        assertThat(token.intersect(share).scopes()).containsExactly(scope(BUCKET, "logs/", SharePermission.READ));
    }

    // --- the connection scope, expressed through the same operation ----------------------------

    /**
     * A scope naming a prefix but no bucket keeps that prefix. It used to be dropped in favour of
     * the connection's own, which handed back a grant wider than the row it was built from.
     */
    @Test
    void aPrefixWithoutABucketSurvivesNarrowing() {
        var grant = grantOf(scope("", "logs/", SharePermission.READ)).within(BucketPath.parse(BUCKET + "/projects/"));

        assertThat(grant.scopes()).isEmpty();
    }

    @Test
    void aPrefixWithoutABucketNarrowsToTheConnectionsBucket() {
        var grant = grantOf(scope("", "projects/alpha/", SharePermission.READ))
                .within(BucketPath.parse(BUCKET + "/projects/"));

        assertThat(grant.scopes()).containsExactly(scope(BUCKET, "projects/alpha/", SharePermission.READ));
    }
}
