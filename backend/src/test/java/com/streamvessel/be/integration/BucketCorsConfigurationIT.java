package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.service.CorsService;
import com.streamvessel.be.service.CorsStatus;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.storage.StorageGateway;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.ActiveProfiles;

/**
 * The rule we write must survive the provider's CORS API round-trip, ETag entry included: a backend
 * that dropped or renamed it would leave checkCors reporting NOT_CONFIGURED forever, so the front
 * end would re-apply in a loop.
 *
 * <p>Scope: this covers PutBucketCors/GetBucketCors fidelity only. Whether a browser can then read
 * the ETag is not testable here — MiniStack ignores the bucket rule on object requests and answers
 * Access-Control-Expose-Headers: * regardless, whereas real S3 honours no wildcard there.
 */
@SpringBootTest
@ActiveProfiles("flyway-it")
@Import(MiniStackTestConfiguration.class)
class BucketCorsConfigurationIT extends AbstractPostgresIT {

    private static final String BUCKET = "cors-roundtrip-bucket";

    @Autowired
    private CorsService corsService;

    @Autowired
    private S3ClientProvider s3ClientProvider;

    private StorageGateway gateway;

    @BeforeEach
    void seed() {
        S3TestFixtures.freshBucket(MiniStackTestConfiguration.adminClient(), BUCKET);
        gateway = s3ClientProvider.createGeneralGateway(
                MiniStackSupport.CONTAINER.getAccessKey(),
                MiniStackSupport.CONTAINER.getSecretKey(),
                MiniStackSupport.CONTAINER.getEndpoint(),
                null,
                null);
    }

    @Test
    void setCors_thenCheckCors_roundTripsTheETagExposedHeader() {
        // Any non-blank origin will do: it only marks the caller as a browser. The origins actually
        // written come from app.web-app.origins, which is what checkCors then compares against.
        assertThat(corsService.setCors(gateway, BUCKET, "http://localhost").status())
                .isEqualTo(CorsStatus.CONFIGURED);

        assertThat(gateway.getCorsRules(BUCKET))
                .anySatisfy(rule -> assertThat(rule.getExposedHeaders()).contains("ETag"));

        assertThat(corsService.checkCors(gateway, BUCKET).status())
                .as("a rule we just wrote must read back as configured, or the front end re-applies forever")
                .isEqualTo(CorsStatus.CONFIGURED);
    }
}
