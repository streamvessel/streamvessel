package com.streamvessel.be.owner;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.settings.S3ConnectionDto;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.UserService;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.service.account.SavedConnection;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.test.util.ReflectionTestUtils;

class OwnerStorageConnectorTest {

    private static final String FRANKFURT = "https://fra1.digitaloceanspaces.com";
    private static final String NEW_YORK = "https://nyc3.digitaloceanspaces.com";
    private static final String WEB_APP = "https://files.example.com";

    private final UserService users = mock(UserService.class);
    private final S3ConnectionService connections = mock(S3ConnectionService.class);
    private final SavedConnection saved = new SavedConnection(new S3ConnectionEntity(), List.of());

    @BeforeEach
    void ownerHasAnAccount() {
        User owner = new User();
        owner.setId(7L);
        when(users.resolveOrCreateByEmail("owner@example.com")).thenReturn(owner);
    }

    @Test
    void eachEndpointBecomesAConnectionNamedAfterItsRegion() throws Exception {
        when(connections.createConnection(any(), any(), any())).thenReturn(saved);

        connector("Spaces", FRANKFURT, NEW_YORK).run(null);

        var created = ArgumentCaptor.forClass(S3ConnectionDto.class);
        verify(connections, times(2)).createConnection(eq(7L), created.capture(), eq(WEB_APP));
        assertThat(created.getAllValues())
                .extracting(S3ConnectionDto::getConnectionName)
                .containsExactly("Spaces fra1", "Spaces nyc3");
        assertThat(created.getAllValues()).allSatisfy(connection -> {
            assertThat(connection.getAccessKey()).isEqualTo("access");
            assertThat(connection.getSecretKey()).isEqualTo("secret");
            assertThat(connection.isCorsAllowed()).isTrue();
        });
    }

    @Test
    void aConnectionTheOwnerHasIsLeftAlone() throws Exception {
        var existing = new S3ConnectionEntity();
        existing.setServiceEndpoint(FRANKFURT);
        existing.setAccessKey("access");
        when(connections.getConnections(7L)).thenReturn(List.of(existing));

        connector(null, FRANKFURT).run(null);

        verify(connections, never()).createConnection(any(), any(), any());
    }

    /** A key the provider has just created may be refused for a few seconds. */
    @Test
    void aRefusedKeyIsTriedAgain() throws Exception {
        when(connections.createConnection(any(), any(), any()))
                .thenThrow(new IllegalStateException("InvalidAccessKeyId"))
                .thenReturn(saved);

        connector(null, FRANKFURT).run(null);

        verify(connections, times(2)).createConnection(any(), any(), any());
    }

    @Test
    void storageThatStaysOutOfReachDoesNotStopTheServer() throws Exception {
        when(connections.createConnection(any(), any(), any())).thenThrow(new IllegalStateException("down"));

        connector(null, FRANKFURT).run(null);

        verify(connections, times(6)).createConnection(any(), any(), any());
    }

    @Test
    void withoutStorageNothingIsCreated() throws Exception {
        connector(null).run(null);

        verifyNoInteractions(users, connections);
    }

    @Test
    void storageWithoutAnOwnerOrKeysIsRefusedAtStartUp() {
        var storage = new OwnerProperties.Storage(List.of(FRANKFURT), "access", "secret", null);
        assertThatThrownBy(() -> new OwnerProperties("", storage)).hasMessageContaining("APP_OWNER_EMAIL");

        var keyless = new OwnerProperties.Storage(List.of(FRANKFURT), "access", "", null);
        assertThatThrownBy(() -> new OwnerProperties("owner@example.com", keyless))
                .hasMessageContaining("APP_OWNER_STORAGE_SECRET_KEY");
        assertThat(storage.toString()).doesNotContain("secret");
    }

    private OwnerStorageConnector connector(String name, String... endpoints) {
        var storage = new OwnerProperties.Storage(List.of(endpoints), "access", "secret", name);
        var connector =
                new OwnerStorageConnector(new OwnerProperties("owner@example.com", storage), users, connections);
        ReflectionTestUtils.setField(connector, "webAppOrigin", WEB_APP);
        return connector;
    }
}
