package com.streamvessel.be.controller.advice;

import com.streamvessel.be.controller.dto.BucketCreationErrorResponse;
import com.streamvessel.be.controller.dto.BucketMetricsErrorResponse;
import com.streamvessel.be.controller.dto.MultipartUploadErrorResponse;
import com.streamvessel.be.controller.dto.error.CodedErrorResponse;
import com.streamvessel.be.controller.dto.error.ErrorResponse;
import com.streamvessel.be.provider.federation.FederatedConnectionLockedException;
import com.streamvessel.be.provider.federation.FederatedKeysUnavailableException;
import com.streamvessel.be.security.SecretDecryptionException;
import com.streamvessel.be.service.BucketCreationException;
import com.streamvessel.be.service.BucketMetricsException;
import com.streamvessel.be.service.MultipartUploadException;
import com.streamvessel.be.service.share.InvitationEmailLimitException;
import com.streamvessel.be.service.versioning.ScopedConnectionException;
import java.time.Clock;
import java.time.Duration;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/**
 * Answers the exceptions that need nothing but a status and a body: the message, and an
 * {@code errorCode} or the storage's own code for the client to act on. An exception answered one way
 * on some routes only, or one that needs more work, has an advice of its own.
 *
 * What only the user or an administrator can fix is a 4xx, because the web app retries every 5xx.
 */
@RestControllerAdvice
@RequiredArgsConstructor
public class RefusalAdvice {

    private static final String CONNECTION_FIELD = "connection";

    private final Clock clock;

    /** A whole-bucket setting asked through a connection scoped to a folder. */
    @ExceptionHandler(ScopedConnectionException.class)
    public ResponseEntity<ErrorResponse> scopedConnection(ScopedConnectionException e) {
        return coded(HttpStatus.FORBIDDEN, ScopedConnectionException.ERROR_CODE, e.getMessage(), null, "bucket");
    }

    @ExceptionHandler(FederatedConnectionLockedException.class)
    public ResponseEntity<ErrorResponse> locked(FederatedConnectionLockedException e) {
        return coded(
                HttpStatus.FORBIDDEN,
                FederatedConnectionLockedException.ERROR_CODE,
                "Your storage provider manages this connection, so it cannot be changed or removed here.",
                e.getConnectionId(),
                CONNECTION_FIELD);
    }

    @ExceptionHandler(FederatedKeysUnavailableException.class)
    public ResponseEntity<ErrorResponse> keysUnavailable(FederatedKeysUnavailableException e) {
        return coded(
                HttpStatus.SERVICE_UNAVAILABLE,
                FederatedKeysUnavailableException.ERROR_CODE,
                "Keys for this connection could not be fetched from your storage provider.",
                e.getConnectionId(),
                CONNECTION_FIELD);
    }

    /** The invitation was not emailed again; the share stays valid. */
    @ExceptionHandler(InvitationEmailLimitException.class)
    public ResponseEntity<ErrorResponse> invitationEmailLimit(InvitationEmailLimitException e) {
        CodedErrorResponse body = new CodedErrorResponse();
        body.setHttpStatus(HttpStatus.TOO_MANY_REQUESTS.value());
        body.setMessage("The invitation was not emailed: it has been sent the most times allowed today."
                + " The share stays active.");
        body.setErrorCode(InvitationEmailLimitException.ERROR_CODE);
        long seconds = Math.max(
                1, Duration.between(clock.instant(), e.getResendAvailableAt()).toSeconds());
        return ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS)
                .header(HttpHeaders.RETRY_AFTER, Long.toString(seconds))
                .body(body);
    }

    /**
     * 409, not the 422 a wrong key just submitted gets: here the stored key cannot be read. Not logged,
     * since {@code ConnectionSecrets} already did, with the ids.
     */
    @ExceptionHandler(SecretDecryptionException.class)
    public ResponseEntity<ErrorResponse> unreadableSecret(SecretDecryptionException e) {
        return coded(
                HttpStatus.CONFLICT,
                SecretDecryptionException.ERROR_CODE,
                "The stored secret key for this connection could not be read. Please re-enter it.",
                e.getConnectionId(),
                "secretKey");
    }

    @ExceptionHandler(MultipartUploadException.class)
    public ResponseEntity<MultipartUploadErrorResponse> multipartUpload(MultipartUploadException e) {
        HttpStatusCode status = e.getStatusCode();
        return ResponseEntity.status(status)
                .body(new MultipartUploadErrorResponse(status.value(), reasonPhrase(status), e.getS3ErrorCode()));
    }

    @ExceptionHandler(BucketCreationException.class)
    public ResponseEntity<BucketCreationErrorResponse> bucketCreation(BucketCreationException e) {
        HttpStatusCode status = e.getStatusCode();
        return ResponseEntity.status(status)
                .body(new BucketCreationErrorResponse(status.value(), reasonPhrase(status), e.getS3ErrorCode()));
    }

    @ExceptionHandler(BucketMetricsException.class)
    public ResponseEntity<BucketMetricsErrorResponse> bucketMetrics(BucketMetricsException e) {
        HttpStatusCode status = e.getStatusCode();
        return ResponseEntity.status(status)
                .body(new BucketMetricsErrorResponse(status.value(), reasonPhrase(status), e.getMessage()));
    }

    /** The status's name, or its number when it has none. */
    private static String reasonPhrase(HttpStatusCode status) {
        HttpStatus known = HttpStatus.resolve(status.value());
        return known != null ? known.getReasonPhrase() : String.valueOf(status.value());
    }

    private static ResponseEntity<ErrorResponse> coded(
            HttpStatus status, String errorCode, String message, UUID connectionId, String field) {
        return ResponseEntity.status(status)
                .body(CodedErrorResponse.of(status, errorCode, message, connectionId, field));
    }
}
