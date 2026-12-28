package com.streamvessel.be.util;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/**
 * Mirrors {@code bucket-path.spec.ts} in the web app's {@code @stream-vessel/s3-endpoint-kit}. The
 * client normalises a typed path with that implementation and the server re-parses the result with
 * this one; a disagreement between the two would store a scope the user did not type.
 */
class BucketPathTest {

    @Test
    void emptyInputNamesNoBucket() {
        assertThat(BucketPath.parse("")).isEqualTo(BucketPath.NONE);
        assertThat(BucketPath.parse(null)).isEqualTo(BucketPath.NONE);
        assertThat(BucketPath.NONE.isScoped()).isFalse();
    }

    @Test
    void bucketOnly() {
        assertThat(BucketPath.parse("mybucket")).isEqualTo(new BucketPath("mybucket", ""));
        assertThat(BucketPath.parse("mybucket").isScoped()).isTrue();
    }

    @Test
    void trailingSlashIsBucketOnly() {
        assertThat(BucketPath.parse("mybucket/")).isEqualTo(new BucketPath("mybucket", ""));
    }

    @Test
    void splitsOnFirstSlash() {
        assertThat(BucketPath.parse("mybucket/team/projectA/")).isEqualTo(new BucketPath("mybucket", "team/projectA/"));
    }

    @Test
    void stripsS3Scheme() {
        assertThat(BucketPath.parse("s3://mybucket/team/")).isEqualTo(new BucketPath("mybucket", "team/"));
    }

    @Test
    void stripsLeadingSlashes() {
        assertThat(BucketPath.parse("///mybucket/team/")).isEqualTo(new BucketPath("mybucket", "team/"));
    }

    @Test
    void trimsWhitespace() {
        assertThat(BucketPath.parse("  mybucket/team/  ")).isEqualTo(new BucketPath("mybucket", "team/"));
    }

    @Test
    void normalizeReturnsEmptyForAnythingNamingNoBucket() {
        assertThat(BucketPath.normalize("")).isEmpty();
        assertThat(BucketPath.normalize(null)).isEmpty();
        assertThat(BucketPath.normalize("   ")).isEmpty();
    }

    @Test
    void normalizeStripsSchemeAndLeadingSlashes() {
        assertThat(BucketPath.normalize("s3://mybucket/team")).isEqualTo("mybucket/team/");
    }

    @Test
    void normalizeGivesANonEmptyPrefixExactlyOneTrailingSlash() {
        assertThat(BucketPath.normalize("mybucket/a/b/c")).isEqualTo("mybucket/a/b/c/");
        assertThat(BucketPath.normalize("mybucket/a/b/c/")).isEqualTo("mybucket/a/b/c/");
    }

    @Test
    void normalizeLeavesABucketWithoutAPrefixUnslashed() {
        assertThat(BucketPath.normalize("mybucket")).isEqualTo("mybucket");
        assertThat(BucketPath.normalize("mybucket/")).isEqualTo("mybucket");
    }

    /** {@code parse} mirrors the web app and keeps the prefix as typed; the stored form adds the
     *  slash, and anything asking S3 about the scope has to ask about that form. */
    @Test
    void canonicalPutsThePrefixInItsStoredForm() {
        assertThat(BucketPath.parse("mybucket/team").canonical()).isEqualTo(new BucketPath("mybucket", "team/"));
        assertThat(BucketPath.parse("mybucket/team/").canonical()).isEqualTo(new BucketPath("mybucket", "team/"));
        assertThat(BucketPath.parse("mybucket").canonical()).isEqualTo(new BucketPath("mybucket", ""));
    }
}
