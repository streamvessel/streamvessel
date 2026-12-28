package com.streamvessel.be.ee.provider.federation;

import com.streamvessel.be.service.storage.ProviderError;
import java.util.UUID;
import lombok.Getter;
import lombok.RequiredArgsConstructor;
import lombok.experimental.Accessors;
import org.springframework.http.HttpStatus;

/**
 * A bucket from the provider's console does not open on the user's federated connection. The
 * {@link Reason} tells the web app a bad link from a bucket the user cannot see or cannot access.
 */
@Getter
public class BucketNotResolvedException extends RuntimeException {

    @Getter
    @Accessors(fluent = true)
    @RequiredArgsConstructor
    public enum Reason {
        INVALID_BUCKET_NAME(
                HttpStatus.BAD_REQUEST, "InvalidBucketName", "bucket", "The link does not name a valid bucket."),
        NO_FEDERATED_CONNECTION(
                HttpStatus.NOT_FOUND,
                "NoFederatedConnection",
                "connection",
                "Sign in through your storage provider to open its buckets."),
        NO_SUCH_BUCKET(
                HttpStatus.NOT_FOUND, "NoSuchBucket", "bucket", "Your storage provider has no such bucket for you."),
        ACCESS_DENIED(
                HttpStatus.FORBIDDEN, "AccessDenied", "bucket", "Your storage provider refused access to this bucket.");

        private final HttpStatus status;
        private final String errorCode;
        private final String field;
        private final String message;
    }

    private final Reason reason;
    /** Null when no connection was found. */
    private final UUID connectionId;
    /** What the provider answered; null when the refusal came before any storage call. */
    private final ProviderError providerError;

    public BucketNotResolvedException(Reason reason, UUID connectionId, ProviderError providerError) {
        super(reason.errorCode());
        this.reason = reason;
        this.connectionId = connectionId;
        this.providerError = providerError;
    }

    public BucketNotResolvedException(Reason reason) {
        this(reason, null, null);
    }
}
