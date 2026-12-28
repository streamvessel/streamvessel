package com.streamvessel.be.realbackend;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.Mockito.mock;

import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.ConnectionSecrets;
import com.streamvessel.be.service.CorsService;
import com.streamvessel.be.service.CorsStatus;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;

/**
 * Real-backend check of IDrive e2 CORS behaviour under the AWS SDK v2 — the one provider
 * quirk MiniStack (MinIO) can't reproduce (migration design §6.2).
 *
 * <p>The first CI run against a real IDrive e2 account disproved the v1-era assumption that
 * "IDrive e2 has no CORS API": its {@code GetBucketCors} responds normally under v2 (no
 * client-side error), so {@link CorsService#checkCors} now reflects a bucket's real CORS
 * state instead of always reporting {@code true}. These tests verify the behaviour that actually
 * matters for users — that an IDrive bucket's CORS can be configured and then reads back as
 * configured (the full {@code set -> get} round-trip the browser-direct-upload feature relies on).
 *
 * <p>Runs only via the {@code realBackendTest} Gradle task with credentials in the environment;
 * skips itself otherwise. Gated on the secret key (the access key, endpoint and bucket are
 * non-sensitive repo variables that may be set on their own). Reads: {@code IDRIVE_ACCESS_KEY},
 * {@code IDRIVE_SECRET_KEY}, {@code IDRIVE_ENDPOINT}, {@code IDRIVE_BUCKET_NAME}.
 *
 * <p>Mutates the target bucket's CORS configuration — point it at a dedicated test bucket.
 */
@EnabledIfEnvironmentVariable(named = "IDRIVE_SECRET_KEY", matches = ".+")
class IDriveCorsRealBackendTest {

    private static final String ACCESS_KEY = System.getenv("IDRIVE_ACCESS_KEY");
    private static final String SECRET_KEY = System.getenv("IDRIVE_SECRET_KEY");
    private static final String ENDPOINT = System.getenv("IDRIVE_ENDPOINT");
    private static final String BUCKET = System.getenv("IDRIVE_BUCKET_NAME");
    private static final String ORIGIN = "https://example.com";

    private StorageGateway gateway() {
        // createGeneralGateway takes raw credentials and never touches ConnectionSecrets, so no
        // Spring context / DB is needed here — just the provider against the real IDrive endpoint.
        S3ClientProvider provider =
                new S3ClientProvider(mock(ConnectionSecrets.class), new StorageEndpointPolicy(false));
        return provider.createGeneralGateway(ACCESS_KEY, SECRET_KEY, ENDPOINT, null, null);
    }

    @Test
    void getCorsRules_onIDrive_respondsWithoutClientError() {
        // Under v2 IDrive answers GetBucketCors (a configured list, or null when none is set)
        // rather than raising a client-side error as the v1 code assumed. The point is simply
        // that the call does NOT throw a StorageException.
        StorageGateway gw = gateway();
        assertThatCode(() -> gw.getCorsRules(BUCKET)).doesNotThrowAnyException();
    }

    @Test
    void corsRoundTrip_onIDrive_configuresThenReadsBackAsConfigured() {
        StorageGateway gw = gateway();
        CorsService cors = new CorsService(List.of(ORIGIN));

        assertThat(cors.setCors(gw, BUCKET, ORIGIN).status())
                .as("IDrive e2 implements PutBucketCors, so setCors should report CONFIGURED")
                .isEqualTo(CorsStatus.CONFIGURED);

        // If IDrive accepts PutBucketCors and returns the rule on GetBucketCors, the bucket now
        // reports as CORS-ready for the origin. A failure here means IDrive did not persist the
        // rule (put unsupported/ignored) — i.e. v2 can read CORS but not configure it.
        assertThat(cors.checkCors(gw, BUCKET).status())
                .as("after setCors, IDrive e2 should report the rule as configured for the origin")
                .isEqualTo(CorsStatus.CONFIGURED);
    }
}
