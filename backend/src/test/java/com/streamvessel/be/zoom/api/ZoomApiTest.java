package com.streamvessel.be.zoom.api;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.header;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.headerDoesNotExist;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.jsonPath;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.method;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withStatus;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.LocalDate;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

class ZoomApiTest {

    private MockRestServiceServer server;
    private ZoomApi api;

    @BeforeEach
    void setUp() {
        RestClient.Builder builder = RestClient.builder();
        server = MockRestServiceServer.bindTo(builder).build();
        api = new ZoomApi(builder.build(), builder.build(), builder.build());
    }

    @Test
    void aUuidIsEncodedOnceUnlessItStartsWithASlashOrHoldsADoubleSlash() {
        assertThat(ZoomApi.meetingPathSegment("4444AAAiAAAAAiAiAiiAii==")).isEqualTo("4444AAAiAAAAAiAiAiiAii%3D%3D");
        assertThat(ZoomApi.meetingPathSegment("ab/c+d")).isEqualTo("ab%2Fc%2Bd");
        assertThat(ZoomApi.meetingPathSegment("/ajXp112QmuoKj4854875=="))
                .isEqualTo("%252FajXp112QmuoKj4854875%253D%253D");
        assertThat(ZoomApi.meetingPathSegment("ab//cd")).isEqualTo("ab%252F%252Fcd");
    }

    @Test
    void aMeetingsRecordingsAreReadWithTheBearerToken() {
        server.expect(requestTo("https://api.zoom.us/v2/meetings/%252Fab%253D%253D/recordings"))
                .andExpect(method(HttpMethod.GET))
                .andExpect(header(HttpHeaders.AUTHORIZATION, "Bearer tok"))
                .andRespond(withSuccess("""
                        {"uuid":"/ab==","id":42,"topic":"Weekly sync","start_time":"2026-10-20T12:00:00Z",
                         "duration":30,"host_id":"h1","host_email":"ann@corp.test","total_size":15,
                         "recording_files":[{"id":"f1","file_type":"MP4","file_extension":"MP4",
                         "recording_type":"speaker_view","file_size":15,"status":"completed",
                         "recording_start":"2026-10-20T12:00:05Z",
                         "download_url":"https://us06web.zoom.us/rec/download/x"}]}""", MediaType.APPLICATION_JSON));

        ZoomMeeting meeting = api.getMeetingRecordings("tok", "/ab==");

        assertThat(meeting.uuid()).isEqualTo("/ab==");
        assertThat(meeting.startTime()).isEqualTo(Instant.parse("2026-10-20T12:00:00Z"));
        assertThat(meeting.hostEmail()).isEqualTo("ann@corp.test");
        assertThat(meeting.files()).singleElement().satisfies(f -> {
            assertThat(f.id()).isEqualTo("f1");
            assertThat(f.fileSize()).isEqualTo(15);
            assertThat(f.completed()).isTrue();
        });
        server.verify();
    }

    // Zoom's trash takes no date range: from and to must stay off a trash query.
    @Test
    void theTrashedMeetingsListingHasNoDatesAndCarriesThePageToken() {
        server.expect(requestTo("https://api.zoom.us/v2/users/u1/recordings"
                        + "?page_size=300&trash=true&trash_type=meeting_recordings&next_page_token=n%2Bt"))
                .andRespond(withSuccess(
                        "{\"total_records\":2,\"next_page_token\":\"\",\"meetings\":[]}", MediaType.APPLICATION_JSON));

        ZoomRecordingPage page = api.listTrashedMeetings("tok", "u1", 300, "n+t");

        assertThat(page.totalRecords()).isEqualTo(2);
        assertThat(page.nextPageToken()).isNull();
        server.verify();
    }

    @Test
    void theTrashedFilesListingHasNoDatesAndAsksForSingleFiles() {
        server.expect(
                        requestTo(
                                "https://api.zoom.us/v2/users/u1/recordings?page_size=300&trash=true&trash_type=recording_file"))
                .andRespond(withSuccess("{\"meetings\":[]}", MediaType.APPLICATION_JSON));

        api.listTrashedFiles("tok", "u1", 300, null);

        server.verify();
    }

    @Test
    void aUsersPlanTypeIsRead() {
        server.expect(requestTo("https://api.zoom.us/v2/users/me"))
                .andRespond(withSuccess("{\"id\":\"u1\",\"type\":2}", MediaType.APPLICATION_JSON));
        server.expect(requestTo("https://api.zoom.us/v2/users/me"))
                .andRespond(withSuccess("{\"id\":\"u1\",\"type\":1}", MediaType.APPLICATION_JSON));
        server.expect(requestTo("https://api.zoom.us/v2/users/me"))
                .andRespond(withSuccess("{\"id\":\"u1\"}", MediaType.APPLICATION_JSON));

        assertThat(api.getUser("tok", "me").licensed()).isTrue();
        assertThat(api.getUser("tok", "me").licensed()).isFalse();
        assertThat(api.getUser("tok", "me").licensed()).isFalse();
        server.verify();
    }

