package com.streamvessel.be.service.share;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.repository.entity.SharePermission;
import com.streamvessel.be.util.BucketPath;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;

/**
 * The two answers a client gets instead of the scoping rules themselves: where to start browsing
 * ({@link Grant#bucketPath()}) and what it may do on a given row
 * ({@link Grant#effectivePermission}).
 */
class GrantTest {

    private static final String BUCKET = "acme-media";

    private static Grant grantOf(ShareScope... scopes) {
        return new Grant(List.of(scopes));
    }

    private static ShareScope scope(String bucket, String prefix, SharePermission permission) {
        return new ShareScope(bucket, prefix, permission);
    }

    // --- bucketPath: the root the explorer opens at ------------------------------------------

    @Test
    void oneScopeOnAPrefix_rootsAtThatFolder() {
        var grant = grantOf(scope(BUCKET, "projects/alpha", SharePermission.READ));

        assertThat(grant.bucketPath()).contains("acme-media/projects/alpha/");
    }

    @Test
    void oneScopeOnAWholeBucket_rootsAtTheBucket() {
        var grant = grantOf(scope(BUCKET, "", SharePermission.READ));

        assertThat(grant.bucketPath()).contains("acme-media");
    }

    @Test
    void severalPrefixesInOneBucket_rootAtTheBucket() {
        // Listing there shows only the folders leading to each grant, so nothing is over-exposed.
        var grant = grantOf(
                scope(BUCKET, "projects/alpha", SharePermission.READ), scope(BUCKET, "reports", SharePermission.FULL));

        assertThat(grant.bucketPath()).contains("acme-media");
    }

    @Test
    void scopesAcrossBuckets_haveNoSingleRoot() {
        var grant = grantOf(scope(BUCKET, "", SharePermission.READ), scope("other-bucket", "", SharePermission.READ));

        assertThat(grant.bucketPath()).isEmpty();
    }

    @Test
    void aWholeConnectionScope_hasNoSingleRoot() {
        var grant = grantOf(scope("", "", SharePermission.FULL));

        assertThat(grant.bucketPath()).isEmpty();
    }

    // --- effectivePermission: what the client may do on a row ----------------------------------

    @Test
    void aKeyInsideTheScope_reportsItsLevel() {
        var grant = grantOf(scope(BUCKET, "projects/alpha", SharePermission.WRITE));

        assertThat(grant.effectivePermission(BUCKET, "projects/alpha/clip.mp4")).isEqualTo(SharePermission.WRITE);
    }

    @Test
    void overlappingScopes_reportTheMostPermissive() {
        var grant = grantOf(scope(BUCKET, "", SharePermission.READ), scope(BUCKET, "drop", SharePermission.FULL));

        assertThat(grant.effectivePermission(BUCKET, "drop/old.mp4")).isEqualTo(SharePermission.FULL);
        assertThat(grant.effectivePermission(BUCKET, "keep/old.mp4")).isEqualTo(SharePermission.READ);
    }

    @Test
    void aFolderOnTheChainAboveTheGrant_reportsNothing() {
        // Browsable so the recipient can navigate down, but no action is permitted there.
        var grant = grantOf(scope(BUCKET, "projects/alpha", SharePermission.FULL));

        assertThat(grant.effectivePermission(BUCKET, "projects/")).isNull();
    }

    @Test
    void aSiblingSharingALiteralPrefix_reportsNothing() {
        var grant = grantOf(scope(BUCKET, "projects/alpha", SharePermission.FULL));

        assertThat(grant.effectivePermission(BUCKET, "projects/alpha-secret/leak.mp4"))
                .isNull();
    }

    @Test
    void anotherBucket_reportsNothing() {
        var grant = grantOf(scope(BUCKET, "", SharePermission.FULL));

        assertThat(grant.effectivePermission("private-bucket", "anything")).isNull();
    }

    // --- an owner's own connection scope, expressed as a grant ---------------------------------

