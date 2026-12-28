package com.streamvessel.be.service.storage;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import java.util.List;

/**
 * One page of a prefix listing.
 *
 * @param nextContinuationToken {@code null} when the listing is exhausted.
 */
public record ObjectPage(List<S3ObjectBrief> objects, List<String> commonPrefixes, String nextContinuationToken) {}
