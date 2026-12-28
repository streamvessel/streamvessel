package com.streamvessel.be.webex;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.recording.MonthProbeProperties;
import com.streamvessel.be.recording.SpacedCalls;
import com.streamvessel.be.recording.dto.MonthsResponse;
import com.streamvessel.be.recording.oauth.OAuthApiClient.ApiCall;
import com.streamvessel.be.recording.token.OAuthConnectionToken;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.S3ConnectionEntity;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.service.account.S3ConnectionService;
import com.streamvessel.be.util.OptionalBean;
import com.streamvessel.be.webex.WebexBrowseService.Cursor;
import com.streamvessel.be.webex.WebexBrowseService.Window;
import com.streamvessel.be.webex.api.WebexApi;
import com.streamvessel.be.webex.api.WebexRecording;
import com.streamvessel.be.webex.api.WebexRecordingPage;
import com.streamvessel.be.webex.token.WebexTokenService;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.YearMonth;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

class WebexBrowseServiceTest {

    private static final UUID CONNECTION = UUID.fromString("11111111-2222-3333-4444-555555555555");

    private final List<Duration> waits = new CopyOnWriteArrayList<>();
    private final S3ConnectionService connections = mock(S3ConnectionService.class);
    private final WebexTokenService tokens = mock(WebexTokenService.class);
    private final WebexClient webex = mock(WebexClient.class);
    private final WebexApi api = mock(WebexApi.class);
    private final WebexPageTokens pageTokens = new WebexPageTokens(new EncryptorService("test-password", 100));
    private final CompanyWebex company = mock(CompanyWebex.class);
    private final WebexBrowseService service = new WebexBrowseService(
            connections,
            tokens,
            webex,
            api,
            pageTokens,
            Clock.fixed(Instant.parse("2026-10-31T10:00:00Z"), ZoneOffset.UTC),
            new SpacedCalls(waits::add),
            new MonthProbeProperties(Duration.ZERO, Duration.ZERO, Duration.ofMillis(250)),
            OptionalBean.of(CompanyWebex.class, company));

    @Test
    void aMonthsWindowsAreSummedAndAMonthWithNoRecordingIsLeftOut() {
        S3ConnectionEntity connection = new S3ConnectionEntity();
        connection.setConnector(Connector.WEBEX);
        when(connections.getConnection(1L, CONNECTION)).thenReturn(connection);
        OAuthConnectionToken grant = new OAuthConnectionToken();
        grant.setGrantKind("personal");
        grant.setTimeZone("UTC");
        when(tokens.grant(CONNECTION)).thenReturn(grant);
        when(webex.call(eq(CONNECTION), any()))
                .thenAnswer(call -> ((ApiCall<WebexApi, ?>) call.getArgument(1)).apply(api, "tok"));
        when(api.listRecordings(eq("tok"), any(), any(), any(), anyInt(), anyBoolean(), any()))
                .thenAnswer(call ->
                        ((Instant) call.getArgument(2)).atZone(ZoneOffset.UTC).getMonthValue() == 10
                                ? new WebexRecordingPage(List.of(mock(WebexRecording.class)), null)
                                : new WebexRecordingPage(List.of(), null));

        MonthsResponse months = service.months(1L, CONNECTION, "me", 2026, false);

        assertThat(months.months()).containsExactly(new MonthsResponse.Month(10, 2));
        assertThat(waits).isNotEmpty().containsOnly(Duration.ofMillis(250));
    }

    @Test
    void aMonthIsListedInWindowsWebexAcceptsThatMeetEndToEnd() {
        ZoneId berlin = ZoneId.of("Europe/Berlin");
        List<Window> windows = WebexBrowseService.windows(YearMonth.of(2026, 10), berlin);

        assertThat(windows).hasSize(2);
        assertThat(windows.getFirst().from()).isEqualTo(Instant.parse("2026-09-30T22:00:00Z"));
        assertThat(windows.getLast().to()).isEqualTo(Instant.parse("2026-10-31T23:00:00Z"));
        assertThat(windows.getFirst().to()).isEqualTo(windows.getLast().from());
        assertThat(windows)
                .allSatisfy(
                        w -> assertThat(Duration.between(w.from(), w.to())).isLessThanOrEqualTo(Duration.ofDays(30)));
    }

    @Test
    void thePageTokenCarriesTheWindowAndWebexsLink() {
        Cursor cursor = new Cursor(1, "https://webexapis.com/v1/recordings?cursor=x");

        assertThat(Cursor.parse(cursor.plain(), 2)).isEqualTo(cursor);
        assertThat(Cursor.parse(new Cursor(1, null).plain(), 2)).isEqualTo(new Cursor(1, null));
        assertThat(Cursor.parse(null, 2)).isEqualTo(new Cursor(0, null));
        assertThatThrownBy(() -> Cursor.parse(cursor.plain(), 1)).isInstanceOf(ResponseStatusException.class);
        assertThatThrownBy(() -> Cursor.parse("x\ny", 2)).isInstanceOf(ResponseStatusException.class);
    }

    @Test
    void aPageTokenOpensOnlyForTheConnectionItWasSealedFor() {
        String sealed = pageTokens.seal(CONNECTION, "0\nhttps://webexapis.com/v1/recordings?cursor=x");

        assertThat(pageTokens.open(CONNECTION, sealed)).isEqualTo("0\nhttps://webexapis.com/v1/recordings?cursor=x");
        assertThatThrownBy(() -> pageTokens.open(UUID.randomUUID(), sealed))
                .isInstanceOf(ResponseStatusException.class);
        assertThatThrownBy(() -> pageTokens.open(CONNECTION, "bm90LXNlYWxlZA"))
                .isInstanceOf(ResponseStatusException.class);
    }

    @Test
    void aPersonalConnectionHasOnlyMeAndACompanyOneAsksTheCompanyCode() {
        assertThat(service.hostEmail(WebexKind.PERSONAL, null)).isNull();
        assertThat(service.hostEmail(WebexKind.PERSONAL, "me")).isNull();
        assertThatThrownBy(() -> service.hostEmail(WebexKind.PERSONAL, "ann@corp.test"))
                .isInstanceOf(ResponseStatusException.class);

        when(company.hostEmail("ann@corp.test")).thenReturn("ann@corp.test");
        assertThat(service.hostEmail(WebexKind.COMPANY, " ann@corp.test ")).isEqualTo("ann@corp.test");
        assertThat(service.hostEmail(WebexKind.COMPANY, "me")).isNull();
    }
}
