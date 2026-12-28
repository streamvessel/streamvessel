package com.streamvessel.be.service.storage;

import java.util.List;
import java.util.function.Supplier;
import org.springframework.core.NestedExceptionUtils;

/**
 * SDK-agnostic storage error. {@code SERVICE} means the backend returned an error
 * response (and carries its error code); {@code CLIENT} means a client-side failure
 * with no service response (e.g. an unknown host, or a provider like IDrive e2 that
 * does not implement an API at all).
 *
 * Callers branch on {@link Kind} without importing an SDK exception type — this is
 * the seam that keeps the connection-test error mapping and the IDrive e2 CORS
 * special-case behaviour-preserving across the v1 → v2 swap.
 */
public class StorageException extends RuntimeException {

    /** The error code of a storage call nobody answered: refused or timed out. */
    private static final String UNREACHABLE_CODE = "StorageUnreachable";

    /** The error code of a storage host that does not resolve. */
    private static final String UNKNOWN_HOST_CODE = "UnknownHost";

    /** The error code of a storage host whose TLS certificate was refused. */
    private static final String TLS_FAILED_CODE = "StorageTlsFailed";

    public enum Kind {
        SERVICE,
        CLIENT
    }

    /** Why a {@link Kind#CLIENT} failure got no answer from the provider. */
    public enum ClientCause {
        UNKNOWN_HOST,
        /** The connection was refused, had no route, or timed out. */
        UNREACHABLE,
        /** The TLS handshake failed, typically on a certificate the JVM does not trust. */
        TLS,
        OTHER
    }

    /** The service whose call failed. A role connection calls STS before the storage itself. */
    public enum FailedService {
        STORAGE,
        STS
    }

    /** HTTP 501: the standard S3 signal that a provider does not implement the requested operation. */
    private static final int HTTP_NOT_IMPLEMENTED = 501;

    private final Kind kind;
    private final String errorCode;
    private final int statusCode;
    private final ClientCause clientCause;
    private final RegionMismatch regionMismatch;
    private final String providerMessage;
    /** Set on the copy {@link #withOwnerAccountMasked()} makes, whose cause is the unmasked original. */
    private final boolean ownerAccountMasked;

    private final FailedService failedService;
    /** On an STS failure, whether the user named the STS endpoint, so a host that never answered is theirs to fix. */
    private final boolean stsEndpointNamed;

    /** What the owner's account is called, masked for anyone else; see {@link #namingOwner}. */
    private final List<String> ownerNames;

    private StorageException(
            Kind kind,
            String errorCode,
            int statusCode,
            ClientCause clientCause,
            RegionMismatch regionMismatch,
            String message,
            String providerMessage,
            Throwable cause,
            boolean ownerAccountMasked,
            FailedService failedService,
            boolean stsEndpointNamed,
            List<String> ownerNames) {
        super(message, cause);
        this.ownerNames = ownerNames;
        this.failedService = failedService;
        this.stsEndpointNamed = stsEndpointNamed;
        this.providerMessage = providerMessage;
        this.ownerAccountMasked = ownerAccountMasked;
        this.kind = kind;
        this.errorCode = errorCode;
        this.statusCode = statusCode;
        this.clientCause = clientCause;
        this.regionMismatch = regionMismatch;
    }

    /** The backend returned an error response carrying {@code errorCode} and HTTP {@code statusCode}. */
    public static StorageException service(String errorCode, int statusCode, String message, Throwable cause) {
        return service(errorCode, statusCode, message, cause, null);
    }

    /** As {@link #service(String, int, String, Throwable)}, with the region mismatch the refusal names, or null. */
    public static StorageException service(
            String errorCode, int statusCode, String message, Throwable cause, RegionMismatch regionMismatch) {
        return service(errorCode, statusCode, message, null, cause, regionMismatch);
    }

    /** As above, where {@code providerMessage} is the provider's own text, or null when it sent none. */
    public static StorageException service(
            String errorCode,
            int statusCode,
            String message,
            String providerMessage,
            Throwable cause,
            RegionMismatch regionMismatch) {
        return new StorageException(
                Kind.SERVICE,
                errorCode,
                statusCode,
                null,
                regionMismatch,
                message,
                providerMessage,
                cause,
                false,
                FailedService.STORAGE,
                false,
                List.of());
    }

