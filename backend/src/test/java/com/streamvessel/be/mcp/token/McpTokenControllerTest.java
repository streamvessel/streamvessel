package com.streamvessel.be.mcp.token;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.streamvessel.be.mcp.token.dto.CreateMcpTokenRequest;
import com.streamvessel.be.mcp.token.dto.McpTokenDto;
import com.streamvessel.be.mcp.token.dto.McpTokenScopeDto;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import jakarta.validation.Validation;
import jakarta.validation.Validator;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/**
 * A whole-account token carries no scope rows and relies on {@code list_connections} to say what
 * it reaches. A scoped one names its connections here, which is the only place those names are
 * checked before the token exists.
 */
class McpTokenControllerTest {

    private static final UUID CONNECTION_ID = UUID.fromString("11111111-2222-3333-4444-555555555555");
    private static final Validator VALIDATOR =
            Validation.buildDefaultValidatorFactory().getValidator();

    private final AuthService authService = mock(AuthService.class);
    private final McpTokenService mcpTokenService = mock(McpTokenService.class);
    private final ConnectionShareService connectionShareService = mock(ConnectionShareService.class);
    private final McpTokenScopeService mcpTokenScopeService = mock(McpTokenScopeService.class);
    private final McpTokenController controller = new McpTokenController(
            authService, mcpTokenService, new TokenScopeRows(connectionShareService, VALIDATOR), mcpTokenScopeService);

    /** A mutable list, as Jackson builds one: the controller asks an immutable one whether it
     *  contains null, which throws. */
    private static CreateMcpTokenRequest scopedTo(UUID connectionId) {
        return scopedTo(connectionId, null);
    }

    private static CreateMcpTokenRequest scopedTo(UUID connectionId, String keyPrefix) {
        return new CreateMcpTokenRequest(
                "agent",
                null,
                McpScope.READ,
                null,
                new ArrayList<>(List.of(new McpTokenScopeDto(connectionId, "bucket", keyPrefix, null))),
                null,
                null);
    }

    private User signedIn() {
        User user = new User();
        user.setId(42L);
        user.setEmail("user@example.invalid");
        when(authService.getUser()).thenReturn(user);
        return user;
    }

    private void resolvesTo(Connector connector) {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setId(CONNECTION_ID);
        connection.setUserId(42L);
        connection.setConnector(connector);
        when(connectionShareService.resolveAccess(any(User.class), any(UUID.class)))
                .thenReturn(ConnectionAccess.asOwner(connection));
    }

    /** Every tool the token would carry works on objects in buckets, so a scope naming another
     *  connector describes a token that could do nothing at all. */
    @Test
    void aTokenScopedToAConnectionWithNoObjectStorageIsRefusedBeforeItIsMinted() {
        signedIn();
        resolvesTo(Connector.GITHUB);

        assertThatThrownBy(() -> controller.create(scopedTo(CONNECTION_ID)))
                .isInstanceOf(ResponseStatusException.class)
                .hasMessageContaining("github")
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.BAD_REQUEST);

