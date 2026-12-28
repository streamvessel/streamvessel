package com.streamvessel.be.ee.provider.lookup;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.security.identity.UserIdentityRepository;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;

class GoneUserReportTest {

    private static final String ISSUER = "https://s3.provider.test";

    private final ProviderUserLookup lookup = mock(ProviderUserLookup.class);
    private final UserIdentityRepository identities = mock(UserIdentityRepository.class);
    private final SimpleMeterRegistry meters = new SimpleMeterRegistry();

    @Test
    void reportsIdentitiesWhoseProviderUserIsGone() {
        when(lookup.identityIssuer()).thenReturn(ISSUER);
        when(lookup.userNames()).thenReturn(Set.of("carol", "erin"));
        when(identities.findSubjectsByIssuer(ISSUER)).thenReturn(List.of("erin", "dave", "carol", "bob"));

        assertThat(new GoneUserReport(lookup, identities, meters).report()).containsExactly("bob", "dave");
        assertThat(meters.get("provider.lookup.gone_users").gauge().value()).isEqualTo(2);
    }

    @Test
    void theGaugeIsUnknownUntilAReportSucceeds() {
        new GoneUserReport(lookup, identities, meters);

        assertThat(meters.get("provider.lookup.gone_users").gauge().value()).isNaN();
    }
}