    /** A client-side failure with no service response; {@code unknownHost} flags a bad endpoint. */
    public static StorageException client(boolean unknownHost, String message, Throwable cause) {
        return client(unknownHost ? ClientCause.UNKNOWN_HOST : ClientCause.OTHER, message, cause);
    }

    public static StorageException client(ClientCause clientCause, String message, Throwable cause) {
        return new StorageException(
                Kind.CLIENT,
                null,
                0,
                clientCause,
                null,
                message,
                null,
                cause,
                false,
                FailedService.STORAGE,
                false,
                List.of());
    }

    /**
     * This failure, marked as STS's.
     *
     * @param stsEndpointNamed whether the user named the STS endpoint, which decides whether a
     *     no-answer failure is put on the {@code stsEndpoint} field
     */
    public StorageException fromSts(boolean stsEndpointNamed) {
        return copy(
                getMessage(),
                providerMessage,
                getCause(),
                ownerAccountMasked,
                FailedService.STS,
                stsEndpointNamed,
                ownerNames);
    }

    /**
     * This failure, whose text may name the owner's account by one of {@code ownerNames}. An AWS account id
     * is recognised by its form; a name with no form of its own has to be told.
     */
    public StorageException namingOwner(List<String> ownerNames) {
        return copy(
                getMessage(),
                providerMessage,
                getCause(),
                ownerAccountMasked,
                failedService,
                stsEndpointNamed,
                List.copyOf(ownerNames));
    }

    public FailedService getFailedService() {
        return failedService;
    }

    public boolean isStsEndpointNamed() {
        return stsEndpointNamed;
    }

    private StorageException copy(
            String message,
            String providerMessage,
            Throwable cause,
            boolean ownerAccountMasked,
            FailedService failedService,
            boolean stsEndpointNamed,
            List<String> ownerNames) {
        return new StorageException(
                kind,
                errorCode,
                statusCode,
                clientCause,
                regionMismatch,
                message,
                providerMessage,
                cause,
                ownerAccountMasked,
                failedService,
                stsEndpointNamed,
                ownerNames);
    }

    /** Set when the provider refused the request for its signing region; null on every other failure. */
    public RegionMismatch getRegionMismatch() {
        return regionMismatch;
    }

    public Kind getKind() {
        return kind;
    }

    /** Provider error code for {@link Kind#SERVICE} errors; {@code null} otherwise. */
    public String getErrorCode() {
        return errorCode;
    }

    /** HTTP status for {@link Kind#SERVICE} errors; {@code 0} for {@link Kind#CLIENT} (no response). */
    public int getStatusCode() {
        return statusCode;
    }

    /** True when a {@link Kind#CLIENT} error was caused by an unresolvable endpoint host. */
    public boolean isUnknownHost() {
        return clientCause == ClientCause.UNKNOWN_HOST;
    }

    public boolean isUnreachable() {
        return clientCause == ClientCause.UNREACHABLE;
    }

    public boolean isTlsFailure() {
        return clientCause == ClientCause.TLS;
    }

    /** The error code clients get for a {@link Kind#CLIENT} failure: the provider never answered. */
    public String noAnswerCode() {
        return noAnswerCode(clientCause);
    }

    /** The error code clients get when a call got no answer for {@code cause}. */
    public static String noAnswerCode(ClientCause cause) {
        return switch (cause) {
            case UNKNOWN_HOST -> UNKNOWN_HOST_CODE;
            case TLS -> TLS_FAILED_CODE;
            case UNREACHABLE, OTHER -> UNREACHABLE_CODE;
        };
    }

    /**
     * True when the provider signalled that it does not implement the requested operation — HTTP 501,
     * whose error code is {@code NotImplemented} on AWS S3 (some S3-compatible backends use
     * {@code XNotImplemented}). This is the one CORS failure safe to ignore: such providers accept all
     * origins by default, so there is nothing to configure. Every other failure is genuine.
     */
    public boolean isNotImplemented() {
        return statusCode == HTTP_NOT_IMPLEMENTED
                || "NotImplemented".equals(errorCode)
                || "XNotImplemented".equals(errorCode);
    }

