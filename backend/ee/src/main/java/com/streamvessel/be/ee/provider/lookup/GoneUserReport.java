package com.streamvessel.be.ee.provider.lookup;

import com.streamvessel.be.ee.provider.signer.ConditionalOnBridgeMode;
import com.streamvessel.be.security.identity.UserIdentityRepository;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import jakarta.annotation.PreDestroy;
import java.util.List;
import java.util.Set;
import lombok.extern.slf4j.Slf4j;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Reports bridge-mode identities whose provider user is gone. The provider's storage has no
 * permanent user id, so a new user given a deleted user's name would sign in to the old account;
 * each one reported here should have its {@code user_identities} row retired
 * (ee/docs/design-notes/provider-lookup.md). Runs every {@code provider.bridge.lookup.check-interval},
 * in every role.
 */
@Slf4j
@Component
@ConditionalOnBridgeMode
public class GoneUserReport {

    private final ProviderUserLookup lookup;
    private final UserIdentityRepository identities;
    /** Not a number until a report succeeds, and again after one fails: unknown is not "nobody gone". */
    private volatile double goneUsersMetric = Double.NaN;

    private final LookupScanRunner scans = new LookupScanRunner();

    public GoneUserReport(ProviderUserLookup lookup, UserIdentityRepository identities, MeterRegistry meters) {
        this.lookup = lookup;
        this.identities = identities;
        Gauge.builder("provider.lookup.gone_users", this, report -> report.goneUsersMetric)
                .description("Bridge-mode identities whose provider user no longer exists")
                .strongReference(true)
                .register(meters);
    }

    @Scheduled(
            fixedDelayString = "${provider.bridge.lookup.check-interval:5m}",
            initialDelayString = "${provider.bridge.lookup.check-interval:5m}")
    public void reportOnSchedule() {
        scans.start(this::reportLogged);
    }

    @PreDestroy
    void stop() {
        scans.close();
    }

    private void reportLogged() {
        try {
            report();
        } catch (ProviderLookupFailedException failed) {
            goneUsersMetric = Double.NaN;
            log.warn("Could not list provider users for the gone-user report: {}", failed.getMessage());
        }
    }

    /**
     * @return the subjects of bridge-mode identities the provider's storage has no user for, sorted
     * @throws ProviderLookupFailedException when the provider's storage could not be read
     */
    public List<String> report() {
        Set<String> present = lookup.userNames();
        List<String> gone = identities.findSubjectsByIssuer(lookup.identityIssuer()).stream()
                .filter(subject -> !present.contains(subject))
                .sorted()
                .toList();
        goneUsersMetric = gone.size();
        if (!gone.isEmpty()) {
            log.warn("Provider users gone, whose user_identities rows should be retired: {}", gone);
        }
        return gone;
    }
}
