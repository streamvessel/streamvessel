package com.streamvessel.be.controller.dto;

/**
 * One open multipart upload, as the Maintenance page lists it.
 *
 * @param initiated the provider's start time as an ISO 8601 instant, or the empty string when the
 *                  provider sent none: the page's type declares a string and sorts on it, so null
 *                  would break the table where an empty string reads as age zero.
 */
public record UnfinishedUploadDto(String bucket, String key, String uploadId, String initiated) {}
