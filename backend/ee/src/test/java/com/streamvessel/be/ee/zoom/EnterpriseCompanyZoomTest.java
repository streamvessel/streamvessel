package com.streamvessel.be.ee.zoom;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.recording.MissingSourceUsersException;
import com.streamvessel.be.recording.SourceRecording;
import com.streamvessel.be.recording.SourceUser;
import com.streamvessel.be.recording.archive.ArchiveRule;
import com.streamvessel.be.util.OptionalBean;
import com.streamvessel.be.zoom.CompanyZoom;
import com.streamvessel.be.zoom.ZoomArchiveUser;
import com.streamvessel.be.zoom.ZoomClient;
import com.streamvessel.be.zoom.ZoomKind;
import com.streamvessel.be.zoom.ZoomRecordingSource;
import com.streamvessel.be.zoom.api.ZoomApi;
import com.streamvessel.be.zoom.api.ZoomApiException;
import com.streamvessel.be.zoom.api.ZoomMeeting;
import com.streamvessel.be.zoom.api.ZoomRecordingPage;
import com.streamvessel.be.zoom.api.ZoomUser;
import com.streamvessel.be.zoom.api.ZoomUserPage;
import com.streamvessel.be.zoom.token.ZoomTokenService;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

/** The account's users as the Explorer lists them, a rule names them, and an archive run walks them. */
class EnterpriseCompanyZoomTest {

    private static final UUID SOURCE = UUID.fromString("11111111-2222-3333-4444-555555555555");
    private static final LocalDate FROM = LocalDate.parse("2026-10-01");
    private static final LocalDate TO = LocalDate.parse("2026-10-31");

    private final ZoomTokenService tokens = mock(ZoomTokenService.class);
    private final ZoomApi api = mock(ZoomApi.class);
    private final ZoomClient client = new ZoomClient(tokens, api);
    private final EnterpriseCompanyZoom company = new EnterpriseCompanyZoom(client);
    private final ZoomRecordingSource source =
            new ZoomRecordingSource(client, tokens, OptionalBean.of(CompanyZoom.class, company));
    private final List<SourceRecording> walked = new ArrayList<>();

    @BeforeEach
    void setUp() {
        when(tokens.accessToken(SOURCE)).thenReturn("token");
        when(tokens.kindOf(SOURCE)).thenReturn(ZoomKind.COMPANY);
    }

    private static ZoomUser user(String id, String email) {
        return new ZoomUser(id, email, null, null, null, "UTC", null, "acc");
    }

    private static ZoomApiException gone() {
        return new ZoomApiException(404, "1001", "User does not exist");
    }

    private static ZoomMeeting meeting(String uuid, String hostEmail) {
        Instant start = Instant.parse("2026-10-20T12:00:00Z");
        return new ZoomMeeting(uuid, 1, "Weekly sync", start, 30, "u", hostEmail, 10, List.of());
    }

    /** The user's first window lists one meeting; every later one is empty. */
    private void lists(String user, ZoomMeeting meeting) {
        when(api.listRecordings(eq("token"), eq(user), any(), any(), anyInt(), any()))
                .thenAnswer(call -> new ZoomRecordingPage(
                        FROM.equals(call.getArgument(2)) ? List.of(meeting) : List.of(), null, 1));
    }

    private static ArchiveRule rule(String ids, String emails) {
        ArchiveRule rule = new ArchiveRule();
        rule.setSourceConnectionId(SOURCE);
        rule.setSourceUserIds(ids);
        rule.setSourceUserEmails(emails);
        return rule;
    }

    private void walk(ArchiveRule rule) {
        source.walk(rule, FROM, TO, Instant.EPOCH, walked::add);
    }

    @Test
    void usersAreListedAPageAtATime() {
        when(api.listUsers("token", "p1")).thenReturn(new ZoomUserPage(List.of(user("u1", "ann@corp.test")), "p2"));

        var page = company.users(SOURCE, "p1");

        assertThat(page.users()).singleElement().satisfies(u -> {
            assertThat(u.id()).isEqualTo("u1");
            assertThat(u.email()).isEqualTo("ann@corp.test");
        });
        assertThat(page.nextPageToken()).isEqualTo("p2");
    }

    @Test
    void aNamedUserIsStoredAsZoomsIdAndEmail() {
        when(api.getUser("token", "Ann@Corp.test")).thenReturn(user("u1", "ann@corp.test"));
        when(api.getUser("token", "me")).thenReturn(user("admin", " "));

        assertThat(source.resolveUsers(SOURCE, List.of("Ann@Corp.test", "me")))
                .containsExactly(new SourceUser("u1", "ann@corp.test"), new SourceUser("admin", "admin"));
    }

