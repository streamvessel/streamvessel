package com.streamvessel.be.ee.integration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.StreamVesselApplication;
import com.streamvessel.be.ee.provider.federation.FederatedConnectionService;
import com.streamvessel.be.integration.AbstractPostgresIT;
import com.streamvessel.be.provider.ProviderProperties;
import com.streamvessel.be.provider.TestProviderProperties;
import com.streamvessel.be.repository.S3ConnectionRepository;
import com.streamvessel.be.repository.entity.CredentialMode;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.service.ConnectionRegionHints;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;

/** V050 against a real PostgreSQL: one federated connection per user and provider. */
@SpringBootTest(classes = StreamVesselApplication.class)
@ActiveProfiles("flyway-it")
class FederatedConnectionIT extends AbstractPostgresIT {

    private static final String ISSUER = "https://console.provider.test";
    private static final long USER_ID = 5080L;

    @Autowired
    private S3ConnectionRepository connections;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private ConnectionRegionHints regionHints;

    private FederatedConnectionService service;

    @BeforeEach
    void dedicatedInstall() {
        connections.deleteAll(connections.findAllByUserId(USER_ID));
        // Built by hand: the context is the shared install, which refuses a storage endpoint.
        var provider = new ProviderProperties(
                true,
                List.of(),
                "https://s3.provider.test",
                TestProviderProperties.noBranding(),
                TestProviderProperties.bridge(true));
        service = new FederatedConnectionService(connections, regionHints, provider, transactionManager);
    }

    @Test
    void aSecondSignInReusesTheSameConnection() {
        S3ConnectionEntity first = service.findOrCreate(USER_ID, ISSUER);
        S3ConnectionEntity second = service.findOrCreate(USER_ID, ISSUER);

        assertThat(second.getId()).isEqualTo(first.getId());
        assertThat(connections.findAllByUserId(USER_ID)).singleElement().satisfies(row -> {
            assertThat(row.getCredentialMode()).isEqualTo(CredentialMode.FEDERATED);
            assertThat(row.getIdentityIssuer()).isEqualTo(ISSUER);
            assertThat(row.getSecretKey()).isNull();
        });
    }

    @Test
    void anotherProviderGetsItsOwnConnection() {
        S3ConnectionEntity first = service.findOrCreate(USER_ID, ISSUER);
        S3ConnectionEntity other = service.findOrCreate(USER_ID, "https://other-console.provider.test");

        assertThat(other.getId()).isNotEqualTo(first.getId());
    }

    @Test
    void theDatabaseRefusesASecondFederatedConnectionForTheSameProvider() {
        service.findOrCreate(USER_ID, ISSUER);

        assertThatThrownBy(() -> connections.saveAndFlush(federated()))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void theDatabaseRefusesAFederatedConnectionWithoutAnIssuer() {
        S3ConnectionEntity noIssuer = federated();
        noIssuer.setIdentityIssuer(null);

        assertThatThrownBy(() -> connections.saveAndFlush(noIssuer))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void connectionsWithStoredKeysAreNotLimited() {
        connections.saveAndFlush(storedKey());
        connections.saveAndFlush(storedKey());

        assertThat(connections.findAllByUserId(USER_ID)).hasSize(2);
        assertThat(connections.findAllByUserId(USER_ID))
                .allSatisfy(row -> assertThat(row.getCredentialMode()).isEqualTo(CredentialMode.STORED_KEY));
    }

    private static S3ConnectionEntity federated() {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setUserId(USER_ID);
        connection.setCredentialMode(CredentialMode.FEDERATED);
        connection.setIdentityIssuer(ISSUER);
        connection.setServiceEndpoint("https://s3.provider.test");
        connection.setConnectionName("Storage");
        return connection;
    }

    private static S3ConnectionEntity storedKey() {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setUserId(USER_ID);
        connection.setAccessKey("AKIAEXAMPLE");
        connection.setServiceEndpoint("https://s3.example.test");
        connection.setConnectionName("Mine");
        return connection;
    }
}
