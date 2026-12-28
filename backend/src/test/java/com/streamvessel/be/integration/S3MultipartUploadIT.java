package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.controller.dto.settings.S3ConnectionDto;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.storage.ObjectAttributes;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.StoredObjectContent;
import java.io.ByteArrayInputStream;
import java.util.Random;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.ActiveProfiles;
import software.amazon.awssdk.services.s3.S3Client;

/**
 * Verifies the gateway's automatic multipart upload (design §4.2) against a real S3 backend
 * (MiniStack): an object larger than the 16 MiB single-PUT threshold is split into parts,
 * uploaded, and reassembled byte-for-byte server-side. Guards the >5 GB backend-upload fix
 * with a cheap, deterministic ~20 MiB payload (two parts).
 */
@SpringBootTest
@ActiveProfiles("flyway-it")
@Import(MiniStackTestConfiguration.class)
class S3MultipartUploadIT extends AbstractPostgresIT {

    private static final String BUCKET = "multipart-it-bucket";
    private static final int SIZE = 20 * 1024 * 1024; // 20 MiB > 16 MiB threshold -> 2 parts

    @Autowired
    private S3ConnectionService s3ConnectionService;

    @Autowired
    private S3ClientProvider s3ClientProvider;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private S3ConnectionRepository s3ConnectionRepository;

    private User user;
    private UUID connectionId;

    @BeforeEach
    void seed() {
        s3ConnectionRepository.deleteAll();
        userRepository.deleteAll();

        S3Client admin = MiniStackTestConfiguration.adminClient();
        S3TestFixtures.freshBucket(admin, BUCKET);

        user = new User();
        user.setEmail("multipart@test.com");
        user.setAcceptedTermsOfService(true);
        user = userRepository.save(user);

        var dto = new S3ConnectionDto();
        dto.setAccessKey(MiniStackSupport.CONTAINER.getAccessKey());
        dto.setSecretKey(MiniStackSupport.CONTAINER.getSecretKey());
        dto.setServiceEndpoint(MiniStackSupport.CONTAINER.getEndpoint());
        dto.setConnectionName("multipart");
        dto.setCorsAllowed(false);
        s3ConnectionService.createConnection(user.getId(), dto, "http://localhost");
        connectionId =
                s3ConnectionRepository.findAllByUserId(user.getId()).get(0).getId();
    }

    @Test
    void putObject_aboveThreshold_uploadsViaMultipart_andRoundTrips() throws Exception {
        StorageGateway gw = s3ClientProvider.getStorageGateway(
                s3ConnectionService.getConnection(user.getId(), connectionId), BUCKET);

        byte[] payload = new byte[SIZE];
        new Random(42).nextBytes(payload);
        String key = "big/object.bin";

        gw.putObject(
                BUCKET,
                key,
                new ByteArrayInputStream(payload),
                ObjectAttributes.ofContentType("application/octet-stream"),
                payload.length);

        assertThat(gw.doesObjectExist(BUCKET, key)).isTrue();
        StoredObjectContent stored = gw.getObject(BUCKET, key);
        assertThat(stored.contentLength()).isEqualTo((long) SIZE);
        try (var in = stored.content()) {
            assertThat(in.readAllBytes())
                    .as("multipart parts reassembled in order, byte-for-byte")
                    .isEqualTo(payload);
        }
    }
}
