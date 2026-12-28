package com.streamvessel.be.ee.provider.lookup;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.StreamVesselApplication;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.aot.DisabledInAotMode;

/**
 * A dedicated install's worker in bridge mode checks users before its trades and reports gone users
 * too, and starts although the provider's storage cannot be reached.
 */
// The test tier's application.properties shadows the main one, which sets the poll interval.
@SpringBootTest(classes = StreamVesselApplication.class, properties = "transfer.worker.poll-interval=1s")
@ActiveProfiles({"worker", "dedicated-install"})
@DirtiesContext
@DisabledInAotMode
class LookupInWorkerRoleTest {

    @Autowired
    private FederatedAccessCheck federatedAccessCheck;

    @Autowired
    private GoneUserReport goneUserReport;

    @Test
    void theWorkerHasTheLookup() {
        assertThat(federatedAccessCheck).isNotNull();
        assertThat(goneUserReport).isNotNull();
    }
}
