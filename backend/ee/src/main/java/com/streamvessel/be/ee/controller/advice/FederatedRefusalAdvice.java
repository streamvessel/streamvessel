package com.streamvessel.be.ee.controller.advice;

import com.streamvessel.be.controller.dto.error.CodedErrorResponse;
import com.streamvessel.be.controller.dto.error.ErrorResponse;
import com.streamvessel.be.controller.dto.error.ProviderErrorDto;
import com.streamvessel.be.ee.ConditionalOnEnterprise;
import com.streamvessel.be.ee.provider.federation.BucketNotResolvedException;
import com.streamvessel.be.ee.provider.federation.FederatedSignInRequiredException;
import com.streamvessel.be.ee.provider.federation.ProviderPolicyMissingException;
import com.streamvessel.be.ee.provider.lookup.FederatedAccessRevokedException;
import com.streamvessel.be.ee.provider.lookup.ProviderLookupFailedException;
import lombok.extern.slf4j.Slf4j;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/**
 * Answers what only a provider's dedicated install can refuse. Ordered ahead of the application-wide
 * advice: a failed lookup may carry a storage failure as its cause, which that advice would answer instead.
 *
 * What only the user or an administrator can fix is a 4xx, because the web app retries every 5xx.
 */
@Slf4j
@RestControllerAdvice
@ConditionalOnEnterprise
@Order(Ordered.HIGHEST_PRECEDENCE + 1)
public class FederatedRefusalAdvice {

    private static final String CONNECTION_FIELD = "connection";

    @ExceptionHandler(FederatedSignInRequiredException.class)
    public ResponseEntity<ErrorResponse> signInRequired(FederatedSignInRequiredException e) {
        return coded(
                HttpStatus.CONFLICT,
                FederatedSignInRequiredException.ERROR_CODE,
                "Your sign-in through your storage provider has ended. Open Stream Vessel from your"
                        + " provider's console to sign in again.",
                CONNECTION_FIELD);
    }

    @ExceptionHandler(ProviderPolicyMissingException.class)
    public ResponseEntity<ErrorResponse> policyMissing(ProviderPolicyMissingException e) {
        return coded(
                HttpStatus.FORBIDDEN,
                ProviderPolicyMissingException.ERROR_CODE,
                "A policy your storage provider gives you no longer exists. Ask your provider's administrator.",
                CONNECTION_FIELD);
    }

    /** A bucket from the provider's console that does not open. */
    @ExceptionHandler(BucketNotResolvedException.class)
    public ResponseEntity<ErrorResponse> bucketNotResolved(BucketNotResolvedException e) {
        var reason = e.getReason();
        CodedErrorResponse body = CodedErrorResponse.of(
                reason.status(), reason.errorCode(), reason.message(), e.getConnectionId(), reason.field());
        body.setProvider(ProviderErrorDto.from(e.getProviderError()));
        return ResponseEntity.status(reason.status()).body(body);
    }

    @ExceptionHandler(FederatedAccessRevokedException.class)
    public ResponseEntity<ErrorResponse> revoked(FederatedAccessRevokedException e) {
        log.info("Refused a trade: {}", e.getMessage());
        return coded(
                HttpStatus.FORBIDDEN,
                FederatedAccessRevokedException.ERROR_CODE,
                "Your storage provider no longer gives you access. Ask your provider's administrator.",
                null);
    }

    @ExceptionHandler(ProviderLookupFailedException.class)
    public ResponseEntity<ErrorResponse> lookupFailed(ProviderLookupFailedException e) {
        log.warn("Refused a trade: {}", e.getMessage());
        return switch (e.getKind()) {
            case NO_ANSWER ->
                coded(
                        HttpStatus.BAD_GATEWAY,
                        e.errorCode(),
                        "Your storage provider could not be reached. Try again in a moment.",
                        null);
            case ENDPOINT_NOT_ALLOWED, LOOKUP_REFUSED ->
                coded(
                        HttpStatus.FORBIDDEN,
                        e.errorCode(),
                        "Your storage provider's settings block access for now. Ask your provider's administrator.",
                        null);
            case UNEXPECTED_ANSWER ->
                coded(
                        HttpStatus.BAD_GATEWAY,
                        e.errorCode(),
                        "Your storage provider answered in a way Stream Vessel did not expect.",
                        null);
        };
    }

    private static ResponseEntity<ErrorResponse> coded(
            HttpStatus status, String errorCode, String message, String field) {
        return ResponseEntity.status(status).body(CodedErrorResponse.of(status, errorCode, message, null, field));
    }
}
