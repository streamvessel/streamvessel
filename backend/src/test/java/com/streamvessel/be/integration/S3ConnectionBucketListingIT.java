package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.mcp.McpCallContext;
import com.streamvessel.be.mcp.McpTestSecurityContext;
import com.streamvessel.be.mcp.token.McpScope;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.UserRepository;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * An unscoped connection answers the bucket picker with a live {@code ListBuckets}, and that round
 * trip must not run inside a transaction: a pooled connection held across S3 I/O
 * exhausts {@code maximum-pool-size=5} at a handful of concurrent callers. The MCP tools no
 * longer take this path — {@code list_buckets} is the one that still can.
 *
 * <p>Needs a real context: {@code @Transactional} is proxy-driven, so a plain unit test cannot see
 * it either way. The S3 side is mocked because the assertion is about the caller's transaction
 * state at the moment of the round trip, not about the backend.
 */
@SpringBootTest(classes = StreamVesselApplication.class)
@ActiveProfiles("flyway-it")
class S3ConnectionBucketListingIT extends AbstractPostgresIT {

    @Autowired
    private S3ConnectionService s3ConnectionService;

    @Autowired
    private McpCallContext callContext;

    @Autowired
    private S3ConnectionRepository repository;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private EncryptorService encryptorService;

    @MockitoBean
    private S3ClientProvider s3ClientProvider;

    @MockitoBean
    private S3Service s3Service;

    /** Starts true so a listing that never happens fails the test rather than passing it. */
    private final AtomicBoolean transactionOpenDuringListing = new AtomicBoolean(true);

    /** A real row: resolving a tool call now looks the token's user up to ask how they reach the
     *  connection, so a bare id no longer resolves. */
    private Long userId;

    @BeforeEach
    void persistTheOwnerAndStubTheLiveListing() {
        User owner = new User();
        // Unique per test: users.email is unique and the container is shared across the class.
        owner.setEmail("bucket-listing-it-" + UUID.randomUUID() + "@example.invalid");
        owner.setAcceptedTermsOfService(true);
        userId = userRepository.saveAndFlush(owner).getId();

        StorageGateway gateway = mock(StorageGateway.class);
        when(s3ClientProvider.getStorageGateway(any(S3ConnectionEntity.class), isNull()))
                .thenReturn(gateway);
        when(s3Service.getBucketList(gateway)).thenAnswer(invocation -> {
            transactionOpenDuringListing.set(TransactionSynchronizationManager.isActualTransactionActive());
            return List.of("live-bucket");
        });
    }

    @Test
    void theLiveBucketListingRunsWithNoTransactionOpen() {
        UUID connectionId = persistUnrestrictedConnection();

        assertThat(s3ConnectionService.getConnectionBuckets(userId, connectionId))
                .containsExactly("live-bucket");
        assertThat(transactionOpenDuringListing).isFalse();
    }

    /**
     * Resolving a tool call does not list buckets at all, so it cannot hold a pooled connection
     * across the round trip this class exists to police. It used to, once per call, to check the
     * named bucket against the connection's list; that check is gone.
     */
    @Test
    void theToolAuthorizationPathDoesNotListBucketsAtAll() {
        UUID connectionId = persistUnrestrictedConnection();
        McpTestSecurityContext.authenticate(userId, McpScope.FULL);

        callContext.authorize(McpScope.READ.filePermissions().operations(), connectionId, "live-bucket");

        verify(s3Service, never()).getBucketList(any());
    }

    @AfterEach
    void clearAuthentication() {
        SecurityContextHolder.clearContext();
    }

    /** Unscoped — the only shape that reaches the live listing. */
    private UUID persistUnrestrictedConnection() {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setUserId(userId);
        connection.setConnectionName("unrestricted");
        connection.setAccessKey("access-key");
        connection.setSalt(encryptorService.createSalt());
        connection.setSecretKey(encryptorService.encrypt("secret-key", connection.getSalt()));
        connection.setServiceEndpoint("https://s3.example.test");
        return repository.saveAndFlush(connection).getId();
    }
}
