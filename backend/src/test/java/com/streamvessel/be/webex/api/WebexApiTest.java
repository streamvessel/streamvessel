package com.streamvessel.be.webex.api;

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
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;
import tools.jackson.databind.json.JsonMapper;

class WebexApiTest {

    private MockRestServiceServer server;
    private WebexApi api;

    @BeforeEach
    void setUp() {
        RestClient.Builder builder = RestClient.builder();
        server = MockRestServiceServer.bindTo(builder).build();
        api = new WebexApi(builder.build(), builder.build());
    }

    @Test
    void aListingNamesTheHostAndStatusAndFollowsTheNextLink() {
        server.expect(requestTo("https://webexapis.com/v1/recordings?from=2026-10-01T00:00:00Z"
                        + "&to=2026-10-17T00:00:00Z&max=100&status=deleted&hostEmail=ann%40corp.test"))
                .andExpect(method(HttpMethod.GET))
                .andExpect(header(HttpHeaders.AUTHORIZATION, "Bearer tok"))
                .andRespond(withSuccess("""
                        {"items":[{"id":"r1","topic":"Weekly sync","timeRecorded":"2026-10-02T09:00:00Z",
                         "createTime":"2026-10-02T10:00:00Z","hostEmail":"ann@corp.test","format":"MP4",
                         "durationSeconds":1800,"sizeBytes":42,"status":"deleted"}]}""", MediaType.APPLICATION_JSON)
                        .header(HttpHeaders.LINK, "<https://webexapis.com/v1/recordings?cursor=abc>; rel=\"next\""));

        WebexRecordingPage page = api.listRecordings(
                "tok",
                "ann@corp.test",
                Instant.parse("2026-10-01T00:00:00Z"),
                Instant.parse("2026-10-17T00:00:00Z"),
                100,
                true,
                null);

        assertThat(page.next()).isEqualTo("https://webexapis.com/v1/recordings?cursor=abc");
        assertThat(page.recordings()).singleElement().satisfies(r -> {
            assertThat(r.id()).isEqualTo("r1");
            assertThat(r.start()).isEqualTo(Instant.parse("2026-10-02T09:00:00Z"));
            assertThat(r.sizeBytes()).isEqualTo(42);
            assertThat(r.available()).isFalse();
            assertThat(r.videoLink()).isNull();
        });
        server.verify();
    }

    @Test
    void aNextLinkOffTheApiHostNeverGetsTheToken() {
        assertThatThrownBy(() -> api.listRecordings(
                        "tok", null, Instant.EPOCH, Instant.EPOCH, 100, false, "https://evil.test/v1/recordings"))
                .isInstanceOf(WebexApiException.class);
        assertThatThrownBy(() -> api.listPeople("tok", "http://webexapis.com/v1/people"))
                .isInstanceOf(WebexApiException.class);
        // On the API host, but another endpoint than the listing being continued.
        assertThatThrownBy(() -> api.listPeople("tok", "https://webexapis.com/v1/rooms?max=1"))
                .isInstanceOf(WebexApiException.class);
        assertThatThrownBy(() -> api.listRecordings(
                        "tok", null, Instant.EPOCH, Instant.EPOCH, 100, false, "https://webexapis.com/v1/people"))
                .isInstanceOf(WebexApiException.class);
    }

    @Test
    void theDetailsCarryTheTemporaryLinks() {
        server.expect(requestTo("https://webexapis.com/v1/recordings/r%2F1"))
                .andRespond(withSuccess("""
                        {"id":"r/1","status":"available","format":"MP4","sizeBytes":9,
                         "temporaryDirectDownloadLinks":{"recordingDownloadLink":"https://cdn.webex.test/v",
                          "audioDownloadLink":"https://cdn.webex.test/a",
                          "transcriptDownloadLink":"https://cdn.webex.test/t",
                          "expiration":"2026-10-02T13:00:00Z"}}""", MediaType.APPLICATION_JSON));

        WebexRecording recording = api.getRecording("tok", null, "r/1");

        assertThat(recording.videoLink()).isEqualTo("https://cdn.webex.test/v");
        assertThat(recording.audioLink()).isEqualTo("https://cdn.webex.test/a");
        assertThat(recording.transcriptLink()).isEqualTo("https://cdn.webex.test/t");
        assertThat(recording.linksExpire()).isEqualTo(Instant.parse("2026-10-02T13:00:00Z"));
    }

