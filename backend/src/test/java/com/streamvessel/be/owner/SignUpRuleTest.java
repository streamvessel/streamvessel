package com.streamvessel.be.owner;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.feature.FeatureSwitches;
import com.streamvessel.be.repository.ConnectionShareRepository;
import org.junit.jupiter.api.Test;

class SignUpRuleTest {

    private final ConnectionShareRepository shares = mock(ConnectionShareRepository.class);

    @Test
    void anOpenServerTakesAnyone() {
        assertThatCode(() -> rule(true, true).requireAllowed("stranger@example.com"))
                .doesNotThrowAnyException();
    }

    @Test
    void aClosedServerRefusesAStranger() {
        assertThatThrownBy(() -> rule(false, true).requireAllowed("stranger@example.com"))
                .isInstanceOf(SignUpClosedException.class);
    }

    /** A provider may return the address in any case. */
    @Test
    void aClosedServerTakesItsOwner() {
        assertThatCode(() -> rule(false, true).requireAllowed("Owner@Example.com"))
                .doesNotThrowAnyException();
    }

    @Test
    void aClosedServerTakesSomeoneStorageIsSharedWith() {
        when(shares.existsByRecipientEmail("friend@example.com")).thenReturn(true);

        assertThatCode(() -> rule(false, true).requireAllowed("Friend@example.com"))
                .doesNotThrowAnyException();
        assertThatThrownBy(() -> rule(false, false).requireAllowed("friend@example.com"))
                .as("with sharing switched off, a share gives nothing")
                .isInstanceOf(SignUpClosedException.class);
    }

    /** With no owner set, a missing address must not match the blank one. */
    @Test
    void aClosedServerWithoutAnOwnerRefusesAMissingAddress() {
        var ownerless = new SignUpRule(false, new OwnerProperties(null, null), shares, switches(true));

        assertThatThrownBy(() -> ownerless.requireAllowed(null)).isInstanceOf(SignUpClosedException.class);
    }

    private SignUpRule rule(boolean openToAnyone, boolean sharing) {
        return new SignUpRule(openToAnyone, new OwnerProperties("owner@example.com", null), shares, switches(sharing));
    }

    private static FeatureSwitches switches(boolean sharing) {
        return new FeatureSwitches(sharing, true, true, false, false, true, true, true);
    }
}
