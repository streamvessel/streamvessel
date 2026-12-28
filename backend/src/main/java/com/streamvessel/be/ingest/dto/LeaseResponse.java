package com.streamvessel.be.ingest.dto;

import java.util.List;

/**
 * @param slots the slots minted by this call only, topping the instance up to {@code max}; empty
 *              when it already holds that many unexpired ones
 * @param max   the most unexpired slots this instance may hold
 */
public record LeaseResponse(List<UploadResponse> slots, int max) {}
