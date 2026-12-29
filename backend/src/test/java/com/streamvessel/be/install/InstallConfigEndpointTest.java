package com.streamvessel.be.install;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.streamvessel.be.StreamVesselApplication;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

/** The shared install answers the same endpoint as a dedicated one, so every app has one way to ask. */
@SpringBootTest(classes = StreamVesselApplication.class)
class InstallConfigEndpointTest {

    @Autowired
    private WebApplicationContext context;

    @Test
    void theSharedInstallReportsItsOwnSignInAndNoBranding() throws Exception {
        MockMvcBuilders.webAppContextSetup(context)
                .apply(SecurityMockMvcConfigurers.springSecurity())
                .build()
                .perform(get(InstallConfigController.PATH))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "no-cache"))
                .andExpect(jsonPath("$.dedicated").value(false))
                .andExpect(jsonPath("$.branding").doesNotExist())
                .andExpect(jsonPath("$.signIn.mode").value("stream-vessel-login"))
                .andExpect(jsonPath("$.signIn.google").isBoolean())
                .andExpect(jsonPath("$.signIn.github").isBoolean())
                .andExpect(jsonPath("$.signIn.email").value(true))
                // The test tier's settings: every switch on, no Zoom or Webex app configured.
                .andExpect(jsonPath("$.features.sharing").value(true))
                .andExpect(jsonPath("$.features.publicLinks").value(true))
                .andExpect(jsonPath("$.features.mcp").value(true))
                .andExpect(jsonPath("$.features.logIngest").value(true))
                .andExpect(jsonPath("$.features.automations").value(true))
                .andExpect(jsonPath("$.features.zoom.personal").value(false))
                .andExpect(jsonPath("$.features.zoom.company").value(false))
                .andExpect(jsonPath("$.features.webex.personal").value(false))
                .andExpect(jsonPath("$.features.webex.company").value(false))
                .andExpect(jsonPath("$.features.connectionReports").value(true))
                .andExpect(jsonPath("$.features.maintenance").value(true))
                .andExpect(jsonPath("$.features.shareHistory").value(true))
                .andExpect(jsonPath("$.features.keyHistory").value(true))
                .andExpect(jsonPath("$.features.versioning").doesNotExist())
                .andExpect(jsonPath("$.features.scopedConnections").doesNotExist());
    }
}
