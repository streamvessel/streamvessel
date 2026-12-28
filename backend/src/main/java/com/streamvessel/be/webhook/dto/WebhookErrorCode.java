package com.streamvessel.be.webhook.dto;

import org.springframework.http.HttpStatus;

/**
 * The {@code errorCode}s {@code /api/webhooks} adds, with their status, sent in the shared
 * {@code CodedErrorResponse}. {@code docs/design-notes/webhook-api.md} says when each is raised.
 * A 404 and {@code SecretKeyUnreadable} come from the app-wide handlers.
 */
public enum WebhookErrorCode {
    ValidationFailed(HttpStatus.BAD_REQUEST),
    TargetUrlInvalid(HttpStatus.BAD_REQUEST),
    PrivateAddress(HttpStatus.BAD_REQUEST),
    HeaderNotAllowed(HttpStatus.BAD_REQUEST),
    ConfirmationMismatch(HttpStatus.BAD_REQUEST),
    ManagedNeedsToken(HttpStatus.BAD_REQUEST),
    ReceiverAuthRequired(HttpStatus.BAD_REQUEST),
    AutomationsNotAllowed(HttpStatus.FORBIDDEN),
    WebSessionRequired(HttpStatus.FORBIDDEN),
    AutomationManaged(HttpStatus.CONFLICT),
    AddressNotApproved(HttpStatus.CONFLICT),
    FolderTooLarge(HttpStatus.CONFLICT),
    AutomationLimit(HttpStatus.CONFLICT),
    SignatureDisabled(HttpStatus.CONFLICT),
    NoHeader(HttpStatus.CONFLICT);

    private final HttpStatus status;

    WebhookErrorCode(HttpStatus status) {
        this.status = status;
    }

    public HttpStatus status() {
        return status;
    }
}