    // On a company connection the user may be named by email; Zoom takes one wherever it takes an id.
    @Test
    void aUserNamedByEmailIsPassedThroughEncoded() {
        server.expect(requestTo("https://api.zoom.us/v2/users/ann%40corp.test"))
                .andRespond(withSuccess(
                        "{\"id\":\"u1\",\"email\":\"ann@corp.test\",\"timezone\":\"UTC\"}",
                        MediaType.APPLICATION_JSON));
        server.expect(requestTo("https://api.zoom.us/v2/users/ann%2Bzoom%40corp.test/recordings?from=2026-10-01"
                        + "&to=2026-10-31&page_size=300"))
                .andRespond(withSuccess("{\"meetings\":[]}", MediaType.APPLICATION_JSON));

        assertThat(api.getUser("tok", "ann@corp.test").id()).isEqualTo("u1");
        api.listRecordings(
                "tok", "ann+zoom@corp.test", LocalDate.parse("2026-10-01"), LocalDate.parse("2026-10-31"), 300, null);
        server.verify();
    }

    @Test
    void zoomsRefusalKeepsItsStatusAndCode() {
        server.expect(requestTo("https://api.zoom.us/v2/users/nobody"))
                .andRespond(withStatus(HttpStatus.NOT_FOUND)
                        .contentType(MediaType.APPLICATION_JSON)
                        .body("{\"code\":1001,\"message\":\"User does not exist\"}"));

        assertThatThrownBy(() -> api.getUser("tok", "nobody"))
                .isInstanceOf(ZoomApiException.class)
                .satisfies(e -> {
                    assertThat(((ZoomApiException) e).getStatus()).isEqualTo(404);
                    assertThat(((ZoomApiException) e).getZoomCode()).isEqualTo("1001");
                });
    }

    @Test
    void trashAndRecoverUseZoomsVerbs() {
        server.expect(requestTo("https://api.zoom.us/v2/meetings/m1/recordings/f1?action=trash"))
                .andExpect(method(HttpMethod.DELETE))
                .andRespond(withStatus(HttpStatus.NO_CONTENT));
        server.expect(requestTo("https://api.zoom.us/v2/meetings/m1/recordings/status"))
                .andExpect(method(HttpMethod.PUT))
                .andExpect(jsonPath("$.action").value("recover"))
                .andRespond(withStatus(HttpStatus.NO_CONTENT));

        api.trashFile("tok", "m1", "f1");
        api.recoverMeeting("tok", "m1");
        server.verify();
    }

    @Test
    void aDownloadLinkResolvesToItsRedirectWithoutReadingTheBody() {
        server.expect(requestTo("https://us06web.zoom.us/rec/download/x"))
                .andExpect(header(HttpHeaders.AUTHORIZATION, "Bearer tok"))
                .andRespond(withStatus(HttpStatus.FOUND).location(URI.create("https://ssrweb.zoom.test/signed?sig=1")));

        assertThat(api.resolveDownload("tok", "https://us06web.zoom.us/rec/download/x"))
                .isEqualTo(URI.create("https://ssrweb.zoom.test/signed?sig=1"));
    }

    @Test
    void theRedirectedDownloadIsFetchedWithoutTheTokenAndWithTheRange() throws Exception {
        server.expect(requestTo("https://us06web.zoom.us/rec/download/x"))
                .andExpect(header(HttpHeaders.AUTHORIZATION, "Bearer tok"))
                .andRespond(withStatus(HttpStatus.FOUND).location(URI.create("https://cdn.zoom.test/file?sig=1")));
        server.expect(requestTo("https://cdn.zoom.test/file?sig=1"))
                .andExpect(headerDoesNotExist(HttpHeaders.AUTHORIZATION))
                .andExpect(header(HttpHeaders.RANGE, "bytes=0-3"))
                .andRespond(withStatus(HttpStatus.PARTIAL_CONTENT)
                        .contentType(MediaType.valueOf("video/mp4"))
                        .header(HttpHeaders.CONTENT_RANGE, "bytes 0-3/10")
                        .body("abcd".getBytes(StandardCharsets.UTF_8)));

        try (ZoomDownload download = api.openDownload("tok", "https://us06web.zoom.us/rec/download/x", "bytes=0-3")) {
            assertThat(download.status()).isEqualTo(206);
            assertThat(download.contentRange()).isEqualTo("bytes 0-3/10");
            assertThat(download.body().readAllBytes())
                    .asString(StandardCharsets.UTF_8)
                    .isEqualTo("abcd");
        }
        server.verify();
    }

    @Test
    void theTokenIsNeverSentOutsideZoom() {
        assertThatThrownBy(() -> api.openDownload("tok", "https://evil.test/rec/download/x", null))
                .isInstanceOf(ZoomApiException.class);
        assertThatThrownBy(() -> api.resolveDownload("tok", "http://us06web.zoom.us/rec/download/x"))
                .isInstanceOf(ZoomApiException.class);
        assertThatThrownBy(() -> api.resolveDownload("tok", "https://zoom.us.evil.test/x"))
                .isInstanceOf(ZoomApiException.class);
        server.verify();
    }

    @Test
    void aRedirectToPlainHttpIsRefused() {
        server.expect(requestTo("https://us06web.zoom.us/rec/download/x"))
                .andRespond(withStatus(HttpStatus.FOUND).location(URI.create("http://cdn.zoom.test/file")));

        assertThatThrownBy(() -> api.openDownload("tok", "https://us06web.zoom.us/rec/download/x", null))
                .isInstanceOf(ZoomApiException.class);
    }
}
