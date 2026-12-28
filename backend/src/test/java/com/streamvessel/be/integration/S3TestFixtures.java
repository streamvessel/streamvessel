package com.streamvessel.be.integration;

import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.NoSuchBucketException;

/** Shared S3 bucket fixtures — replaces the per-class create-and-purge loops. */
public final class S3TestFixtures {

    private S3TestFixtures() {}

    /** Ensures the bucket exists and is empty. */
    public static void freshBucket(S3Client s3, String bucket) {
        if (!bucketExists(s3, bucket)) {
            s3.createBucket(b -> b.bucket(bucket));
        }
        s3.listObjectsV2Paginator(b -> b.bucket(bucket))
                .contents()
                .forEach(o -> s3.deleteObject(b -> b.bucket(bucket).key(o.key())));
    }

    private static boolean bucketExists(S3Client s3, String bucket) {
        try {
            s3.headBucket(b -> b.bucket(bucket));
            return true;
        } catch (NoSuchBucketException e) {
            return false;
        }
    }
}
