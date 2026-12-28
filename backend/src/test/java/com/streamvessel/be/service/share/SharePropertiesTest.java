package com.streamvessel.be.service.share;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

/**
 * ShareProperties binds only if it is listed in AppConfiguration's
 * {@code @EnableConfigurationProperties} — there is no {@code @ConfigurationPropertiesScan}, so an
 * unlisted record silently never binds and every ceiling reads zero.
 */
@SpringBootTest
class SharePropertiesTest {

    @Autowired
    private ShareProperties properties;

    /** Binding, not defaults — the suite raises every ceiling so it never throttles itself. */
    @Test
    void bindsEveryCeiling() {
        assertThat(properties.maxNewRecipientsPerHour()).isPositive();
        assertThat(properties.maxConnectionsPerOwnerPerRecipient()).isPositive();
        assertThat(properties.maxInvitationsPerPair()).isPositive();
        assertThat(properties.newRecipientsPerHourAlarm()).isPositive();
        assertThat(properties.maxInvitationResendsPerDay()).isPositive();
        assertThat(properties.maxNotificationsPerRecipientPerDay()).isPositive();
        assertThat(properties.maxNotificationsPerHour()).isPositive();
    }

    /**
     * The per-pair ceilings are narrowed to {@code short} to be compared against a SMALLINT
     * column. Above that range they wrap negative, and a negative ceiling refuses every notification
     * with nothing in the log to say why — so the application must refuse to start instead.
     */
    @Test
    void refusesAPerPairCeilingTooLargeForTheColumnItIsComparedAgainst() {
        assertThatThrownBy(() -> new ShareProperties(10, 25, Short.MAX_VALUE + 1, 5, 500, 5, 100))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("max-invitations-per-pair");
        assertThatThrownBy(() -> new ShareProperties(10, 25, 5, Short.MAX_VALUE + 1, 500, 5, 100))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("max-invitation-resends-per-day");
    }
}
