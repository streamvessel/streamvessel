package com.streamvessel.be.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.owner.SignUpRule;
import com.streamvessel.be.provider.TestProviderProperties;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.User;
import org.junit.jupiter.api.Test;

class UserServiceRegistrationTest {

    private final UserRepository userRepository = mock(UserRepository.class);

    @Test
    void theSharedInstallAsksForTheTermsUntilTheyAreAccepted() {
        UserService shared =
                new UserService(userRepository, TestProviderProperties.SHARED_INSTALL, mock(SignUpRule.class));

        assertThat(shared.getRegistrationCompleted(user(false))).isFalse();
        assertThat(shared.getRegistrationCompleted(user(null))).isFalse();
        assertThat(shared.getRegistrationCompleted(user(true))).isTrue();
    }

    /** The provider's own terms cover its users. */
    @Test
    void aDedicatedInstallAsksNobodyForTheTerms() {
        UserService dedicated =
                new UserService(userRepository, TestProviderProperties.dedicated(null), mock(SignUpRule.class));

        assertThat(dedicated.getRegistrationCompleted(user(false))).isTrue();
        assertThat(dedicated.getRegistrationCompleted(user(null))).isTrue();
    }

    @Test
    void aNamelessAccountTakesTheProvidersName() {
        UserService service =
                new UserService(userRepository, TestProviderProperties.dedicated(null), mock(SignUpRule.class));
        User nameless = user(false);
        when(userRepository.save(nameless)).thenReturn(nameless);

        assertThat(service.nameIfNameless(nameless, "alice").getFirstName()).isEqualTo("alice");
        verify(userRepository).save(nameless);
    }

    /** A name the user typed is theirs to keep. */
    @Test
    void aNamedAccountKeepsItsName() {
        UserService service =
                new UserService(userRepository, TestProviderProperties.dedicated(null), mock(SignUpRule.class));
        User named = user(false);
        named.setLastName("Liddell");

        assertThat(service.nameIfNameless(named, "alice").getFirstName()).isNull();
        verify(userRepository, never()).save(named);
    }

    private static User user(Boolean acceptedTerms) {
        User user = new User();
        user.setAcceptedTermsOfService(acceptedTerms);
        return user;
    }
}
