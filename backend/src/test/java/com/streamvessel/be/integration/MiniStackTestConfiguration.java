package com.streamvessel.be.integration;

import java.net.URI;
import org.springframework.boot.test.context.TestConfiguration;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.core.checksums.RequestChecksumCalculation;
import software.amazon.awssdk.core.checksums.ResponseChecksumValidation;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;

/**
 * MiniStack test wiring. The production {@link com.streamvessel.be.service.S3ClientProvider}
 * already serves MiniStack correctly — its custom endpoint auto-selects path-style addressing
 * (design §4.1) — so no gateway override is needed; this just exposes a raw admin client for
 * fixtures and assertions against the shared {@link MiniStackSupport#CONTAINER}.
 */
@TestConfiguration
public class MiniStackTestConfiguration {

    /**
     * Raw admin S3 client against the shared MiniStack container (path-style). Fixtures/assertions
     * only, and <strong>one instance per JVM</strong> — the same singleton reasoning as the
     * container itself. {@code S3Client} is thread-safe, so a parallel seed can share it; a client
     * per object is not, in the sense that matters here: each one owns an Apache HTTP connection
     * pool and its threads, and nothing ever closes them.
     *
     * <p>Held in a nested class so that loading this configuration — every {@code @Import} of it
     * does — still does not start the container.
     */
    public static S3Client adminClient() {
        return Holder.ADMIN;
    }

    private static final class Holder {
        private static final S3Client ADMIN = buildMiniStackClient();
    }

    private static S3Client buildMiniStackClient() {
        var ms = MiniStackSupport.CONTAINER;
        return S3Client.builder()
                .endpointOverride(URI.create(ms.getEndpoint()))
                .region(Region.of(ms.getRegion()))
                .credentialsProvider(StaticCredentialsProvider.create(
                        AwsBasicCredentials.create(ms.getAccessKey(), ms.getSecretKey())))
                .forcePathStyle(true)
                .requestChecksumCalculation(RequestChecksumCalculation.WHEN_REQUIRED)
                .responseChecksumValidation(ResponseChecksumValidation.WHEN_REQUIRED)
                .build();
    }
}
