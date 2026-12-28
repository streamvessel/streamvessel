package com.streamvessel.be.controller.dto.settings;

/**
 * The body of POST /api/s3/connections/{connectionId}/buckets. On an AWS connection {@code region}
 * picks where the bucket goes; null or blank means the region the endpoint names, or us-east-1 on
 * the global endpoint. On a custom endpoint it is the LocationConstraint sent as given, and null or
 * blank sends none. A blank or missing name is refused as {@code InvalidBucketName} like any other
 * invalid one, so it carries no bean-validation constraint.
 */
public record CreateBucketRequest(String name, String region) {}
