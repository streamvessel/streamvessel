package com.streamvessel.be.webhook;

import com.streamvessel.be.controller.dto.error.CodedErrorResponse;
import com.streamvessel.be.controller.dto.error.ErrorResponse;
import com.streamvessel.be.controller.dto.error.FieldError;
import com.streamvessel.be.webhook.dto.WebhookErrorCode;
import java.util.Comparator;
import java.util.List;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import tools.jackson.core.JacksonException;

/**
 * Answers every {@code /api/webhooks} refusal as a {@link CodedErrorResponse}, with the code at the
 * top level and in {@code fieldErrors}. Validator and JSON-reader failures both become
 * {@code ValidationFailed} naming the field, so clients see one shape.
 */
@RestControllerAdvice(assignableTypes = WebhookController.class)
public class WebhookExceptionHandler {

    /** Field code for a value the JSON reader rejected, alongside the validator's constraint names. */
    static final String INVALID_VALUE = "InvalidValue";

    @ExceptionHandler(WebhookException.class)
    public ResponseEntity<ErrorResponse> refused(WebhookException e) {
        return body(
                e.getCode(),
                e.getMessage(),
                List.of(FieldError.of(null, e.getCode().name())));
    }

    @ExceptionHandler(MethodArgumentNotValidException.class)
    public ResponseEntity<ErrorResponse> invalid(MethodArgumentNotValidException e) {
        // Sorted, so the same invalid body always gets the same answer.
        List<FieldError> fields = e.getBindingResult().getFieldErrors().stream()
                .sorted(Comparator.comparing(org.springframework.validation.FieldError::getField))
                .map(error -> FieldError.of(error.getField(), error.getCode()))
                .toList();
        return body(WebhookErrorCode.ValidationFailed, "Some fields are missing or not valid.", fields);
    }

    /** A path or query value of the wrong type, such as an id that is not a UUID. */
    @ExceptionHandler(MethodArgumentTypeMismatchException.class)
    public ResponseEntity<ErrorResponse> mismatched(MethodArgumentTypeMismatchException e) {
        return body(
                WebhookErrorCode.ValidationFailed,
                "The request isn't valid.",
                List.of(FieldError.of(e.getName(), INVALID_VALUE)));
    }

    /** Unreadable JSON, or a value an enum does not know ({@code "interval": "2m"}). */
    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ResponseEntity<ErrorResponse> unreadable(HttpMessageNotReadableException e) {
        String field = e.getMostSpecificCause() instanceof JacksonException jackson
                ? jackson.getPath().stream()
                        .map(JacksonException.Reference::getPropertyName)
                        .filter(name -> name != null)
                        .reduce((parent, child) -> parent + "." + child)
                        .orElse(null)
                : null;
        return body(
                WebhookErrorCode.ValidationFailed,
                "The request body isn't valid.",
                List.of(FieldError.of(field, INVALID_VALUE)));
    }

    private static ResponseEntity<ErrorResponse> body(WebhookErrorCode code, String message, List<FieldError> fields) {
        CodedErrorResponse body = new CodedErrorResponse();
        body.setHttpStatus(code.status().value());
        body.setErrorCode(code.name());
        body.setMessage(message);
        body.getFieldErrors().addAll(fields);
        return ResponseEntity.status(code.status()).body(body);
    }
}
