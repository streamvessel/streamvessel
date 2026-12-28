package com.streamvessel.be.zoom;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.controller.dto.settings.S3ConnectionDto;
import com.streamvessel.be.recording.CompanyConnectionsOffException;
import com.streamvessel.be.recording.MonthProbeProperties;
import com.streamvessel.be.recording.SpacedCalls;
import com.streamvessel.be.recording.archive.ArchiveRuleRepository;
import com.streamvessel.be.recording.dto.AuthorizeResponse;
import com.streamvessel.be.recording.oauth.OAuthState;
import com.streamvessel.be.recording.token.OAuthConnectionTokenRepository;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.util.Base64Url;
import com.streamvessel.be.util.OptionalBean;
import com.streamvessel.be.util.Sha256;
import com.streamvessel.be.zoom.api.ZoomApi;
import com.streamvessel.be.zoom.api.ZoomInvalidGrantException;
import com.streamvessel.be.zoom.api.ZoomOAuthClient;
import com.streamvessel.be.zoom.api.ZoomTokens;
import com.streamvessel.be.zoom.api.ZoomUser;
import com.streamvessel.be.zoom.token.ZoomTokenService;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.util.UriComponentsBuilder;

class ZoomConnectServiceTest {

    private static final Instant NOW = Instant.parse("2026-10-31T10:00:00Z");
    private static final String REDIRECT = "https://app.streamvessel.test/assets/oauth2-callback.html";
    private static final UUID CID = UUID.fromString("11111111-2222-3333-4444-555555555555");

    private final ZoomProperties properties = new ZoomProperties(
            new ZoomProperties.App("personal-client", "psecret", null),
            new ZoomProperties.App(null, null, null),
            List.of(REDIRECT));
    private final ZoomStateSealer sealer =
            new ZoomStateSealer(new EncryptorService("test-password", 100), Clock.fixed(NOW, ZoneOffset.UTC));
    private final ZoomOAuthClient oauth = mock(ZoomOAuthClient.class);
    private final ZoomApi api = mock(ZoomApi.class);
    private final ZoomTokenService tokenService = mock(ZoomTokenService.class);
    private final OAuthConnectionTokenRepository tokens = mock(OAuthConnectionTokenRepository.class);
    private final S3ConnectionService connections = mock(S3ConnectionService.class);
    private final ArchiveRuleRepository rules = mock(ArchiveRuleRepository.class);
    private final ZoomBrowseService browse = new ZoomBrowseService(
            connections,
            tokenService,
            new ZoomClient(tokenService, api),
            Clock.fixed(NOW, ZoneOffset.UTC),
            new SpacedCalls(),
            new MonthProbeProperties(Duration.ZERO, Duration.ZERO, Duration.ZERO),
            OptionalBean.none(CompanyZoom.class));
    private final ZoomConnectService service = new ZoomConnectService(
            properties,
            sealer,
            oauth,
            api,
            tokenService,
            tokens,
            connections,
            browse,
            rules,
            mock(PlatformTransactionManager.class),
            Clock.fixed(NOW, ZoneOffset.UTC));

    private static HttpStatus statusOf(Throwable e) {
        return HttpStatus.valueOf(((ResponseStatusException) e).getStatusCode().value());
    }

    @Test
    void theAuthorizeUrlCarriesTheClientRedirectStateAndAnS256Challenge() {
        AuthorizeResponse response = service.authorize(1L, "personal", REDIRECT, null);

        var query = UriComponentsBuilder.fromUriString(response.authorizeUrl())
                .build()
                .getQueryParams();
        assertThat(response.authorizeUrl()).startsWith("https://zoom.us/oauth/authorize?");
        assertThat(query.getFirst("response_type")).isEqualTo("code");
        assertThat(query.getFirst("client_id")).isEqualTo("personal-client");
        assertThat(query.getFirst("code_challenge_method")).isEqualTo("S256");
        assertThat(query).doesNotContainKey("scope");
        assertThat(java.net.URLDecoder.decode(query.getFirst("redirect_uri"), java.nio.charset.StandardCharsets.UTF_8))
                .isEqualTo(REDIRECT);
        assertThat(query.getFirst("state")).isEqualTo(response.state());

        OAuthState<ZoomKind> state = sealer.open(response.state(), 1L);
        assertThat(query.getFirst("code_challenge")).isEqualTo(Base64Url.encode(Sha256.bytes(state.codeVerifier())));
        assertThat(state.expiresAt()).isEqualTo(NOW.plus(ZoomConnectService.STATE_LIFETIME));
    }

    @Test
    void anUnlistedRedirectOrAnUnconfiguredKindIsABadRequest() {
        assertThatThrownBy(() -> service.authorize(1L, "personal", "https://evil.test/cb", null))
                .satisfies(e -> assertThat(statusOf(e)).isEqualTo(HttpStatus.BAD_REQUEST));
        assertThatThrownBy(() -> service.authorize(1L, "company", REDIRECT, null))
                .satisfies(e -> assertThat(statusOf(e)).isEqualTo(HttpStatus.BAD_REQUEST));
    }

