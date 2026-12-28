package com.streamvessel.be.webhook.delivery;

import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.security.outbound.GuardedHttps;
import com.streamvessel.be.webhook.delivery.WebhookTransport.Purpose;
import java.net.URI;
import java.time.Duration;
import java.util.Map;
import org.junit.jupiter.api.Test;

class GuardedWebhookTransportTest {

    private static final URI PRIVATE = URI.create("https://127.0.0.1/hook");

    /**
     * No delivery slots at all: a delivery is busy before it resolves anything, while a test goes
     * through its own guard and is refused for the address. That pins the routing with no network.
     */
    @Test
    void deliveriesAndTestsEachHaveTheirOwnGuard() {
        GuardedWebhookTransport transport = new GuardedWebhookTransport(Duration.ofSeconds(5), 0, false);

        assertThatThrownBy(() -> transport.post(Purpose.DELIVERY, PRIVATE, Map.of(), new byte[0]))
                .isInstanceOf(GuardedHttps.Busy.class);
        assertThatThrownBy(() -> transport.post(Purpose.TEST, PRIVATE, Map.of(), new byte[0]))
                .isNotInstanceOf(GuardedHttps.Busy.class)
                .isInstanceOf(GuardedHttps.Refused.class)
                .hasMessage("host resolves to a non-public address");
    }
}
