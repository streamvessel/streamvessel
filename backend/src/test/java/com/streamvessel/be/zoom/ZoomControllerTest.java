package com.streamvessel.be.zoom;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.controller.dto.settings.S3ConnectionDto;
import com.streamvessel.be.feature.FeatureSwitches;
import com.streamvessel.be.recording.CompanyConnectionsOffException;
import com.streamvessel.be.recording.NamedRecordingDownload;
import com.streamvessel.be.recording.RecordingDownload;
import com.streamvessel.be.recording.RecordingProviderExceptionHandler;
import com.streamvessel.be.recording.RecordingRouteExceptionHandler;
import com.streamvessel.be.recording.archive.ArchiveRuleDto;
import com.streamvessel.be.recording.archive.ArchiveService;
import com.streamvessel.be.recording.dto.AuthorizeResponse;
import com.streamvessel.be.recording.dto.MeetingDto;
import com.streamvessel.be.recording.dto.MonthsResponse;
import com.streamvessel.be.recording.dto.RecordingFileDto;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.util.OptionalBean;
import com.streamvessel.be.zoom.api.ZoomApiException;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.server.ResponseStatusException;

class ZoomControllerTest {

    /** What the archive dialog sends: the read-only fields, the counts among them, are absent. */
    private static final String DIALOG_BODY = "{\"destinationConnectionId\":\"483575eb-fa30-4154-b878-1c5115c4e2c9\","
            + "\"destinationBucket\":\"test\",\"destinationPrefix\":\"archive/\",\"kinds\":[\"VIDEO\"],"
            + "\"userIds\":null,\"afterCopy\":\"KEEP\",\"trashAfterDays\":7,\"intervalHours\":24,"
            + "\"archiveFrom\":\"2026-10-07\",\"enabled\":true}";

    private static final UUID CID = UUID.fromString("11111111-2222-3333-4444-555555555555");
    private static final String BASE = "/api/zoom/" + CID;

    private final ZoomConnectService connect = mock(ZoomConnectService.class);
    private final ZoomBrowseService browse = mock(ZoomBrowseService.class);
    private final ArchiveService archive = mock(ArchiveService.class);

    private ObjectProvider<CompanyZoom> company = OptionalBean.none(CompanyZoom.class);

    private MockMvc mvc(ZoomProperties properties) {
        return mvc(properties, true);
    }

    private MockMvc mvc(ZoomProperties properties, boolean switchedOn) {
        AuthService auth = mock(AuthService.class);
        User user = new User();
        user.setId(1L);
        when(auth.getUser()).thenReturn(user);
        return MockMvcBuilders.standaloneSetup(
                        new ZoomController(auth, properties, company, switches(switchedOn), connect, browse, archive))
                .setControllerAdvice(new RecordingProviderExceptionHandler(), new RecordingRouteExceptionHandler())
                .build();
    }

    private static FeatureSwitches switches(boolean zoom) {
        return new FeatureSwitches(true, true, true, false, false, zoom, true, true);
    }

