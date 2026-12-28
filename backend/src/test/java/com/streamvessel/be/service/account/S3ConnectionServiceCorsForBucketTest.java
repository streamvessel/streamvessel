package com.streamvessel.be.service.account;

import static com.streamvessel.be.TestHosts.HTTPS_APP_STREAMVESSEL_TEST;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.service.ConnectionRegionHints;
import com.streamvessel.be.service.ConnectionSecrets;
import com.streamvessel.be.service.CorsOutcome;
import com.streamvessel.be.service.CorsService;
import com.streamvessel.be.service.CorsStatus;
import com.streamvessel.be.service.S3ClientProvider;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.storage.ProviderError;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/** {@code POST /api/s3/connections/{id}/cors?bucket=}: one bucket, not every one. */
class S3ConnectionServiceCorsForBucketTest {

    private static final String ORIGIN = HTTPS_APP_STREAMVESSEL_TEST;
    private static final String BUCKET = "photos";
    private static final long OWNER_ID = 1L;
    private static final UUID CONNECTION_ID = UUID.randomUUID();

    private final S3ConnectionRepository repository = mock(S3ConnectionRepository.class);
    private final S3ClientProvider clientProvider = mock(S3ClientProvider.class);
    private final StorageGateway gateway = mock(StorageGateway.class);
    private final S3ConnectionService service = new S3ConnectionService(
            repository,
            mock(S3Service.class),
            mock(EncryptorService.class),
            mock(ConnectionSecrets.class),
            new CorsService(List.of(ORIGIN)),
            clientProvider,
            mock(ConnectionRegionHints.class),
            mock(ApplicationEventPublisher.class));

    private final S3ConnectionEntity connection = new S3ConnectionEntity();

    @BeforeEach
    void ownedConnection() {
        connection.setId(CONNECTION_ID);
        connection.setUserId(OWNER_ID);
        connection.setConnector(Connector.S3);
        when(repository.findByIdAndUserId(CONNECTION_ID, OWNER_ID)).thenReturn(Optional.of(connection));
        when(clientProvider.getStorageGateway(connection, BUCKET)).thenReturn(gateway);
        when(gateway.getCorsRules(BUCKET)).thenReturn(List.of());
    }

    @Test
    void applyingWritesTheRuleOnThatBucketOnly() {
        connection.setCorsAllowed(true);

        CorsOutcome outcome = service.setCorsForBucket(OWNER_ID, CONNECTION_ID, BUCKET, ORIGIN);

        assertThat(outcome).isEqualTo(CorsOutcome.of(BUCKET, CorsStatus.CONFIGURED));
        verify(gateway).putCorsRules(eq(BUCKET), any());
        verify(gateway, never()).listBuckets();
        verify(repository, never()).allowCors(any());
    }

    @Test
    void aSuccessfulApplyTurnsCorsBackOnForTheConnection() {
        connection.setCorsAllowed(false);

        service.setCorsForBucket(OWNER_ID, CONNECTION_ID, BUCKET, ORIGIN);

        verify(repository).allowCors(CONNECTION_ID);
    }

    @Test
    void aProviderWithoutACorsApiCountsAsSuccess() {
        connection.setCorsAllowed(false);
        when(gateway.getCorsRules(BUCKET)).thenThrow(StorageException.service("NotImplemented", 501, "no", null));

        CorsOutcome outcome = service.setCorsForBucket(OWNER_ID, CONNECTION_ID, BUCKET, ORIGIN);

        assertThat(outcome.status()).isEqualTo(CorsStatus.NOT_SUPPORTED);
        verify(repository).allowCors(CONNECTION_ID);
    }

    @Test
    void aRefusedWriteCarriesTheProvidersAnswerAndLeavesTheFlagAlone() {
        connection.setCorsAllowed(false);
        doThrow(StorageException.service(
                        "AccessDenied",
                        403,
                        "Access Denied (Service: S3, Status Code: 403)",
                        "User is not authorized to perform: s3:PutBucketCORS",
                        null,
                        null))
                .when(gateway)
                .putCorsRules(eq(BUCKET), any());

        CorsOutcome outcome = service.setCorsForBucket(OWNER_ID, CONNECTION_ID, BUCKET, ORIGIN);

        assertThat(outcome)
                .isEqualTo(CorsOutcome.failed(
                        BUCKET,
                        "AccessDenied",
                        new ProviderError(403, "User is not authorized to perform: s3:PutBucketCORS")));
        verify(repository, never()).allowCors(any());
    }

    @Test
    void aMissingBucketIsAFailedOutcomeNamingIt() {
        when(gateway.getCorsRules(BUCKET))
                .thenThrow(StorageException.service(
                        "NoSuchBucket", 404, "x", "The specified bucket does not exist", null, null));

        assertThat(service.setCorsForBucket(OWNER_ID, CONNECTION_ID, BUCKET, ORIGIN))
                .isEqualTo(CorsOutcome.failed(
                        BUCKET, "NoSuchBucket", new ProviderError(404, "The specified bucket does not exist")));
    }

    /** The lookup is scoped by owner, so a recipient and a stranger both resolve to no row. */
    @Test
    void anyoneButTheOwnerCannotApply() {
        when(repository.findByIdAndUserId(CONNECTION_ID, 2L)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> service.setCorsForBucket(2L, CONNECTION_ID, BUCKET, ORIGIN))
                .isInstanceOfSatisfying(
                        ResponseStatusException.class,
                        e -> assertThat(e.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND));
        verifyNoInteractions(gateway);
    }

    @Test
    void aBlankBucketIsRefusedBeforeAnyStorageCall() {
        assertThatThrownBy(() -> service.setCorsForBucket(OWNER_ID, CONNECTION_ID, " ", ORIGIN))
                .isInstanceOfSatisfying(
                        ResponseStatusException.class,
                        e -> assertThat(e.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST));
        verifyNoInteractions(gateway);
    }
}
