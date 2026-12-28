package com.streamvessel.be.webex;

import java.util.List;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * {@code app.webex.*}: the one Webex integration, for both kinds. Without a client id and secret,
 * every Webex route but {@code /api/webex/availability} answers 404.
 *
 * @param redirectUris the exact redirect URIs a client may ask for; each must also be on the
 *     integration's own list
 * @param webhookUrl the public URL of {@code /be/webex/webhook}, which a connection registers with
 *     Webex so a new recording runs its archive at once; blank registers none
 * @param webhookSecret the secret Webex signs each event with ({@code X-Spark-Signature})
 */
@ConfigurationProperties(prefix = "app.webex")
public record WebexProperties(
        String clientId,
        String clientSecret,
        @DefaultValue List<String> redirectUris,
        String webhookUrl,
        String webhookSecret) {

    public boolean configured() {
        return clientId != null && !clientId.isBlank() && clientSecret != null && !clientSecret.isBlank();
    }

    public boolean receivesWebhooks() {
        return configured()
                && webhookUrl != null
                && webhookUrl.startsWith("https://")
                && webhookSecret != null
                && !webhookSecret.isBlank();
    }

    public boolean allowsRedirect(String redirectUri) {
        return redirectUri != null && redirectUris.stream().map(String::trim).anyMatch(redirectUri::equals);
    }
}