    @Test
    void completingCreatesAZoomConnectionAndStoresItsTokens() {
        String state = service.authorize(1L, "personal", REDIRECT, null).state();
        ZoomTokens granted = new ZoomTokens("a", "r", 3600);
        when(oauth.exchange(eq(properties.personal()), eq("code"), eq(REDIRECT), anyString()))
                .thenReturn(granted);
        when(api.getUser("a", "me"))
                .thenReturn(new ZoomUser("zu1", "me@zoom.test", "Ann", "Lee", null, "Europe/Berlin", null, "acc1"));
        S3ConnectionEntity created = new S3ConnectionEntity();
        created.setId(CID);
        created.setConnector(Connector.ZOOM);
        created.setAccount("me@zoom.test");
        created.setConnectionName("Zoom (me@zoom.test)");
        when(connections.createOAuthConnection(1L, Connector.ZOOM, "Zoom (me@zoom.test)", "me@zoom.test"))
                .thenReturn(created);

        S3ConnectionDto dto = service.complete(1L, "code", state, null);

        verify(tokenService).store(CID, ZoomKind.PERSONAL, granted, "acc1", "zu1", "Europe/Berlin");
        assertThat(dto.getConnector()).isEqualTo(Connector.ZOOM);
        assertThat(dto.getGrantKind()).isEqualTo("personal");
        assertThat(dto.getGrantStatus()).isEqualTo("active");
    }

    @Test
    void aRefusedCodeIsABadRequest() {
        String state = service.authorize(1L, "personal", REDIRECT, null).state();
        when(oauth.exchange(any(), any(), any(), any())).thenThrow(new ZoomInvalidGrantException("spent"));

        assertThatThrownBy(() -> service.complete(1L, "code", state, null)).satisfies(e -> {
            assertThat(statusOf(e)).isEqualTo(HttpStatus.BAD_REQUEST);
            assertThat(((ResponseStatusException) e).getReason())
                    .isEqualTo("Zoom did not accept the sign-in; start it again");
        });
    }

    @Test
    void aKindThisServerDoesNotOfferIsRefusedBeforeAndAfterTheSignIn() {
        doThrow(new CompanyConnectionsOffException("Zoom")).when(tokenService).requireOffered(ZoomKind.COMPANY);
        String state =
                sealer.seal(new OAuthState<>(1L, ZoomKind.COMPANY, "verifier", REDIRECT, null, NOW.plusSeconds(60)));

        assertThatThrownBy(() -> service.authorize(1L, "company", REDIRECT, null))
                .isInstanceOf(CompanyConnectionsOffException.class);
        assertThatThrownBy(() -> service.complete(1L, "code", state, null))
                .isInstanceOf(CompanyConnectionsOffException.class);
        verify(oauth, never()).exchange(any(), any(), any(), any());
    }

    @Test
    void someoneElsesStateIsForbiddenAndNothingIsExchanged() {
        String state = service.authorize(1L, "personal", REDIRECT, null).state();

        assertThatThrownBy(() -> service.complete(2L, "code", state, null))
                .satisfies(e -> assertThat(statusOf(e)).isEqualTo(HttpStatus.FORBIDDEN));
        verify(oauth, never()).exchange(any(), any(), any(), any());
    }

    @Test
    void reconnectingAsAnotherZoomUserIsRefused() {
        S3ConnectionEntity existing = new S3ConnectionEntity();
        existing.setId(CID);
        existing.setConnector(Connector.ZOOM);
        when(connections.getConnection(1L, CID)).thenReturn(existing);
        com.streamvessel.be.recording.token.OAuthConnectionToken row =
                new com.streamvessel.be.recording.token.OAuthConnectionToken();
        row.setGrantKind("personal");
        row.setExternalUserId("zu1");
        when(tokens.findById(CID)).thenReturn(Optional.of(row));
        String state = service.authorize(1L, "personal", REDIRECT, CID).state();
        when(oauth.exchange(any(), any(), any(), any())).thenReturn(new ZoomTokens("a", "r", 3600));
        when(api.getUser("a", "me"))
                .thenReturn(new ZoomUser("zu2", "b@zoom.test", null, null, null, null, null, "acc"));

        assertThatThrownBy(() -> service.complete(1L, "code", state, null))
                .satisfies(e -> assertThat(statusOf(e)).isEqualTo(HttpStatus.BAD_REQUEST));
        verify(tokenService, never()).store(any(), any(), any(), any(), any(), any());
    }

    @Test
    void nothingIsReachableWhenNoAppIsConfigured() {
        ZoomConnectService off = new ZoomConnectService(
                new ZoomProperties(
                        new ZoomProperties.App(null, null, null),
                        new ZoomProperties.App(null, null, null),
                        List.of(REDIRECT)),
                sealer,
                oauth,
                api,
                tokenService,
                tokens,
                connections,
                browse,
                rules,
                mock(PlatformTransactionManager.class),
                Clock.fixed(NOW, ZoneOffset.UTC));

        assertThatThrownBy(() -> off.authorize(1L, "personal", REDIRECT, null))
                .satisfies(e -> assertThat(statusOf(e)).isEqualTo(HttpStatus.NOT_FOUND));
    }
}
