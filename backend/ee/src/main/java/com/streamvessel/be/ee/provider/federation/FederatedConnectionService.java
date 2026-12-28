package com.streamvessel.be.ee.provider.federation;

import com.streamvessel.be.ee.ConditionalOnEnterprise;
import com.streamvessel.be.provider.ProviderProperties;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.CredentialMode;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.ConnectionRegionHints;
import java.util.Objects;
import java.util.Optional;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The one federated connection each user has per identity provider, created on their first sign-in
 * and reused on every later one. It is unscoped, so server-side copies between the user's buckets
 * stay on one connection. See ee/docs/design-notes/federated-connections.md.
 */
@Service
@ConditionalOnEnterprise
public class FederatedConnectionService {

    /** The connection's name when the provider set no {@code provider.branding.name}. */
    static final String DEFAULT_NAME = "Storage";

    private final S3ConnectionRepository connections;
    private final ConnectionRegionHints regionHints;
    private final ProviderProperties provider;
    private final TransactionTemplate newTransaction;

    public FederatedConnectionService(
            S3ConnectionRepository connections,
            ConnectionRegionHints regionHints,
            ProviderProperties provider,
            PlatformTransactionManager transactionManager) {
        this.connections = connections;
        this.regionHints = regionHints;
        this.provider = provider;
        // Its own transaction, so a lost race rolls back and the re-read can run.
        this.newTransaction = new TransactionTemplate(transactionManager);
        this.newTransaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    /**
     * The user's federated connection for {@code issuer}, created on their first sign-in, on the
     * current {@code provider.storage-endpoint}. Must not run inside a transaction.
     *
     * @throws IllegalStateException when this install sets no {@code provider.storage-endpoint}
     */
    @Transactional(propagation = Propagation.NEVER)
    public S3ConnectionEntity findOrCreate(long userId, String issuer) {
        if (issuer == null || issuer.isBlank()) {
            throw new IllegalArgumentException("A federated connection needs the identity provider's issuer");
        }
        String endpoint = storageEndpoint();
        Optional<S3ConnectionEntity> existing = find(userId, issuer);
        if (existing.isPresent()) {
            return withCurrentEndpoint(existing.get(), endpoint);
        }
        try {
            return newTransaction.execute(status -> connections.saveAndFlush(newConnection(userId, issuer, endpoint)));
        } catch (DataIntegrityViolationException raceLost) {
            // Another first sign-in created it (uq_s3_connections_federated); use that one.
            return find(userId, issuer).orElseThrow(() -> raceLost);
        }
    }

    /**
     * The user's federated connection, if they signed in through the provider. A dedicated install
     * signs users in through one identity provider; with two, this takes the first by issuer, and
     * the session would have to carry its issuer to pick the right one.
     */
    public Optional<S3ConnectionEntity> findForUser(long userId) {
        return connections.findFirstByUserIdAndCredentialModeOrderByIdentityIssuer(userId, CredentialMode.FEDERATED);
    }

    private Optional<S3ConnectionEntity> find(long userId, String issuer) {
        return connections.findByUserIdAndCredentialModeAndIdentityIssuer(userId, CredentialMode.FEDERATED, issuer);
    }

    private S3ConnectionEntity withCurrentEndpoint(S3ConnectionEntity connection, String endpoint) {
        if (Objects.equals(connection.getServiceEndpoint(), endpoint)) {
            return connection;
        }
        connection.setServiceEndpoint(endpoint);
        // Regions learned on the old endpoint do not hold on the new one, as S3ConnectionService
        // clears them when a user changes theirs.
        connection.setRegionHints(null);
        S3ConnectionEntity saved = connections.save(connection);
        regionHints.forget(saved.getId());
        return saved;
    }

    private S3ConnectionEntity newConnection(long userId, String issuer, String endpoint) {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setUserId(userId);
        connection.setConnector(Connector.S3);
        connection.setCredentialMode(CredentialMode.FEDERATED);
        connection.setIdentityIssuer(issuer);
        connection.setServiceEndpoint(endpoint);
        connection.setConnectionName(connectionName());
        // The provider sets CORS; CorsService never runs on this connection.
        connection.setCorsAllowed(false);
        return connection;
    }

    private String storageEndpoint() {
        String endpoint = provider.storageEndpoint();
        if (endpoint == null || endpoint.isBlank()) {
            throw new IllegalStateException(
                    "A federated connection needs the provider's S3 endpoint: set provider.storage-endpoint");
        }
        return endpoint.trim();
    }

    private String connectionName() {
        String name = provider.branding().name();
        return name == null || name.isBlank() ? DEFAULT_NAME : name.trim();
    }
}