    @Test
    void availabilityNamesNoKindWhileSwitchedOff() throws Exception {
        mvc(configured(), false)
                .perform(get("/api/zoom/availability"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.personal").value(false))
                .andExpect(jsonPath("$.company").value(false));
    }

    private static ZoomProperties configured() {
        return new ZoomProperties(
                new ZoomProperties.App("pid", "psecret", null),
                new ZoomProperties.App(null, null, null),
                List.of("https://app.streamvessel.test/assets/oauth2-callback.html"));
    }

    private static ZoomProperties unconfigured() {
        return new ZoomProperties(
                new ZoomProperties.App(null, null, null), new ZoomProperties.App(null, null, null), List.of());
    }

    @Test
    void availabilityAnswersEvenWhenNothingIsConfigured() throws Exception {
        mvc(unconfigured())
                .perform(get("/api/zoom/availability"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.personal").value(false))
                .andExpect(jsonPath("$.company").value(false));
        mvc(configured())
                .perform(get("/api/zoom/availability"))
                .andExpect(jsonPath("$.personal").value(true))
                .andExpect(jsonPath("$.company").value(false));
        verify(connect, never()).requireConfigured();
    }

    @Test
    void theCompanyKindIsOfferedOnlyWithItsAppAndTheCompanyCode() throws Exception {
        ZoomProperties both = new ZoomProperties(
                new ZoomProperties.App("pid", "psecret", null),
                new ZoomProperties.App("cid", "csecret", null),
                List.of());
        mvc(both)
                .perform(get("/api/zoom/availability"))
                .andExpect(jsonPath("$.company").value(false));

        company = OptionalBean.of(CompanyZoom.class, mock(CompanyZoom.class));
        mvc(both)
                .perform(get("/api/zoom/availability"))
                .andExpect(jsonPath("$.company").value(true));
        mvc(configured())
                .perform(get("/api/zoom/availability"))
                .andExpect(jsonPath("$.company").value(false));
    }

    @Test
    void aCompanyConnectionSaysTheFeatureIsOffAndNotToSignInAgain() throws Exception {
        when(browse.years(any(), any(), any())).thenThrow(new CompanyConnectionsOffException("Zoom"));

        mvc(configured())
                .perform(get(BASE + "/years"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.errorCode").value("ZoomCompanyOff"))
                .andExpect(jsonPath("$.message").value(CompanyConnectionsOffException.message("Zoom")));
    }

    @Test
    void everyOtherRouteIsNotFoundWhenZoomIsNotConfigured() throws Exception {
        org.mockito.Mockito.doThrow(new ResponseStatusException(HttpStatus.NOT_FOUND))
                .when(connect)
                .requireConfigured();
        MockMvc mvc = mvc(unconfigured());

        mvc.perform(get(BASE + "/years")).andExpect(status().isNotFound());
        mvc.perform(get(BASE + "/archive")).andExpect(status().isNotFound());
        mvc.perform(delete(BASE + "/file").param("meeting", "m").param("file", "f"))
                .andExpect(status().isNotFound());
        mvc.perform(post("/api/zoom/authorize")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"kind\":\"personal\",\"redirectUri\":\"https://x.test/\"}"))
                .andExpect(status().isNotFound());
        verifyNoInteractions(browse, archive);
    }

    @Test
    void authorizeAnswersTheUrlAndState() throws Exception {
        when(connect.authorize(1L, "personal", "https://app.streamvessel.test/assets/oauth2-callback.html", null))
                .thenReturn(new AuthorizeResponse("https://zoom.us/oauth/authorize?x", "sealed"));

        mvc(configured())
                .perform(post("/api/zoom/authorize")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"kind\":\"personal\","
                                + "\"redirectUri\":\"https://app.streamvessel.test/assets/oauth2-callback.html\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.authorizeUrl").value("https://zoom.us/oauth/authorize?x"))
                .andExpect(jsonPath("$.state").value("sealed"));
    }

    @Test
    void completingTheSignInCreatesTheConnection() throws Exception {
        S3ConnectionDto dto = new S3ConnectionDto();
        dto.setConnectionId(CID);
        dto.setConnector(Connector.ZOOM);
        dto.setConnectionName("Zoom");
        dto.setAccount("me@zoom.test");
        dto.setGrantKind("personal");
        dto.setGrantStatus("active");
        when(connect.complete(1L, "code", "state", "My Zoom")).thenReturn(dto);

        mvc(configured())
                .perform(post("/api/zoom/connections")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"code\":\"code\",\"state\":\"state\",\"connectionName\":\"My Zoom\"}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.connector").value("zoom"))
                .andExpect(jsonPath("$.account").value("me@zoom.test"))
                .andExpect(jsonPath("$.grantKind").value("personal"))
                .andExpect(jsonPath("$.grantStatus").value("active"));
    }

    @Test
    void theMeetingIsAQueryParameterSoItsSlashesSurvive() throws Exception {
        MeetingDto meeting = new MeetingDto(
                "ab/c//d==",
                42,
                "Weekly sync",
                "2026-10-20T12:00:00Z",
                30,
                null,
                "2026-10-20 14.00 Weekly sync",
                10,
                List.of(new RecordingFileDto(
                        "f1", "Speaker view.mp4", "MP4", "VIDEO", "speaker_view", 10, null, null, "completed")));
        when(browse.meeting(1L, CID, null, "ab/c//d==")).thenReturn(meeting);

        mvc(configured())
                .perform(get(BASE + "/meeting").param("meeting", "ab/c//d=="))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.uuid").value("ab/c//d=="))
                .andExpect(jsonPath("$.folderName").value("2026-10-20 14.00 Weekly sync"))
                .andExpect(jsonPath("$.files[0].name").value("Speaker view.mp4"))
                .andExpect(jsonPath("$.files[0].kind").value("VIDEO"))
                .andExpect(jsonPath("$.hostEmail").doesNotExist());
    }

    @Test
    void monthsPassTheTrashFlag() throws Exception {
        when(browse.months(1L, CID, "u1", 2026, true))
                .thenReturn(new MonthsResponse(List.of(new MonthsResponse.Month(10, 3))));

        mvc(configured())
                .perform(get(BASE + "/months")
                        .param("user", "u1")
                        .param("year", "2026")
                        .param("trash", "true"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.months[0].month").value(10))
                .andExpect(jsonPath("$.months[0].count").value(3));
    }

    @Test
    void theFileLinkIsTheResolvedCdnUrl() throws Exception {
        when(browse.fileLink(1L, CID, null, "m", "f")).thenReturn("https://cdn.zoom.test/signed?x=1");

        mvc(configured())
                .perform(get(BASE + "/file/link").param("meeting", "m").param("file", "f"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.url").value("https://cdn.zoom.test/signed?x=1"));
    }

    @Test
    void contentStreamsWithItsTypeLengthRangeAndName() throws Exception {
        byte[] bytes = "WEBVTT\n".getBytes(StandardCharsets.UTF_8);
        RecordingDownload download = new RecordingDownload(
                206,
                new ByteArrayInputStream(bytes),
                "application/octet-stream",
                bytes.length,
                "bytes 0-6/100",
                () -> {});
        when(browse.fileContent(1L, CID, null, "m", "f", "bytes=0-6"))
                .thenReturn(new NamedRecordingDownload("Transcript.vtt", "vtt", download));

        mvc(configured())
                .perform(get(BASE + "/file/content")
                        .param("meeting", "m")
                        .param("file", "f")
                        .header("Range", "bytes=0-6"))
                .andExpect(status().isPartialContent())
                .andExpect(header().string("Content-Type", "text/vtt; charset=utf-8"))
                .andExpect(header().string("Content-Length", String.valueOf(bytes.length)))
                .andExpect(header().string("Content-Range", "bytes 0-6/100"))
                .andExpect(
                        header().string("Content-Disposition", org.hamcrest.Matchers.containsString("Transcript.vtt")))
                .andExpect(content().bytes(bytes));
    }

    @Test
    void trashAndRestoreAnswerNoContent() throws Exception {
        MockMvc mvc = mvc(configured());

        mvc.perform(delete(BASE + "/file").param("meeting", "m").param("file", "f"))
                .andExpect(status().isNoContent());
        mvc.perform(delete(BASE + "/meeting").param("meeting", "m")).andExpect(status().isNoContent());
        mvc.perform(post(BASE + "/restore").param("meeting", "m")).andExpect(status().isNoContent());

        verify(browse).trashFile(1L, CID, null, "m", "f");
        verify(browse).trashMeeting(1L, CID, null, "m");
        verify(browse).restore(eq(1L), eq(CID), isNull(), eq("m"), isNull());
    }

    @Test
    void runNowIsAccepted() throws Exception {
        mvc(configured()).perform(post(BASE + "/archive/run")).andExpect(status().isAccepted());
        verify(archive).runNow(1L, CID, Connector.ZOOM);
    }

    @Test
    void aLostGrantIsAConflictCarryingZoomReauthorize() throws Exception {
        when(browse.years(1L, CID, null)).thenThrow(new ZoomReauthorizeException(CID));

        mvc(configured())
                .perform(get(BASE + "/years"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.errorCode").value("ZoomReauthorize"))
                .andExpect(jsonPath("$.httpStatus").value(409))
                .andExpect(jsonPath("$.connectionId").value(CID.toString()))
                .andExpect(jsonPath("$.fieldErrors[0].errorCode").value("ZoomReauthorize"));
    }

    @Test
    void zoomsNotFoundIsOursAndItsOutageIsABadGateway() throws Exception {
        when(browse.meetings(anyLong(), any(), any(), anyInt(), anyInt(), anyBoolean(), any()))
                .thenThrow(new ZoomApiException(404, "1001", "no such user"));
        when(browse.users(anyLong(), any(), any())).thenThrow(new ZoomApiException(500, null, "down"));
        MockMvc mvc = mvc(configured());

        mvc.perform(get(BASE + "/meetings")
                        .param("user", "x")
                        .param("year", "2026")
                        .param("month", "10"))
                .andExpect(status().isNotFound());
        mvc.perform(get(BASE + "/users")).andExpect(status().isBadGateway());
    }

    @Test
    void theArchiveDialogsBodyIsSaved() throws Exception {
        mvc(configured())
                .perform(put(BASE + "/archive")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(DIALOG_BODY))
                .andExpect(status().isOk());
        verify(archive).save(eq(1L), eq(CID), eq(Connector.ZOOM), any(ArchiveRuleDto.class));
    }

    @Test
    void aSaveNeedingSignInAsksForItAndOneDuringAZoomOutageIsABadGateway() throws Exception {
        when(archive.save(eq(1L), eq(CID), eq(Connector.ZOOM), any()))
                .thenThrow(new ZoomReauthorizeException(CID))
                .thenThrow(new ZoomApiException(503, null, "down"));
        MockMvc mvc = mvc(configured());

        mvc.perform(put(BASE + "/archive")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(DIALOG_BODY))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.errorCode").value("ZoomReauthorize"));
        mvc.perform(put(BASE + "/archive")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(DIALOG_BODY))
                .andExpect(status().isBadGateway());
    }

    @Test
    void aRefusedSaveSaysWhy() throws Exception {
        when(archive.save(eq(1L), eq(CID), eq(Connector.ZOOM), any()))
                .thenThrow(new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose at least one kind"));

        mvc(configured())
                .perform(put(BASE + "/archive")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(DIALOG_BODY))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value("Choose at least one kind"));
    }
}
