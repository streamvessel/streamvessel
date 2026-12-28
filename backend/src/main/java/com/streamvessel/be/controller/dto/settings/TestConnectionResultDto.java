package com.streamvessel.be.controller.dto.settings;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.streamvessel.be.service.CorsStatus;
import com.streamvessel.be.service.model.Bucket;
import com.streamvessel.be.service.model.ConnectionTestResult;
import java.util.List;

/**
 * What a successful connection test answers, discriminated by {@code mode}: {@code unscoped}
 * carries the bucket listing, {@code scoped} carries the one bucket and prefix that were probed.
 * A whole-bucket scope keeps {@code prefix} present and empty — only the other mode's fields drop.
 * A scoped test also carries its bucket's {@code corsStatus}, and {@code corsError} when that is FAILED.
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record TestConnectionResultDto(
        String mode, List<Bucket> buckets, String bucket, String prefix, CorsStatus corsStatus, String corsError) {

    public static TestConnectionResultDto from(ConnectionTestResult result) {
        return new TestConnectionResultDto(
                result.getMode(),
                result.getBuckets(),
                result.getBucket(),
                result.getPrefix(),
                result.getCorsStatus(),
                result.getCorsError());
    }
}
