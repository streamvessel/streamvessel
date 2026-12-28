package com.streamvessel.be.controller.dto;

import java.util.List;

/**
 * One page of a listing.
 *
 * @param nextContinuationToken pass back as {@code continuationToken} for the next page; null on
 *                              the last page
 */
public record ListPageDto(List<S3ObjectBrief> items, String nextContinuationToken) {}
