package com.streamvessel.be.controller.dto;

/** Body for a refused CloudWatch reading — carries the sentence the Maintenance page shows,
 *  which names the region that was queried rather than asserting why it answered nothing. */
public record BucketMetricsErrorResponse(int status, String error, String message) {}