    /** What the provider answered, for the user to read; null for a {@link Kind#CLIENT} failure. */
    public ProviderError providerError() {
        return kind == Kind.SERVICE ? new ProviderError(statusCode, providerMessage) : null;
    }

    /**
     * This failure as someone other than the connection's owner may see it: the same code, status
     * and region, with the owner's account and principal names masked in both messages (see
     * {@link OwnerAccountMask}), caused by the original. A client failure carries no provider text
     * and comes back as is, and so does a copy already masked.
     */
    public StorageException withOwnerAccountMasked() {
        if (kind != Kind.SERVICE || ownerAccountMasked) {
            return this;
        }
        return copy(
                OwnerAccountMask.mask(getMessage(), ownerNames),
                OwnerAccountMask.mask(providerMessage, ownerNames),
                this,
                true,
                failedService,
                stsEndpointNamed,
                ownerNames);
    }

    /**
     * Runs {@code call} for someone acting with the owner's credentials who is not the owner, and
     * rethrows any storage failure {@linkplain #withOwnerAccountMasked() with the owner's account masked}.
     */
    public static <T> T maskingOwnerAccount(Supplier<T> call) {
        try {
            return call.get();
        } catch (StorageException e) {
            throw e.withOwnerAccountMasked();
        }
    }

    /**
     * One log line: the provider's code and status, or the innermost cause of a client failure.
     * Unmasked even on a masked copy, unlike {@link #getMessage()}: logs are the operator's, not the
     * recipient's, so a log line about a storage failure should use this.
     */
    public String summary() {
        if (ownerAccountMasked) {
            return ((StorageException) getCause()).summary();
        }
        return String.valueOf(describe()).replaceAll("[\r\n]+", " ");
    }

    private String describe() {
        if (kind == Kind.SERVICE) {
            String status = errorCode == null ? "HTTP " + statusCode : "%s (HTTP %d)".formatted(errorCode, statusCode);
            return status + ": " + getMessage();
        }
        Throwable root = NestedExceptionUtils.getMostSpecificCause(this);
        return root == this || root == getCause()
                ? getMessage()
                : "%s [root: %s: %s]".formatted(getMessage(), root.getClass().getSimpleName(), root.getMessage());
    }

    /** HTTP 412: the provider's own {@code If-Match}/{@code x-amz-copy-source-if-match} check
     *  rejected a request because the object no longer matches the ETag it was conditioned on. */
    public boolean isPreconditionFailed() {
        return statusCode == 412 || "PreconditionFailed".equals(errorCode);
    }

    /**
     * A conditional write lost: the object is no longer the revision its {@code If-Match} named
     * (412), or, on AWS, another conditional write to the key was under way
     * ({@code ConditionalRequestConflict}, 409). Either way the object was not written, and the
     * caller should read it again before writing.
     */
    public boolean isWriteConflict() {
        return isPreconditionFailed() || "ConditionalRequestConflict".equals(errorCode);
    }

    /**
     * The provider has no such bucket. A code, where there is one, outranks the status; a HEAD's
     * refusal has no code, so its status decides.
     */
    public boolean isNoSuchBucket() {
        return kind == Kind.SERVICE && (errorCode == null ? statusCode == 404 : "NoSuchBucket".equals(errorCode));
    }

    /**
     * The storage denied access. A code, where there is one, outranks the status:
     * {@code InvalidAccessKeyId} is a 403 too. A refused key trade (STS) is not a denial by the
     * storage: the keys were never issued.
     */
    public boolean isAccessDenied() {
        return kind == Kind.SERVICE
                && failedService != FailedService.STS
                && (errorCode == null ? statusCode == 403 : "AccessDenied".equals(errorCode));
    }

    /**
     * The upload id this call named is not open any more — completed, aborted, or reaped. A stale
     * id can come back as a bare 404 with no error code at all, depending on the provider.
     */
    public boolean isNoSuchUpload() {
        return "NoSuchUpload".equals(errorCode)
                || (statusCode == 404 && (errorCode == null || "NotFound".equals(errorCode)));
    }
}