    @Test
    void theRecycleBinTakesTheRecordingInTheBodyAndRestoreNeverRestoresAll() {
        server.expect(requestTo("https://webexapis.com/v1/recordings/softDelete?hostEmail=ann%40corp.test"))
                .andExpect(method(HttpMethod.POST))
                .andExpect(jsonPath("$.recordingIds[0]").value("r1"))
                .andRespond(withStatus(HttpStatus.NO_CONTENT));
        server.expect(requestTo("https://webexapis.com/v1/recordings/restore"))
                .andExpect(method(HttpMethod.POST))
                .andExpect(jsonPath("$.restoreAll").value(false))
                .andExpect(jsonPath("$.recordingIds[0]").value("r1"))
                .andRespond(withStatus(HttpStatus.NO_CONTENT));

        api.moveToRecycleBin("tok", "ann@corp.test", "r1");
        api.restore("tok", null, "r1");

        server.verify();
    }

    @Test
    void aTemporaryLinkIsFetchedWithoutTheToken() {
        server.expect(requestTo("https://cdn.webex.test/v"))
                .andExpect(headerDoesNotExist(HttpHeaders.AUTHORIZATION))
                .andExpect(header(HttpHeaders.RANGE, "bytes=0-0"))
                .andRespond(withStatus(HttpStatus.PARTIAL_CONTENT)
                        .header(HttpHeaders.CONTENT_RANGE, "bytes 0-0/1234")
                        .body(new byte[] {1}));

        WebexDownload download = api.openDownload("https://cdn.webex.test/v", "bytes=0-0");

        assertThat(download.status()).isEqualTo(206);
        assertThat(download.totalSize()).isEqualTo(1234);
        assertThatThrownBy(() -> api.openDownload("http://cdn.webex.test/v", null))
                .isInstanceOf(WebexApiException.class);
    }

    @Test
    void aRefusalKeepsItsStatus() {
        server.expect(requestTo("https://webexapis.com/v1/people/me"))
                .andRespond(withStatus(HttpStatus.UNAUTHORIZED).header("trackingid", "ROUTER_1"));

        assertThatThrownBy(() -> api.me("tok")).isInstanceOfSatisfying(WebexApiException.class, e -> {
            assertThat(e.isUnauthorized()).isTrue();
            assertThat(e.getTrackingId()).isEqualTo("ROUTER_1");
        });
    }

    @Test
    void theNextLinkIsReadFromAnyLinkHeader() {
        assertThat(WebexApi.next(List.of(
                        "<https://webexapis.com/v1/people?c=1>; rel=\"prev\"",
                        "<https://webexapis.com/v1/people?c=2>; rel=\"next\"")))
                .isEqualTo("https://webexapis.com/v1/people?c=2");
        assertThat(WebexApi.next(null)).isNull();
        assertThat(WebexHosts.mayCarryToken(URI.create("https://webexapis.com.evil.test/v1")))
                .isFalse();
    }

    @Test
    void aRecordingWithNoStatusIsAvailable() {
        JsonMapper json = JsonMapper.builder().build();

        assertThat(WebexApi.recording(json.readTree("{\"id\":\"r1\"}")).available())
                .isTrue();
        assertThat(WebexApi.recording(json.readTree("{\"id\":\"r2\",\"status\":\"deleted\"}"))
                        .available())
                .isFalse();
    }
}
