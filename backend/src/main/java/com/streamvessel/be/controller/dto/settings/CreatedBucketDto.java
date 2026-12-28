package com.streamvessel.be.controller.dto.settings;

import com.streamvessel.be.service.CorsOutcome;

/**
 * A bucket just created. {@code region} is the AWS region it was created in, null on a custom
 * endpoint; {@code cors} is the outcome of configuring it for the browser, null when the
 * connection does not ask for CORS or the request carried no origin.
 */
public record CreatedBucketDto(String name, String region, CorsOutcome cors) {}
