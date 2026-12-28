package com.streamvessel.be.assistant.aiservice;

import com.streamvessel.be.assistant.AssistantRefusalException;
import com.streamvessel.be.assistant.aiservice.dto.AiServiceAnswer;
import com.streamvessel.be.controller.dto.error.FieldError;
import com.streamvessel.be.security.SecretDecryptionException;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.server.ResponseStatusException;

/**
 * The assistant routes' refusals, each with its {@code errorCode}. Every body is JSON whatever the
 * request accepts: the agent route is asked for {@code text/event-stream}, and a refusal before its
 * stream starts would otherwise fail content negotiation and reach the web app as a 500. An AI
 * service's 4xx is a 422, never a 5xx: the web app retries 5xx, and a wrong key would loop. Only no
 * answer, or its 5xx, is a 502.
 */
@RestControllerAdvice(basePackages = "com.streamvessel.be.assistant")
@Order(Ordered.HIGHEST_PRECEDENCE)
public class AssistantErrorAdvice {

    @ExceptionHandler(AiServiceException.class)
    public ResponseEntity<AssistantErrorResponse> aiService(AiServiceException e) {
        HttpStatus status = e.code() == AiServiceErrorCode.AiServiceUnavailable
                ? HttpStatus.BAD_GATEWAY
                : HttpStatus.UNPROCESSABLE_CONTENT;
        AssistantErrorResponse body = body(status, e.code().name(), e.getMessage());
        if (e.status() != null) {
            body.setAiService(new AiServiceAnswer(e.status(), e.getMessage()));
        }
        return ResponseEntity.status(status)
                .contentType(MediaType.APPLICATION_JSON)
                .body(body);
    }

    @ExceptionHandler(InvalidAiServiceException.class)
    public ResponseEntity<AssistantErrorResponse> invalid(InvalidAiServiceException e) {
        AssistantErrorResponse body = body(HttpStatus.BAD_REQUEST, null, e.getMessage());
        body.getFieldErrors().add(FieldError.of(e.field(), "Invalid"));
        return ResponseEntity.badRequest()
                .contentType(MediaType.APPLICATION_JSON)
                .body(body);
    }

    @ExceptionHandler(AssistantRefusalException.class)
    public ResponseEntity<AssistantErrorResponse> refused(AssistantRefusalException e) {
        ResponseEntity.BodyBuilder response = ResponseEntity.status(e.status()).contentType(MediaType.APPLICATION_JSON);
        if (e.retryAfter() != null) {
            response.header(
                    HttpHeaders.RETRY_AFTER, String.valueOf(e.retryAfter().toSeconds()));
        }
        return response.body(body(e.status(), e.errorCode(), e.getMessage()));
    }

    /** The stored key will not open: only the user can fix it, by entering it again. */
    @ExceptionHandler(SecretDecryptionException.class)
    public ResponseEntity<AssistantErrorResponse> unreadableKey(SecretDecryptionException e) {
        AssistantErrorResponse body = body(
                HttpStatus.CONFLICT,
                SecretDecryptionException.ERROR_CODE,
                "The stored key for this AI service could not be read. Please enter it again.");
        body.getFieldErrors().add(FieldError.of("apiKey", SecretDecryptionException.ERROR_CODE));
        return ResponseEntity.status(HttpStatus.CONFLICT)
                .contentType(MediaType.APPLICATION_JSON)
                .body(body);
    }

    /** A 404 or 400 from an assistant route keeps its status, with the same JSON body as every refusal. */
    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<AssistantErrorResponse> rejected(ResponseStatusException e) {
        HttpStatus status = HttpStatus.valueOf(e.getStatusCode().value());
        return ResponseEntity.status(status)
                .contentType(MediaType.APPLICATION_JSON)
                .body(body(status, null, e.getReason()));
    }

    private static AssistantErrorResponse body(HttpStatus status, String errorCode, String message) {
        AssistantErrorResponse body = new AssistantErrorResponse();
        body.setHttpStatus(status.value());
        body.setErrorCode(errorCode);
        body.setMessage(message);
        return body;
    }
}
