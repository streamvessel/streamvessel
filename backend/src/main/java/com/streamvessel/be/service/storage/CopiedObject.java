package com.streamvessel.be.service.storage;

import java.util.Date;

/**
 * What a copy wrote at its destination.
 *
 * @param versionId the version the copy made, or null where the bucket is not versioning and the
 *     provider sent none
 * @param eTag the new object's ETag, exactly as sent, or null when the provider sent none
 */
public record CopiedObject(Date lastModified, String versionId, String eTag) {}
