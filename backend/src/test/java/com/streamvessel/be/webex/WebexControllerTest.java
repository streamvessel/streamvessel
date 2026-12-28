package com.streamvessel.be.webex;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.feature.FeatureSwitches;
import com.streamvessel.be.recording.RecordingProviderExceptionHandler;
import com.streamvessel.be.recording.RecordingRouteExceptionHandler;
import com.streamvessel.be.recording.archive.ArchiveRuleDto;
import com.streamvessel.be.recording.archive.ArchiveService;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.AuthService;
import com.streamvessel.be.util.OptionalBean;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.server.ResponseStatusException;

class WebexControllerTest {

    /** What the archive dialog sends: the read-only fields, the counts among them, are absent. */
    private static final String DIALOG_BODY = "{\"destinationConnectionId\":\"483575eb-fa30-4154-b878-1c5115c4e2c9\","
            + "\"destinationBucket\":\"test\",\"destinationPrefix\":\"archive/\",\"kinds\":[\"VIDEO\"],"
            + "\"userIds\":null,\"afterCopy\":\"KEEP\",\"trashAfterDays\":7,\"intervalHours\":24,"
            + "\"archiveFrom\":\"2026-10-07\",\"enabled\":true}";

    private static final UUID CID = UUID.fromString("11111111-2222-3333-4444-555555555555");
    private static final String BASE = "/api/webex/" + CID;

    private final WebexConnectService connect = mock(WebexConnectService.class);
    private final WebexBrowseService browse = mock(WebexBrowseService.class);
    private final ArchiveService archive = mock(ArchiveService.class);

    private ObjectProvider<CompanyWebex> company = OptionalBean.of(CompanyWebex.class, mock(CompanyWebex.class));

    private MockMvc mvc(WebexProperties properties) {
        return mvc(properties, true);
    }

    private MockMvc mvc(WebexProperties properties, boolean switchedOn) {
        AuthService auth = mock(AuthService.class);
        User user = new User();
        user.setId(1L);
        when(auth.getUser()).thenReturn(user);
        return MockMvcBuilders.standaloneSetup(
                        new WebexController(auth, properties, company, switches(switchedOn), connect, browse, archive))
                .setControllerAdvice(new RecordingProviderExceptionHandler(), new RecordingRouteExceptionHandler())
                .build();
    }

    private static FeatureSwitches switches(boolean webex) {
        return new FeatureSwitches(true, true, true, false, false, true, webex, true);
    }

    @Test
    void availabilityNamesNoKindWhileSwitchedOff() throws Exception {
        mvc(properties("cid"), false)
                .perform(get("/api/webex/availability"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.personal").value(false))
                .andExpect(jsonPath("$.company").value(false));
    }

    private static WebexProperties properties(String clientId) {
        return new WebexProperties(clientId, clientId == null ? null : "secret", List.of(), null, null);
    }

    @Test
    void bothKindsAreAvailableWhenTheIntegrationIsSet() throws Exception {
        mvc(properties(null))
                .perform(get("/api/webex/availability"))
                .andExpect(jsonPath("$.personal").value(false))
                .andExpect(jsonPath("$.company").value(false));
        mvc(properties("cid"))
                .perform(get("/api/webex/availability"))
                .andExpect(jsonPath("$.personal").value(true))
                .andExpect(jsonPath("$.company").value(true));
    }

    @Test
    void onlyThePersonalKindIsAvailableWithoutTheCompanyCode() throws Exception {
        company = OptionalBean.none(CompanyWebex.class);
        mvc(properties("cid"))
                .perform(get("/api/webex/availability"))
                .andExpect(jsonPath("$.personal").value(true))
                .andExpect(jsonPath("$.company").value(false));
    }

    @Test
    void everyOtherRouteIsNotFoundWhenWebexIsNotConfigured() throws Exception {
        doThrow(new ResponseStatusException(HttpStatus.NOT_FOUND)).when(connect).requireConfigured();
        MockMvc mvc = mvc(properties(null));

        mvc.perform(get(BASE + "/years")).andExpect(status().isNotFound());
        mvc.perform(get(BASE + "/archive")).andExpect(status().isNotFound());
        verifyNoInteractions(browse, archive);
    }

    @Test
    void aFileIsNeverTrashedAloneButARecordingIs() throws Exception {
        MockMvc mvc = mvc(properties("cid"));

        mvc.perform(delete(BASE + "/file").param("meeting", "r1").param("file", "video"))
                .andExpect(status().isBadRequest());
        mvc.perform(delete(BASE + "/meeting").param("meeting", "r1")).andExpect(status().isNoContent());
        mvc.perform(post(BASE + "/restore").param("meeting", "r1")).andExpect(status().isNoContent());

        verify(browse).trashMeeting(1L, CID, null, "r1");
        verify(browse).restore(1L, CID, null, "r1");
    }

    @Test
    void theArchiveIsTheSharedOneForWebex() throws Exception {
        mvc(properties("cid")).perform(post(BASE + "/archive/run")).andExpect(status().isAccepted());

        verify(archive).runNow(1L, CID, Connector.WEBEX);
    }

    @Test
    void aLostGrantIsWebexReauthorize() throws Exception {
        when(browse.years(1L, CID, null)).thenThrow(new WebexReauthorizeException(CID));

        mvc(properties("cid"))
                .perform(get(BASE + "/years"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.errorCode").value("WebexReauthorize"));
    }

    @Test
    void theArchiveDialogsBodyIsSaved() throws Exception {
        mvc(properties("cid"))
                .perform(put(BASE + "/archive")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(DIALOG_BODY))
                .andExpect(status().isOk());
        verify(archive).save(eq(1L), eq(CID), eq(Connector.WEBEX), any(ArchiveRuleDto.class));
    }

    @Test
    void aRefusedSaveSaysWhy() throws Exception {
        when(archive.save(eq(1L), eq(CID), eq(Connector.WEBEX), any()))
                .thenThrow(new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose at least one kind"));

        mvc(properties("cid"))
                .perform(put(BASE + "/archive")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(DIALOG_BODY))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value("Choose at least one kind"));
    }
}
