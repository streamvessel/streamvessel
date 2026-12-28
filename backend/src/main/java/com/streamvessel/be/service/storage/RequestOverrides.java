package com.streamvessel.be.service.storage;

import java.util.function.UnaryOperator;
import software.amazon.awssdk.awscore.AwsRequest;
import software.amazon.awssdk.awscore.AwsRequestOverrideConfiguration;

/** Changes one SDK request's override configuration, keeping what is already set on it. */
final class RequestOverrides {

    private RequestOverrides() {}

    @SuppressWarnings("unchecked")
    static <T extends AwsRequest> T withOverride(
            T request, UnaryOperator<AwsRequestOverrideConfiguration.Builder> change) {
        AwsRequestOverrideConfiguration.Builder override = request.overrideConfiguration()
                .map(AwsRequestOverrideConfiguration::toBuilder)
                .orElseGet(AwsRequestOverrideConfiguration::builder);
        return (T) request.toBuilder()
                .overrideConfiguration(change.apply(override).build())
                .build();
    }
}
