package com.streamvessel.be.controller.advice;

import com.streamvessel.be.controller.dto.error.CodedErrorResponse;
import com.streamvessel.be.controller.dto.error.ErrorResponse;
import com.streamvessel.be.controller.dto.error.FieldError;
import com.streamvessel.be.controller.dto.error.ProviderErrorDto;
import com.streamvessel.be.controller.dto.error.RegionMismatchDto;
import com.streamvessel.be.service.RoleSessionOpener;
import com.streamvessel.be.service.WriteConflictException;
import com.streamvessel.be.service.storage.NameTakenException;
import com.streamvessel.be.service.storage.RegionMismatch;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.azure.AzureRelayLinks;
import com.streamvessel.be.service.versioning.VersioningNotSupportedException;
import jakarta.servlet.http.HttpServletRequest;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/**
 * Logs a storage failure that reached a controller as one line instead of a stack trace. A refusal
 * for the signing region reaches here only when it could not be corrected, because the region was
 * the connection's own choice or the provider refused the corrected one as well.
 */
@Slf4j
@RestControllerAdvice
public class StorageExceptionAdvice {

    /** The error code of an upload onto a taken name by a caller who may only add files. */
    public static final String NAME_TAKEN = "NameTaken";

    /** The error code of a conditional write that lost; see {@link WriteConflictException}. */
    public static final String WRITE_CONFLICT = "WriteConflict";

    /** A relayed link is its own authorization, so its path is never written down. */
    private static String loggedPath(HttpServletRequest request) {
        String relay = request.getContextPath() + AzureRelayLinks.PATH;
        return request.getRequestURI().startsWith(relay) ? relay + "[link]" : request.getRequestURI();
    }

    @ExceptionHandler(StorageException.class)
    public ResponseEntity<ErrorResponse> handle(StorageException e, HttpServletRequest request) {
        log.warn("Storage call failed ({} {}): {}", request.getMethod(), loggedPath(request), e.summary());

        RegionMismatch mismatch = e.getRegionMismatch();
        if (mismatch != null) {
            ErrorResponse body = body(
                    HttpStatus.UNPROCESSABLE_ENTITY,
                    "The storage expects requests signed for region '%s'.".formatted(mismatch.expectedRegion()));
            body.getFieldErrors().add(FieldError.of("region", "WrongRegion"));
            body.setRegionMismatch(new RegionMismatchDto(mismatch.signedRegion(), mismatch.expectedRegion()));
            return respond(body);
        }
        if (e.getKind() == StorageException.Kind.SERVICE) {
            return respond(refusal(e));
        }
        if (e.isUnknownHost() || e.isUnreachable() || e.isTlsFailure()) {
            // An STS the user did not name (AWS's own) is no field of theirs to fix.
            String field = e.getFailedService() == StorageException.FailedService.STS
                    ? RoleSessionOpener.fieldOf(e)
                    : "serviceEndpoint";
            ErrorResponse body = body(HttpStatus.BAD_GATEWAY, noAnswerMessage(e));
            body.getFieldErrors().add(FieldError.of(field, e.noAnswerCode()));
            return respond(body);
        }
        return respond(body(HttpStatus.INTERNAL_SERVER_ERROR, "The storage request failed."));
    }

    /**
     * The object changed since the caller read it, so the write's {@code If-Match} lost. Kept a 412
     * rather than folded into the 422 of other refusals: the web editor answers a 412 with Reload or
     * Overwrite. A conflict the backend found itself, before writing, carries no provider answer.
     */
    @ExceptionHandler(WriteConflictException.class)
    public ResponseEntity<ErrorResponse> handle(WriteConflictException e, HttpServletRequest request) {
        log.warn("Conditional write lost ({} {}): {}", request.getMethod(), request.getRequestURI(), e.summary());
        ErrorResponse body = body(HttpStatus.PRECONDITION_FAILED, "The object changed since it was read.");
        body.getFieldErrors().add(FieldError.of(null, WRITE_CONFLICT));
        e.getStorageFailure().ifPresent(failure -> body.setProvider(ProviderErrorDto.from(failure.providerError())));
        return respond(body);
    }

    /**
     * Turning versioning on in a storage that answered 501. A 422 like any other provider 501, with a
     * code of its own so the web app can say the storage has no versioning.
     */
    @ExceptionHandler(VersioningNotSupportedException.class)
    public ResponseEntity<ErrorResponse> handle(VersioningNotSupportedException e, HttpServletRequest request) {
        log.warn(
                "Versioning not supported ({} {}): {}",
                request.getMethod(),
                request.getRequestURI(),
                e.refusal().summary());
        CodedErrorResponse body = new CodedErrorResponse();
        body.setHttpStatus(HttpStatus.UNPROCESSABLE_ENTITY.value());
        body.setMessage(e.getMessage());
        body.setErrorCode(VersioningNotSupportedException.ERROR_CODE);
        body.getFieldErrors().add(FieldError.of(null, VersioningNotSupportedException.ERROR_CODE));
        body.setProvider(ProviderErrorDto.from(e.refusal().providerError()));
        return respond(body);
    }

    /** Says nothing else about that file. */
    @ExceptionHandler(NameTakenException.class)
    public ResponseEntity<ErrorResponse> handle(NameTakenException e) {
        ErrorResponse body = body(HttpStatus.CONFLICT, "A file with this name is already there.");
        body.getFieldErrors().add(FieldError.of(null, NAME_TAKEN));
        return respond(body);
    }

    private static ErrorResponse refusal(StorageException e) {
        HttpStatus status =
                switch (e.getStatusCode()) {
                    case 403 -> HttpStatus.FORBIDDEN;
                    case 404 -> HttpStatus.NOT_FOUND;
                    case 429 -> HttpStatus.TOO_MANY_REQUESTS;
                    case 501 -> HttpStatus.UNPROCESSABLE_ENTITY;
                    default -> e.getStatusCode() >= 500 ? HttpStatus.BAD_GATEWAY : HttpStatus.UNPROCESSABLE_ENTITY;
                };
        ErrorResponse body = body(
                status,
                status == HttpStatus.BAD_GATEWAY
                        ? "The storage provider failed to answer this request."
                        : "The storage provider refused this request.");
        if (e.getErrorCode() != null) {
            body.getFieldErrors().add(FieldError.of(RoleSessionOpener.fieldOf(e), e.getErrorCode()));
        }
        body.setProvider(ProviderErrorDto.from(e.providerError()));
        return body;
    }

    private static String noAnswerMessage(StorageException e) {
        boolean sts = e.getFailedService() == StorageException.FailedService.STS;
        if (e.isUnknownHost()) {
            return sts ? "The STS address could not be found." : "The storage address could not be found.";
        }
        if (e.isTlsFailure()) {
            return sts ? "The STS certificate was not accepted." : "The storage's certificate was not accepted.";
        }
        return sts ? "STS could not be reached." : "The storage provider could not be reached.";
    }

    private static ErrorResponse body(HttpStatus status, String message) {
        ErrorResponse body = new ErrorResponse();
        body.setHttpStatus(status.value());
        body.setMessage(message);
        return body;
    }

    private static ResponseEntity<ErrorResponse> respond(ErrorResponse body) {
        return ResponseEntity.status(body.getHttpStatus()).body(body);
    }
}