    @Test
    void aUserZoomDoesNotKnowOrGivesNoIdForIsABadRequestAndAnOutageIsNot() {
        when(api.getUser("token", "gone")).thenThrow(gone());
        when(api.getUser("token", "blank")).thenReturn(user(" ", "ann@corp.test"));
        when(api.getUser("token", "down")).thenThrow(new ZoomApiException(503, null, "down"));

        for (String unknown : List.of("gone", "blank")) {
            assertThatThrownBy(() -> company.resolveUsers(SOURCE, List.of(unknown)))
                    .isInstanceOfSatisfying(
                            ResponseStatusException.class,
                            e -> assertThat(e.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST));
        }
        assertThatThrownBy(() -> company.resolveUsers(SOURCE, List.of("down"))).isInstanceOf(ZoomApiException.class);
    }

    @Test
    void everyonesRecordingsAreWalkedOverEveryPageOfUsers() {
        when(api.listUsers("token", null)).thenReturn(new ZoomUserPage(List.of(user("u1", "ann@corp.test")), "p2"));
        when(api.listUsers("token", "p2")).thenReturn(new ZoomUserPage(List.of(user("u2", "bob@corp.test")), null));
        lists("u1", meeting("a", "ann@corp.test"));
        lists("u2", meeting("b", "bob@corp.test"));

        walk(rule(null, null));

        assertThat(walked).extracting(SourceRecording::userId).containsExactly("u1", "u2");
        assertThat(walked)
                .extracting(SourceRecording::parent)
                .containsExactly("ann@corp.test/2026/10/", "bob@corp.test/2026/10/");
    }

    @Test
    void aNamedUserIsWalkedByZoomsIdOrAsTypedWhenZoomGivesNone() {
        when(api.getUser("token", "ann@corp.test")).thenReturn(user("u1", "ann@corp.test"));
        when(api.getUser("token", "bob@corp.test")).thenReturn(user(" ", "bob@corp.test"));
        lists("u1", meeting("a", null));
        lists("bob@corp.test", meeting("b", null));

        walk(rule("ann@corp.test,bob@corp.test", null));

        assertThat(walked).extracting(SourceRecording::userId).containsExactly("u1", "bob@corp.test");
    }

    @Test
    void namedUsersZoomNoLongerHasAreReportedByEmailOnceTheOthersAreWalked() {
        when(api.getUser("token", "u-gone")).thenThrow(gone());
        when(api.getUser("token", "u-leaves")).thenReturn(user("u-leaves", "leaves@corp.test"));
        when(api.getUser("token", "u1")).thenReturn(user("u1", "ann@corp.test"));
        // The first window lists; the second answers that the user is gone.
        when(api.listRecordings(eq("token"), eq("u-leaves"), any(), any(), anyInt(), any()))
                .thenAnswer(call -> {
                    if (FROM.equals(call.getArgument(2))) {
                        return new ZoomRecordingPage(List.of(meeting("l", "leaves@corp.test")), null, 1);
                    }
                    throw gone();
                });
        lists("u1", meeting("a", "ann@corp.test"));

        assertThatThrownBy(() -> walk(rule("u-gone,u-leaves,u1", "gone@corp.test,leaves@corp.test,ann@corp.test")))
                .isInstanceOf(MissingSourceUsersException.class)
                .hasMessageContaining("gone@corp.test")
                .hasMessageContaining("leaves@corp.test");

        assertThat(walked).extracting(SourceRecording::id).containsExactly("l", "a");
    }

    @Test
    void aUserWhoLeavesDuringAnEveryoneRuleIsSkippedSilently() {
        when(api.listUsers("token", null))
                .thenReturn(
                        new ZoomUserPage(List.of(user("u-gone", "gone@corp.test"), user("u1", "ann@corp.test")), null));
        when(api.listRecordings(eq("token"), eq("u-gone"), any(), any(), anyInt(), any()))
                .thenThrow(gone());
        lists("u1", meeting("a", "ann@corp.test"));

        walk(rule(null, null));

        assertThat(walked).extracting(SourceRecording::id).containsExactly("a");
    }

    @Test
    void aZoomOutageStopsTheWalk() {
        when(api.getUser("token", "u1")).thenReturn(user("u1", "ann@corp.test"));
        when(api.listRecordings(eq("token"), eq("u1"), any(), any(), anyInt(), any()))
                .thenThrow(new ZoomApiException(503, null, "down"));

        assertThatThrownBy(() -> walk(rule("u1", "ann@corp.test"))).isInstanceOf(ZoomApiException.class);
    }

    @Test
    void theHostFolderFallsBackFromTheMeetingsEmailToTheUsersThenTheId() {
        ZoomArchiveUser named = new ZoomArchiveUser("u1", "ann@corp.test", ZoneOffset.UTC);
        ZoomArchiveUser idOnly = new ZoomArchiveUser("u1", null, ZoneOffset.UTC);

        assertThat(company.hostFolder(named, meeting("a", "host@corp.test"))).isEqualTo("host@corp.test/");
        assertThat(company.hostFolder(named, meeting("a", null))).isEqualTo("ann@corp.test/");
        assertThat(company.hostFolder(idOnly, meeting("a", null))).isEqualTo("u1/");
    }
}
