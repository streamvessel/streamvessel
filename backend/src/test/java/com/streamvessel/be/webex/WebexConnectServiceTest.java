package com.streamvessel.be.webex;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.recording.MonthProbeProperties;
import com.streamvessel.be.recording.SpacedCalls;
import com.streamvessel.be.recording.archive.ArchiveRuleRepository;
import com.streamvessel.be.recording.token.OAuthConnectionToken;
import com.streamvessel.be.recording.token.OAuthConnectionTokenRepository;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.util.OptionalBean;
import com.streamvessel.be.webex.api.WebexApi;
import com.streamvessel.be.webex.api.WebexInvalidGrantException;
import com.streamvessel.be.webex.api.WebexOAuthClient;
import com.streamvessel.be.webex.api.WebexPerson;
import com.streamvessel.be.webex.api.WebexTokens;
import com.streamvessel.be.webex.token.WebexTokenService;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.util.UriComponentsBuilder;
import org.springframework.web.util.UriUtils;

class WebexConnectServiceTest {

    private static final Instant NOW = Instant.parse("2026-10-31T10:00:00Z");
    private static final String REDIRECT = "https://app.streamvessel.test/assets/oauth2-callback.html";
    private static final UUID CID = UUID.fromString("11111111-2222-3333-4444-555555555555");

    private final WebexProperties properties =
            new WebexProperties("webex-client", "secret", List.of(REDIRECT), null, null);
    private final EncryptorService encryptor = new EncryptorService("test-password", 100);
    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
    private final WebexOAuthClient oauth = mock(WebexOAuthClient.class);
    private final WebexApi api = mock(WebexApi.class);
    private final WebexTokenService tokenService = mock(WebexTokenService.class);
    private final OAuthConnectionTokenRepository tokens = mock(OAuthConnectionTokenRepository.class);
    private final S3ConnectionService connections = mock(S3ConnectionService.class);
    private final CompanyWebex company = mock(CompanyWebex.class);
    private final WebexBrowseService browse = new WebexBrowseService(
            connections,
            tokenService,
            new WebexClient(tokenService, api),
            api,
            new WebexPageTokens(encryptor),
            clock,
            new SpacedCalls(),
            new MonthProbeProperties(Duration.ZERO, Duration.ZERO, Duration.ZERO),
            OptionalBean.of(CompanyWebex.class, company));
    private final PlatformTransactionManager transactionManager = mock(PlatformTransactionManager.class);
    private final WebexWebhooks webhooks = mock(WebexWebhooks.class);
    private final WebexConnectService service = new WebexConnectService(
            properties,
            new WebexStateSealer(encryptor, clock),
            oauth,
            api,
            tokenService,
            tokens,
            connections,
            browse,
            mock(ArchiveRuleRepository.class),
            webhooks,
            OptionalBean.of(CompanyWebex.class, company),
            transactionManager,
            clock);

    private static HttpStatus statusOf(Throwable e) {
        return HttpStatus.valueOf(((ResponseStatusException) e).getStatusCode().value());
    }

    private void existing(String kind, String webexUser) {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setId(CID);
        connection.setConnector(Connector.WEBEX);
        when(connections.getConnection(1L, CID)).thenReturn(connection);
        OAuthConnectionToken row = new OAuthConnectionToken();
        row.setGrantKind(kind);
        row.setExternalUserId(webexUser);
        when(tokens.findById(CID)).thenReturn(Optional.of(row));
    }

    @Test
    void bothKindsSignInThroughTheOneIntegrationAndOnlyCompanyAsksForTheCompanyScopes() {
        when(company.scopes()).thenReturn("admin:one admin:two");
        var personal = UriComponentsBuilder.fromUriString(
                        service.authorize(1L, "personal", REDIRECT, null).authorizeUrl())
                .build()
                .getQueryParams();
        var everyone = UriComponentsBuilder.fromUriString(
                        service.authorize(1L, "company", REDIRECT, null).authorizeUrl())
                .build()
                .getQueryParams();

        assertThat(personal.getFirst("client_id")).isEqualTo("webex-client");
        assertThat(everyone.getFirst("client_id")).isEqualTo("webex-client");
        assertThat(UriUtils.decode(personal.getFirst("scope"), StandardCharsets.UTF_8))
                .isEqualTo("spark:people_read meeting:recordings_read meeting:recordings_write");
        assertThat(UriUtils.decode(everyone.getFirst("scope"), StandardCharsets.UTF_8))
                .isEqualTo("admin:one admin:two");
    }

