package com.streamvessel.be.integration;

import com.streamvessel.be.webhook.WebhookTargetPolicy;
import java.net.InetAddress;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;

/**
 * Every {@code .test} host resolves to a public address, so an automation's target passes the
 * public-address check without DNS, and what automations send lands in a
 * {@link RecordingWebhookTarget} instead of leaving the process. In the shared E2E context, so
 * the automations suites need no context of their own.
 */
@TestConfiguration
class WebhookTargetTestConfiguration {

    @Bean
    @Primary
    WebhookTargetPolicy testWebhookTargetPolicy() {
        return new WebhookTargetPolicy(
                host -> host.endsWith(".test")
                        ? new InetAddress[] {InetAddress.getByAddress(host, new byte[] {8, 8, 8, 8})}
                        : InetAddress.getAllByName(host),
                false);
    }

    @Bean
    @Primary
    RecordingWebhookTarget recordingWebhookReceiver() {
        return new RecordingWebhookTarget();
    }

    @Bean
    @Primary
    RecordingUserNotifier recordingUserNotifier() {
        return new RecordingUserNotifier();
    }
}
