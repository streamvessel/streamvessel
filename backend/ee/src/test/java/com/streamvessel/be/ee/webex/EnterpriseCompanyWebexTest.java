package com.streamvessel.be.ee.webex;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.recording.SourceRecording;
import com.streamvessel.be.recording.archive.ArchiveRule;
import com.streamvessel.be.recording.token.OAuthConnectionToken;
import com.streamvessel.be.security.EncryptorService;
import com.streamvessel.be.util.OptionalBean;
import com.streamvessel.be.webex.CompanyWebex;
import com.streamvessel.be.webex.WebexClient;
import com.streamvessel.be.webex.WebexPageTokens;
import com.streamvessel.be.webex.WebexRecordingSource;
import com.streamvessel.be.webex.api.WebexApi;
import com.streamvessel.be.webex.api.WebexPeoplePage;
import com.streamvessel.be.webex.api.WebexPerson;
import com.streamvessel.be.webex.api.WebexRecording;
import com.streamvessel.be.webex.api.WebexRecordingPage;
import com.streamvessel.be.webex.token.WebexTokenService;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

/** The organization's hosts as the Explorer lists them and an archive run walks them. */
class EnterpriseCompanyWebexTest {

    private static final UUID SOURCE = UUID.fromString("11111111-2222-3333-4444-555555555555");
    private static final String NEXT = "https://webexapis.com/v1/people?cursor=x";
    private static final Instant START = Instant.parse("2026-10-20T12:00:00Z");

    private final WebexApi api = mock(WebexApi.class);
    private final WebexTokenService tokens = mock(WebexTokenService.class);
    private final WebexClient client = new WebexClient(tokens, api);
    private final WebexPageTokens pageTokens = new WebexPageTokens(new EncryptorService("test-password", 100));
    private final EnterpriseCompanyWebex company = new EnterpriseCompanyWebex(client, pageTokens);

    @BeforeEach
    void setUp() {
        when(tokens.accessToken(SOURCE)).thenReturn("tok");
        when(api.listPeople("tok", null))
                .thenReturn(new WebexPeoplePage(List.of(person("p1", "ann@corp.test"), person("p2", null)), NEXT));
        when(api.listPeople("tok", NEXT)).thenReturn(new WebexPeoplePage(List.of(person("p3", "bob@corp.test")), null));
    }

    private static WebexPerson person(String id, String email) {
        return new WebexPerson(id, email, "Name", "org", "UTC", null);
    }

    private static ArchiveRule rule(String users) {
        ArchiveRule rule = new ArchiveRule();
        rule.setSourceConnectionId(SOURCE);
        rule.setSourceUserIds(users);
        return rule;
    }

    private static WebexRecording recording(String hostEmail) {
        return new WebexRecording(
                "r1",
                "m1",
                "Weekly sync",
                START,
                START,
                hostEmail,
                "MP4",
                600,
                10,
                "available",
                null,
                null,
                null,
                null);
    }

    @Test
    void theSignInAsksForTheAdminScopesToo() {
        assertThat(company.scopes())
                .isEqualTo("spark:people_read meeting:recordings_read meeting:recordings_write"
                        + " spark-admin:people_read meeting:admin_recordings_read meeting:admin_recordings_write");
    }

    @Test
    void peopleWithAnEmailAreListedAndTheNextPageIsSealed() {
        var first = company.users(SOURCE, null);
        var second = company.users(SOURCE, first.nextPageToken());

        assertThat(first.users()).extracting(u -> u.id()).containsExactly("ann@corp.test");
        assertThat(first.nextPageToken()).doesNotContain("webexapis");
        assertThat(second.users()).extracting(u -> u.id()).containsExactly("bob@corp.test");
        assertThat(second.nextPageToken()).isNull();
        assertThatThrownBy(() -> company.users(SOURCE, NEXT)).isInstanceOf(ResponseStatusException.class);
    }

    @Test
    void aHostIsNamedByEmail() {
        assertThat(company.hostEmail("ann@corp.test")).isEqualTo("ann@corp.test");
        assertThatThrownBy(() -> company.hostEmail("person-id")).isInstanceOf(ResponseStatusException.class);
    }

    @Test
    void aRuleCoversTheHostsItNamesOrEveryone() {
        assertThat(company.hosts(rule("cy@corp.test,ann@corp.test"))).containsExactly("cy@corp.test", "ann@corp.test");
        assertThat(company.hosts(rule(null))).containsExactly("ann@corp.test", "bob@corp.test");
    }

    @Test
    void aRunListsEachHostAndKeepsTheirRecordingsApart() {
        OAuthConnectionToken grant = new OAuthConnectionToken();
        grant.setGrantKind("company");
        grant.setTimeZone("UTC");
        when(tokens.grant(SOURCE)).thenReturn(grant);
        when(api.listRecordings(eq("tok"), any(), any(), any(), anyInt(), anyBoolean(), any()))
                .thenAnswer(call -> new WebexRecordingPage(
                        List.of(recording("ann@corp.test".equals(call.getArgument(1)) ? "host@corp.test" : null)),
                        null));
        WebexRecordingSource source = new WebexRecordingSource(
                client, api, tokens, Clock.systemUTC(), OptionalBean.of(CompanyWebex.class, company));
        List<SourceRecording> walked = new ArrayList<>();
        LocalDate day = LocalDate.parse("2026-10-20");

        source.walk(rule(null), day, day, Instant.EPOCH, walked::add);

        assertThat(walked).extracting(SourceRecording::userId).containsExactly("ann@corp.test", "bob@corp.test");
        assertThat(walked)
                .extracting(SourceRecording::parent)
                .containsExactly("host@corp.test/2026/10/", "bob@corp.test/2026/10/");
    }
}