        verifyNoInteractions(mcpTokenService);
    }

    @ParameterizedTest
    @EnumSource(names = {"S3", "AZURE"})
    void aTokenScopedToAnObjectStorageConnectionIsMinted(Connector connector) {
        signedIn();
        resolvesTo(connector);
        McpAccessToken token = new McpAccessToken();
        token.setId(UUID.randomUUID());
        token.setName("agent");
        token.setFilePermissions(McpScope.READ.filePermissions());
        when(mcpTokenService.mint(any(), any(), any(), any(), any(), any(), any()))
                .thenReturn(new MintedToken(token, "svmcp_x"));

        assertThat(controller.create(scopedTo(CONNECTION_ID)).token()).isEqualTo("svmcp_x");
    }

    /** A client built before the file permissions still sends the old tier; it mints that preset. */
    @Test
    void theOldScopeFieldIsMintedAsItsPreset() {
        signedIn();
        McpAccessToken token = new McpAccessToken();
        token.setId(UUID.randomUUID());
        token.setFilePermissions(McpScope.WRITE.filePermissions());
        when(mcpTokenService.mint(any(), any(), any(), any(), any(), any(), any()))
                .thenReturn(new MintedToken(token, "svmcp_x"));

        var created =
                controller.create(new CreateMcpTokenRequest("agent", null, McpScope.WRITE, null, null, null, null));

        ArgumentCaptor<FilePermissions> minted = ArgumentCaptor.forClass(FilePermissions.class);
        verify(mcpTokenService).mint(any(), any(), minted.capture(), any(), any(), any(), any());
        assertThat(minted.getValue())
                .isEqualTo(FilePermissions.of(FilePermission.LIST, FilePermission.OPEN, FilePermission.WRITE));
        assertThat(created.filePermissions())
                .containsExactly(FilePermission.LIST, FilePermission.OPEN, FilePermission.WRITE);
        assertThat(created.scope()).isEqualTo(McpScope.WRITE);
    }

    /** The permissions win over the old tier when a client sends both. */
    @Test
    void filePermissionsTakePrecedenceOverTheOldScope() {
        var request = new CreateMcpTokenRequest(
                "uploader", List.of(FilePermission.WRITE), McpScope.FULL, null, null, null, null);

        assertThat(request.requestedFilePermissions()).isEqualTo(FilePermissions.of(FilePermission.WRITE));
        assertThat(request.isSomeFilePermissionChosen()).isTrue();
    }

    /** A JSON null in the list names no permission; it is not a server error. */
    @Test
    void aNullInThePermissionsIsIgnored() {
        var permissions = new ArrayList<FilePermission>();
        permissions.add(null);
        assertThat(new CreateMcpTokenRequest("x", permissions, null, null, null, null, null)
                        .isSomeFilePermissionChosen())
                .isFalse();
        permissions.add(FilePermission.WRITE);
        assertThat(new CreateMcpTokenRequest("x", permissions, null, null, null, null, null).requestedFilePermissions())
                .isEqualTo(FilePermissions.of(FilePermission.WRITE));
    }

    /** Neither field, or an empty list, is a token that could do nothing: Bean Validation refuses it. */
    @Test
    void anEmptySetIsRefused() {
        assertThat(new CreateMcpTokenRequest("x", List.of(), null, null, null, null, null).isSomeFilePermissionChosen())
                .isFalse();
        // An empty list is the caller's choice; the old field does not widen it.
        assertThat(new CreateMcpTokenRequest("x", List.of(), McpScope.FULL, null, null, null, null)
                        .isSomeFilePermissionChosen())
                .isFalse();
        assertThat(new CreateMcpTokenRequest("x", null, null, null, null, null, null).isSomeFilePermissionChosen())
                .isFalse();
    }

    /** A write-only token has no old tier at or below it, so the old field is null rather than a lie. */
    @Test
    void aWriteOnlyTokenListsNoOldTier() {
        McpAccessToken token = new McpAccessToken();
        token.setFilePermissions(FilePermissions.of(FilePermission.WRITE));

        var listed = McpTokenDto.from(token, List.of());

        assertThat(listed.filePermissions()).containsExactly(FilePermission.WRITE);
        assertThat(listed.scope()).isNull();
    }

    /** Whitespace and slashes go together: stripped one after the other, the slash behind a space
     *  survives, and a token scoped to "/team/" matches none of the keys under "team/". */
    @ParameterizedTest
    @ValueSource(strings = {" /team ", "/ /team", " / /team", "\u00A0/team", "\u0085/team", "//team/"})
    void leadingWhitespaceAndSlashesAreStrippedFromTheKeyPrefix(String keyPrefix) {
        signedIn();
        resolvesTo(Connector.S3);
        McpAccessToken token = new McpAccessToken();
        token.setId(UUID.randomUUID());
        token.setFilePermissions(McpScope.READ.filePermissions());
        when(mcpTokenService.mint(any(), any(), any(), any(), any(), any(), any()))
                .thenReturn(new MintedToken(token, "svmcp_x"));

        controller.create(scopedTo(CONNECTION_ID, keyPrefix));

        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<McpTokenScope>> rows = ArgumentCaptor.forClass(List.class);
        verify(mcpTokenService).mint(any(), any(), any(), any(), rows.capture(), any(), any());
        assertThat(rows.getValue()).extracting(McpTokenScope::getKeyPrefix).containsExactly("team/");
    }

    /** The DTO's own constraints hold without @Valid, which the consent screen's form field never gets. */
    @Test
    void aPlaceBreakingTheDtosConstraintsIsRefusedWithoutValid() {
        signedIn();
        resolvesTo(Connector.S3);

        for (McpTokenScopeDto place : List.of(
                new McpTokenScopeDto(null, "bucket", null, null),
                new McpTokenScopeDto(CONNECTION_ID, "b".repeat(256), null, null),
                new McpTokenScopeDto(CONNECTION_ID, "bucket", " ".repeat(1020) + "team/", null))) {
            assertThatThrownBy(() -> controller.create(new CreateMcpTokenRequest(
                            "agent", null, McpScope.READ, null, new ArrayList<>(List.of(place)), null, null)))
                    .isInstanceOf(ResponseStatusException.class)
                    .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                    .isEqualTo(HttpStatus.BAD_REQUEST);
        }
        verifyNoInteractions(mcpTokenService);
    }

    /** One answer for a place breaking several constraints, not whichever the validator's set yields. */
    @Test
    void aPlaceBreakingSeveralConstraintsIsAlwaysRefusedForTheSameOne() {
        signedIn();
        var request = new CreateMcpTokenRequest(
                "agent",
                null,
                McpScope.READ,
                null,
                new ArrayList<>(List.of(new McpTokenScopeDto(null, "b".repeat(256), null, null))),
                null,
                null);

        for (int run = 0; run < 5; run++) {
            assertThatThrownBy(() -> controller.create(request))
                    .isInstanceOf(ResponseStatusException.class)
                    .extracting(e -> ((ResponseStatusException) e).getReason())
                    .asString()
                    .startsWith("bucket ");
        }
    }

    /** Only slashes and spaces would read as the whole bucket: refused, as a blank bucket is. */
    @ParameterizedTest
    @ValueSource(strings = {"/", " ", " / "})
    void aKeyPrefixOfOnlySlashesAndSpacesIsRefused(String keyPrefix) {
        signedIn();
        resolvesTo(Connector.S3);

        assertThatThrownBy(() -> controller.create(scopedTo(CONNECTION_ID, keyPrefix)))
                .isInstanceOf(ResponseStatusException.class)
                .extracting(e -> ((ResponseStatusException) e).getStatusCode())
                .isEqualTo(HttpStatus.BAD_REQUEST);

        verifyNoInteractions(mcpTokenService);
    }

    /** Neither the extension's bearer nor an MCP token may change what a key reaches. */
    @Test
    void changingAKeysPlacesNeedsTheWebSession() {
        org.mockito.Mockito.doThrow(new ResponseStatusException(HttpStatus.FORBIDDEN))
                .when(authService)
                .requireWebSession();
        UUID tokenId = UUID.randomUUID();

        assertThatThrownBy(() -> controller.addScope(tokenId, new McpTokenScopeDto(CONNECTION_ID, "b", null, null)))
                .isInstanceOf(ResponseStatusException.class);
        assertThatThrownBy(() -> controller.removeScope(tokenId, UUID.randomUUID()))
                .isInstanceOf(ResponseStatusException.class);

        verifyNoInteractions(mcpTokenScopeService);
    }

    @Test
    void placesAreChangedAsTheSignedInUser() {
        User user = signedIn();
        UUID tokenId = UUID.randomUUID();
        UUID scopeId = UUID.randomUUID();
        McpTokenScopeDto place = new McpTokenScopeDto(CONNECTION_ID, "b", null, null);

        controller.addScope(tokenId, place);
        controller.removeScope(tokenId, scopeId);
        controller.onMyConnections();

        verify(mcpTokenScopeService).add(user, tokenId, place);
        verify(mcpTokenScopeService).remove(user, tokenId, scopeId);
        verify(mcpTokenScopeService).onConnectionsOf(42L);
    }
}
