package com.streamvessel.be.ee.provider.lookup;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;

class FederatedAccessCheckTest {

    private final ProviderUserLookup lookup = mock(ProviderUserLookup.class);
    private final FederatedAccessCheck check = new FederatedAccessCheck(lookup);

    private void user(ProviderUser user) {
        when(lookup.findUser(user.name())).thenReturn(Optional.of(user));
    }

    private void group(ProviderGroup group) {
        when(lookup.findGroup(group.name())).thenReturn(Optional.of(group));
    }

    @Test
    void namesTheUsersDirectPoliciesAndThoseOfHerEnabledGroupsSorted() {
        user(new ProviderUser("carol", true, List.of("readwrite"), List.of("editors", "auditors")));
        group(new ProviderGroup("editors", true, List.of("editor-files", "readwrite")));
        group(new ProviderGroup("auditors", true, List.of("audit-logs")));

        assertThat(check.check("carol"))
                .isEqualTo(new TradePermit("carol", List.of("audit-logs", "editor-files", "readwrite")));
    }

    @Test
    void aDisabledOrMissingGroupGivesNothing() {
        user(new ProviderUser("carol", true, List.of("reader"), List.of("paused", "deleted")));
        group(new ProviderGroup("paused", false, List.of("readwrite")));
        when(lookup.findGroup("deleted")).thenReturn(Optional.empty());

        assertThat(check.check("carol").policies()).containsExactly("reader");
    }

    @Test
    void policiesOnlyThroughAGroupAreEnough() {
        user(new ProviderUser("dave", true, List.of(), List.of("editors")));
        group(new ProviderGroup("editors", true, List.of("editor-files")));

        assertThat(check.check("dave").policies()).containsExactly("editor-files");
    }

    @Test
    void aGoneUserIsRefused() {
        when(lookup.findUser("erin")).thenReturn(Optional.empty());

        assertRevoked("erin", FederatedAccessRevokedException.Reason.USER_GONE);
    }

    @Test
    void aDisabledUserIsRefused() {
        user(new ProviderUser("frank", false, List.of("reader"), List.of()));

        assertRevoked("frank", FederatedAccessRevokedException.Reason.USER_DISABLED);
    }

    @Test
    void aUserWithNoPolicyAnywhereIsRefused() {
        user(new ProviderUser("grace", true, List.of(), List.of("paused")));
        group(new ProviderGroup("paused", false, List.of("readwrite")));

        assertRevoked("grace", FederatedAccessRevokedException.Reason.NO_POLICY);
    }

    private void assertRevoked(String username, FederatedAccessRevokedException.Reason reason) {
        assertThatThrownBy(() -> check.check(username))
                .isInstanceOfSatisfying(
                        FederatedAccessRevokedException.class,
                        revoked -> assertThat(revoked.getReason()).isEqualTo(reason));
    }
}
