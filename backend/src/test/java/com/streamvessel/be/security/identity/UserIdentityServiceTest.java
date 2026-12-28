package com.streamvessel.be.security.identity;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.UserService;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.mockito.ArgumentCaptor;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.transaction.PlatformTransactionManager;

class UserIdentityServiceTest {

    private static final String ISSUER = "https://identity.provider.example";
    private static final Instant NOW = Instant.parse("2026-11-30T10:00:00Z");

    private final UserIdentityRepository identities = mock(UserIdentityRepository.class);
    private final UserService users = mock(UserService.class);
    private final UserIdentityService service = new UserIdentityService(
            identities, users, mock(PlatformTransactionManager.class), Clock.fixed(NOW, ZoneOffset.UTC));

    @Test
    void anIdentityThatSignedInBeforeReachesItsAccount() {
        User carol = user(7L);
        when(identities.findByIssuerAndSubject(ISSUER, "carol")).thenReturn(Optional.of(identity(7L)));
        when(users.findById(7L)).thenReturn(carol);
        when(users.nameIfNameless(carol, "carol")).thenReturn(carol);

        assertThat(service.findOrRegister(ISSUER, "carol")).isSameAs(carol);
        verify(users).nameIfNameless(carol, "carol");
        verify(users, never()).createNewUser(any(), any(), any());
    }

    /** The new account is named after the subject, and has no email. */
    @Test
    void aFirstSignInRegistersANamedAccountWithNoEmailAndRecordsTheIdentity() {
        when(identities.findByIssuerAndSubject(ISSUER, "carol")).thenReturn(Optional.empty());
        User created = user(8L);
        created.setAcceptedTermsOfService(false);
        when(users.createNewUser(null, "carol", null)).thenReturn(created);

        User registered = service.findOrRegister(ISSUER, "carol");

        assertThat(registered.getId()).isEqualTo(8L);
        assertThat(registered.getEmail()).isNull();
        assertThat(registered.getAcceptedTermsOfService()).isFalse();
        verify(users).createNewUser(null, "carol", null);
        ArgumentCaptor<UserIdentity> saved = ArgumentCaptor.forClass(UserIdentity.class);
        verify(identities).saveAndFlush(saved.capture());
        assertThat(saved.getValue().getIssuer()).isEqualTo(ISSUER);
        assertThat(saved.getValue().getSubject()).isEqualTo("carol");
        assertThat(saved.getValue().getUserId()).isEqualTo(8L);
        assertThat(saved.getValue().getCreatedAt()).isEqualTo(NOW);
        verify(users, never()).getUserByEmail(any());
    }

    @Test
    void aLostFirstSignInRaceReachesTheWinnersAccount() {
        User winner = user(9L);
        when(identities.findByIssuerAndSubject(ISSUER, "carol"))
                .thenReturn(Optional.empty())
                .thenReturn(Optional.of(identity(9L)));
        when(users.findById(9L)).thenReturn(winner);
        when(users.createNewUser(null, "carol", null)).thenReturn(user(10L));
        when(identities.saveAndFlush(any(UserIdentity.class)))
                .thenThrow(new DataIntegrityViolationException("uq_user_identities_issuer_subject"));

        assertThat(service.findOrRegister(ISSUER, "carol")).isSameAs(winner);
    }

    /** An identity whose account is gone is deleted and gets a new account. */
    @Test
    void anIdentityWhoseAccountIsGoneIsRetiredAndRegistersANewAccount() {
        UserIdentity orphan = new UserIdentity();
        orphan.setIssuer(ISSUER);
        orphan.setSubject("carol");
        orphan.setUserId(17L);
        when(identities.findByIssuerAndSubject(ISSUER, "carol")).thenReturn(Optional.of(orphan));
        when(users.createNewUser(null, "carol", null)).thenReturn(user(18L));

        assertThat(service.findOrRegister(ISSUER, "carol").getId()).isEqualTo(18L);
        verify(identities).deleteRow(orphan.getId());
    }

    /** A sign-in that loses the race reaches the winner's account and deletes nothing. */
    @Test
    void aRowThatAppearsDuringRegistrationIsTheWinnerNotAnOrphan() {
        User winner = user(5L);
        when(identities.findByIssuerAndSubject(ISSUER, "carol"))
                .thenReturn(Optional.empty())
                .thenReturn(Optional.of(identity(5L)));
        when(users.findById(5L)).thenReturn(winner);
        when(users.createNewUser(null, "carol", null)).thenReturn(user(7L));
        when(identities.saveAndFlush(any(UserIdentity.class)))
                .thenThrow(new DataIntegrityViolationException("uq_user_identities_issuer_subject"));

        assertThat(service.findOrRegister(ISSUER, "carol")).isSameAs(winner);
        verify(identities, never()).deleteRow(any());
    }

    @Test
    void refusesAnIdentityLongerThanItsColumns() {
        assertThatThrownBy(() -> service.findOrRegister("x".repeat(513), "carol"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.findOrRegister(ISSUER, "x".repeat(256)))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @ParameterizedTest
    @CsvSource({"'', carol", "issuer, ''", "' ', carol"})
    void refusesAnIdentityMissingItsIssuerOrSubject(String issuer, String subject) {
        assertThatThrownBy(() -> service.findOrRegister(issuer, subject)).isInstanceOf(IllegalArgumentException.class);
    }

    private static User user(Long id) {
        User user = new User();
        user.setId(id);
        return user;
    }

    private static UserIdentity identity(Long userId) {
        UserIdentity identity = new UserIdentity();
        identity.setIssuer(ISSUER);
        identity.setSubject("carol");
        identity.setUserId(userId);
        return identity;
    }
}