    @Test
    void reconnectingWithTheOtherKindIsRefused() {
        existing("personal", "p1");

        assertThatThrownBy(() -> service.authorize(1L, "company", REDIRECT, CID))
                .satisfies(e -> assertThat(statusOf(e)).isEqualTo(HttpStatus.BAD_REQUEST));
    }

    @Test
    void reconnectingAsAnotherWebexUserIsRefused() {
        existing("personal", "p1");
        String state = service.authorize(1L, "personal", REDIRECT, CID).state();
        when(oauth.exchange(eq("code"), eq(REDIRECT), anyString())).thenReturn(new WebexTokens("a", "r", 3600));
        when(api.me("a")).thenReturn(new WebexPerson("p2", "b@corp.test", "B", "org", null, null));

        assertThatThrownBy(() -> service.complete(1L, "code", state, null))
                .satisfies(e -> assertThat(statusOf(e)).isEqualTo(HttpStatus.BAD_REQUEST));
        verify(tokenService, never()).store(any(), any(), any(), any(), any(), any());
    }

    @Test
    void someoneElsesStateIsForbiddenAndNothingIsExchanged() {
        String state = service.authorize(1L, "personal", REDIRECT, null).state();

        assertThatThrownBy(() -> service.complete(2L, "code", state, null))
                .satisfies(e -> assertThat(statusOf(e)).isEqualTo(HttpStatus.FORBIDDEN));
        verify(oauth, never()).exchange(any(), any(), any());
    }

    @Test
    void completingStoresTheTokensThenRegistersTheWebhook() {
        when(company.scopes()).thenReturn("admin:one");
        String state = service.authorize(1L, "company", REDIRECT, null).state();
        WebexTokens granted = new WebexTokens("a", "r", 3600);
        when(oauth.exchange(eq("code"), eq(REDIRECT), anyString())).thenReturn(granted);
        when(api.me("a")).thenReturn(new WebexPerson("p1", "me@corp.test", "Me", "org", "Europe/Berlin", null));
        S3ConnectionEntity created = new S3ConnectionEntity();
        created.setId(CID);
        created.setConnector(Connector.WEBEX);
        when(connections.createOAuthConnection(1L, Connector.WEBEX, "Webex (me@corp.test)", "me@corp.test"))
                .thenReturn(created);

        service.complete(1L, "code", state, null);

        InOrder order = inOrder(tokenService, transactionManager, webhooks);
        order.verify(tokenService).store(CID, WebexKind.COMPANY, granted, "org", "p1", "Europe/Berlin");
        order.verify(transactionManager).commit(any());
        order.verify(webhooks).register(CID, WebexKind.COMPANY, "a");
    }

    @Test
    void aRefusedCodeIsABadRequestAndAnyOtherFailurePassesThrough() {
        String state = service.authorize(1L, "personal", REDIRECT, null).state();
        IllegalStateException outage = new IllegalStateException("down");
        when(oauth.exchange(any(), any(), any()))
                .thenThrow(new WebexInvalidGrantException("spent"))
                .thenThrow(outage);

        assertThatThrownBy(() -> service.complete(1L, "code", state, null)).satisfies(e -> {
            assertThat(statusOf(e)).isEqualTo(HttpStatus.BAD_REQUEST);
            assertThat(((ResponseStatusException) e).getReason())
                    .isEqualTo("Webex did not accept the sign-in; start it again");
        });
        assertThatThrownBy(() -> service.complete(1L, "code", state, null)).isSameAs(outage);
    }
}