    /** FULL because the restriction is about where the owner may go, not about what they may do. */
    @Test
    void aConnectionScopeGrantsEverythingInsideItAndNothingOutside() {
        var grant = Grant.ofConnectionScope(BucketPath.parse("acme-media/projects/alpha/"));

        assertThat(grant.effectivePermission(BUCKET, "projects/alpha/clip.mp4")).isEqualTo(SharePermission.FULL);
        assertThat(grant.effectivePermission(BUCKET, "projects/beta/clip.mp4")).isNull();
        assertThat(grant.effectivePermission("other-bucket", "projects/alpha/clip.mp4"))
                .isNull();
    }

    @Test
    void aConnectionScopedToAWholeBucketCoversAllOfIt() {
        var grant = Grant.ofConnectionScope(BucketPath.parse("acme-media"));

        assertThat(grant.effectivePermission(BUCKET, "anything")).isEqualTo(SharePermission.FULL);
        assertThat(grant.grantedBuckets()).contains(Set.of(BUCKET));
    }

    // --- a grant cannot outrun the connection it is on -----------------------------------------

    private static Grant within(String connectionScope, ShareScope... scopes) {
        return grantOf(scopes).within(BucketPath.parse(connectionScope));
    }

    /**
     * The connection scope is normalised inside, not trusted from the caller. Unslashed, a raw
     * {@code startsWith} would let {@code projects/alpha} keep a share on
     * {@code projects/alpha-secret/}.
     */
    @Test
    void anUnslashedConnectionScopeStillDoesNotAdmitASibling() {
        var grant = within(BUCKET + "/projects/alpha", scope(BUCKET, "projects/alpha-secret", SharePermission.FULL));

        assertThat(grant.scopes()).isEmpty();
    }

    @Test
    void aShareWiderThanTheConnectionNarrowsToTheConnection() {
        var grant = within(BUCKET + "/projects/alpha/", scope(BUCKET, "", SharePermission.FULL));

        assertThat(grant.bucketPath()).contains(BUCKET + "/projects/alpha/");
        assertThat(grant.effectivePermission(BUCKET, "projects/alpha/clip.mp4")).isEqualTo(SharePermission.FULL);
        assertThat(grant.effectivePermission(BUCKET, "elsewhere/clip.mp4")).isNull();
    }

    @Test
    void aShareInsideTheConnectionIsUntouched() {
        var grant = within(BUCKET + "/projects/", scope(BUCKET, "projects/alpha", SharePermission.READ));

        assertThat(grant.bucketPath()).contains(BUCKET + "/projects/alpha/");
    }

    @Test
    void aShareOfAnotherBucketDisappears() {
        var grant = within(BUCKET + "/projects/alpha/", scope("other-bucket", "", SharePermission.FULL));

        assertThat(grant.scopes()).isEmpty();
    }

    @Test
    void aShareOnADisjointPrefixDisappears() {
        var grant = within(BUCKET + "/projects/alpha/", scope(BUCKET, "projects/beta", SharePermission.FULL));

        assertThat(grant.scopes()).isEmpty();
    }

    /** A whole-connection share means the connection, so it resolves to the connection's scope. */
    @Test
    void aWholeConnectionShareTakesTheConnectionScope() {
        var grant = within(BUCKET + "/projects/alpha/", scope("", "", SharePermission.WRITE));

        assertThat(grant.bucketPath()).contains(BUCKET + "/projects/alpha/");
        assertThat(grant.effectivePermission(BUCKET, "projects/alpha/x")).isEqualTo(SharePermission.WRITE);
        assertThat(grant.effectivePermission("other-bucket", "x")).isNull();
    }

    @Test
    void anUnscopedConnectionLeavesTheGrantAlone() {
        var scopes = grantOf(scope("any-bucket", "any/prefix", SharePermission.READ));

        assertThat(scopes.within(BucketPath.parse(null)).scopes()).isEqualTo(scopes.scopes());
    }

    /**
     * Unrestricted, not empty. An empty grant permits nothing, so a caller that composed this one
     * with another would end up refusing everything on a connection that restricts nothing.
     */
    @Test
    void anUnscopedConnectionYieldsAnUnrestrictedGrant() {
        assertThat(Grant.ofConnectionScope(BucketPath.parse(null)).isUnrestricted())
                .isTrue();
        assertThat(Grant.ofConnectionScope(BucketPath.parse("")).isUnrestricted())
                .isTrue();
    }
}
