package com.streamvessel.be.ee.provider.lookup;

import com.streamvessel.be.provider.federation.FederatedKeysException;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageException.ClientCause;
import com.streamvessel.be.service.storage.V2StorageGateway;
import lombok.Getter;

/**
 * The lookup key could not read the provider's storage, so nothing about the user is known and no trade may go ahead.
 * {@link #getKind()} says why, and so whether retrying can help.
 */
@Getter
public class ProviderLookupFailedException extends FederatedKeysException {

    public enum Kind {
        /** The provider's storage never answered; {@link #getClientCause()} says why. */
        NO_ANSWER,
        /** The provider's storage host is on a private address not listed in {@code provider.storage-hosts}. */
        ENDPOINT_NOT_ALLOWED,
        /** The provider's storage refused the lookup: its token's trade, or the traded keys' calls. */
        LOOKUP_REFUSED,
        /** The provider's storage answered something the lookup does not understand. */
        UNEXPECTED_ANSWER
    }

    public static final String LOOKUP_REFUSED_CODE = "ProviderLookupRefused";
    public static final String ENDPOINT_NOT_ALLOWED_CODE = "ProviderLookupEndpointNotAllowed";
    public static final String LOOKUP_FAILED_CODE = "ProviderLookupFailed";

    private final Kind kind;
    /** Why the provider's storage never answered, for {@link Kind#NO_ANSWER}; null otherwise. */
    private final ClientCause clientCause;

    private ProviderLookupFailedException(String message, Kind kind, ClientCause clientCause, Throwable cause) {
        super(message, cause);
        this.kind = kind;
        this.clientCause = clientCause;
    }

    public static ProviderLookupFailedException unreachable(String what, Throwable cause) {
        String message = "The provider's storage did not answer " + what + ": " + cause.getMessage();
        if (isRefusedHost(cause)) {
            return new ProviderLookupFailedException(message, Kind.ENDPOINT_NOT_ALLOWED, null, cause);
        }
        return new ProviderLookupFailedException(message, Kind.NO_ANSWER, V2StorageGateway.clientCauseOf(cause), cause);
    }

    public static ProviderLookupFailedException lookupRefused(String what, int status, String body) {
        return new ProviderLookupFailedException(answered(what, status, body), Kind.LOOKUP_REFUSED, null, null);
    }

    public static ProviderLookupFailedException unexpected(String what, int status, String body) {
        return new ProviderLookupFailedException(answered(what, status, body), Kind.UNEXPECTED_ANSWER, null, null);
    }

    @Override
    public String errorCode() {
        return switch (kind) {
            case NO_ANSWER -> StorageException.noAnswerCode(clientCause);
            case ENDPOINT_NOT_ALLOWED -> ENDPOINT_NOT_ALLOWED_CODE;
            case LOOKUP_REFUSED -> LOOKUP_REFUSED_CODE;
            case UNEXPECTED_ANSWER -> LOOKUP_FAILED_CODE;
        };
    }

    /** A host the SSRF guard refused; it is also an {@code UnknownHostException}, so it is checked first. */
    private static boolean isRefusedHost(Throwable cause) {
        for (Throwable link = cause; link != null; link = link.getCause()) {
            if (link instanceof StorageEndpointPolicy.RefusedHost) {
                return true;
            }
        }
        return false;
    }

    private static String answered(String what, int status, String body) {
        String excerpt = body.length() > 300 ? body.substring(0, 300) + "..." : body;
        return "The provider's storage answered " + what + " with " + status + ": " + excerpt;
    }
}
