package com.streamvessel.be.ee.provider.signer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import com.streamvessel.be.StreamVesselApplication;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.aot.DisabledInAotMode;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

/**
 * A dedicated install's worker in bridge mode signs for background jobs with the same keys, and
 * serves no issuer: it serves no HTTP API at all.
 */
// The test tier's application.properties shadows the main one, which sets the poll interval.
@SpringBootTest(classes = StreamVesselApplication.class, properties = "transfer.worker.poll-interval=1s")
@ActiveProfiles({"worker", "dedicated-install"})
@DirtiesContext
@DisabledInAotMode
class SignerInWorkerRoleTest {

    @Autowired
    private WebApplicationContext context;

    @Autowired
    private WebIdentityTokenSigner signer;

    @Test
    void theWorkerSigns() {
        assertThat(signer.sign("carol", List.of("reader"), TokenPurpose.BACKGROUND_JOB)
                        .token())
                .isNotBlank();
    }

    @Test
    void theWorkerServesNoIssuer() throws Exception {
        assertThat(context.getBeanNamesForType(IssuerController.class)).isEmpty();
        var mvc = MockMvcBuilders.webAppContextSetup(context)
                .apply(SecurityMockMvcConfigurers.springSecurity())
                .build();
        assertThat(mvc.perform(get(IssuerController.JWKS))
                        .andReturn()
                        .getResponse()
                        .getStatus())
                .isNotEqualTo(200);
    }
}
