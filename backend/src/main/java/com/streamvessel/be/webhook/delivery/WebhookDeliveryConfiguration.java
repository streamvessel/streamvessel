package com.streamvessel.be.webhook.delivery;

import java.time.Duration;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration
class WebhookDeliveryConfiguration {

    /**
     * The outbound guard for deliveries and tests. Its in-flight cap matches the delivery worker's,
     * so a stuck resolver can't hold more threads than the worker would run anyway.
     */
    @Bean
    WebhookTransport webhookTransport(
            @Value("${app.automations.delivery.timeout:15s}") Duration timeout,
            @Value("${app.automations.delivery.max-concurrent:16}") int maxConcurrent,
            @Value("${app.webhooks.allow-private-targets:false}") boolean allowPrivateTargets) {
        return new GuardedWebhookTransport(timeout, maxConcurrent, allowPrivateTargets);
    }

    @Bean
    WebhookPayloads webhookPayloads(@Value("${app.front-end.base-url}") String frontEndBaseUrl) {
        return new WebhookPayloads(frontEndBaseUrl);
    }
}
