package com.streamvessel.be.zoom;

import java.util.List;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * {@code app.zoom.*}. A kind is available when its client id and secret are both set; a server
 * with neither answers 404 on every Zoom route but {@code /api/zoom/availability}.
 *
 * @param redirectUris the exact redirect URIs a client may ask for; each must also be on the Zoom
 *     app's own allow list
 */
@ConfigurationProperties(prefix = "app.zoom")
public record ZoomProperties(
        @DefaultValue App personal,
        @DefaultValue App company,
        @DefaultValue List<String> redirectUris) {

    public record App(String clientId, String clientSecret, String webhookSecretToken) {

        public boolean configured() {
            return clientId != null && !clientId.isBlank() && clientSecret != null && !clientSecret.isBlank();
        }

        public boolean receivesWebhooks() {
            return webhookSecretToken != null && !webhookSecretToken.isBlank();
        }
    }

    public App app(ZoomKind kind) {
        return kind == ZoomKind.COMPANY ? company : personal;
    }

    public boolean configured(ZoomKind kind) {
        return app(kind).configured();
    }

    public boolean anyConfigured() {
        return personal.configured() || company.configured();
    }

    public boolean allowsRedirect(String redirectUri) {
        return redirectUri != null && redirectUris.stream().map(String::trim).anyMatch(redirectUri::equals);
    }
}
