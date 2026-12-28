package com.streamvessel.be.service.storage;

import java.util.function.UnaryOperator;
import software.amazon.awssdk.awscore.exception.AwsErrorDetails;
import software.amazon.awssdk.awscore.exception.AwsServiceException;
import software.amazon.awssdk.core.exception.SdkException;

/** Turns a failed call to an AWS service other than S3 (STS, CloudWatch) into a {@link StorageException}. */
public final class AwsServiceFailures {

    private static final int HTTP_TOO_MANY_REQUESTS = 429;

    private AwsServiceFailures() {}

    /**
     * A refusal keeps the service's status and text; no answer keeps its cause. These services answer
     * throttling with a 400, reported as the 429 it is, so clients retry it. A 5xx stays one: the service
     * failed, and clients retry that too.
     *
     * @param codeOf the code clients get for the service's own code
     */
    public static StorageException toStorageException(SdkException e, UnaryOperator<String> codeOf) {
        if (!(e instanceof AwsServiceException service)) {
            return StorageException.client(V2StorageGateway.clientCauseOf(e), e.getMessage(), e);
        }
        AwsErrorDetails details = service.awsErrorDetails();
        String code = details == null ? null : details.errorCode();
        boolean throttled = service.isThrottlingException() && service.statusCode() < 500;
        return StorageException.service(
                code == null ? null : codeOf.apply(code),
                throttled ? HTTP_TOO_MANY_REQUESTS : service.statusCode(),
                e.getMessage(),
                details == null ? null : details.errorMessage(),
                e,
                null);
    }
}
