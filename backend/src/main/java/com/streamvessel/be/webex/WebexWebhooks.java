package com.streamvessel.be.webex;

import com.streamvessel.be.webex.api.WebexApi;
import com.streamvessel.be.webex.api.WebexApiException;
import com.streamvessel.be.webex.webhook.WebexWebhookSignature;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import org.springframework.web.util.UriComponentsBuilder;

/**
 * Registers and removes a connection's Webex webhook for new recordings. Webex webhooks belong to a
 * token, not to the integration, so each connection registers its own, with its id in the target
 * URL. Both directions are best effort: without a webhook the archive still runs on its interval.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class WebexWebhooks {

    private final WebexProperties properties;
    private final WebexApi api;

    /** Replaces the connection's webhook: a reconnect would otherwise leave the old one firing. */
    public void register(UUID connectionId, WebexKind kind, String accessToken) {
        if (!properties.receivesWebhooks()) {
            return;
        }
        String target = target(connectionId);
        try {
            remove(accessToken, target);
            api.createRecordingWebhook(
                    accessToken,
                    "StreamVessel archive",
                    target,
                    WebexWebhookSignature.connectionSecret(properties.webhookSecret(), connectionId),
                    kind == WebexKind.COMPANY);
        } catch (WebexApiException e) {
            log.warn("Could not register the Webex webhook for connection {}: {}", connectionId, e.getMessage());
        }
    }

    public void unregister(UUID connectionId, String accessToken) {
        if (!properties.receivesWebhooks()) {
            return;
        }
        try {
            remove(accessToken, target(connectionId));
        } catch (WebexApiException e) {
            log.warn("Could not remove the Webex webhook of connection {}: {}", connectionId, e.getMessage());
        }
    }

    private void remove(String accessToken, String target) {
        for (String id : api.webhooksTargeting(accessToken, target)) {
            api.deleteWebhook(accessToken, id);
        }
    }

    String target(UUID connectionId) {
        return UriComponentsBuilder.fromUriString(properties.webhookUrl())
                .replaceQueryParam("c", connectionId.toString())
                .build()
                .toUriString();
    }
}
