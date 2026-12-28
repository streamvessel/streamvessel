package com.streamvessel.be.webhook;

import com.streamvessel.be.webhook.dto.WebhookErrorCode;
import lombok.Getter;

/** A refusal with its {@code errorCode}; answered by {@link WebhookExceptionHandler}. */
@Getter
public class WebhookException extends RuntimeException {

    private final WebhookErrorCode code;

    public WebhookException(WebhookErrorCode code, String message) {
        super(message);
        this.code = code;
    }
}
