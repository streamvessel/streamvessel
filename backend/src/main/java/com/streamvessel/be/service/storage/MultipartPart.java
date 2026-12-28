package com.streamvessel.be.service.storage;

/** One uploaded part: its 1-based number and the ETag S3 returned for it. The backend never sees
 *  the part bytes — the browser PUTs them straight to the provider and reports this back. */
public record MultipartPart(int partNumber, String eTag) {}
