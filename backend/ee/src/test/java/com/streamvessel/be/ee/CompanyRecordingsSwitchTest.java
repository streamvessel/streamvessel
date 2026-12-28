package com.streamvessel.be.ee;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

import com.streamvessel.be.ee.webex.EnterpriseCompanyWebex;
import com.streamvessel.be.ee.zoom.EnterpriseCompanyZoom;
import com.streamvessel.be.webex.CompanyWebex;
import com.streamvessel.be.webex.WebexClient;
import com.streamvessel.be.webex.WebexPageTokens;
import com.streamvessel.be.zoom.CompanyZoom;
import com.streamvessel.be.zoom.ZoomClient;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;

/** Company-wide Zoom and Webex exist only while the Enterprise features are on. */
class CompanyRecordingsSwitchTest {

    private final ApplicationContextRunner context = new ApplicationContextRunner()
            .withBean(ZoomClient.class, () -> mock(ZoomClient.class))
            .withBean(WebexClient.class, () -> mock(WebexClient.class))
            .withBean(WebexPageTokens.class, () -> mock(WebexPageTokens.class))
            .withUserConfiguration(EnterpriseCompanyZoom.class, EnterpriseCompanyWebex.class);

    @Test
    void theyAreOffByDefault() {
        context.run(c -> assertThat(c).doesNotHaveBean(CompanyZoom.class).doesNotHaveBean(CompanyWebex.class));
    }

    @Test
    void theSwitchTurnsThemOn() {
        context.withPropertyValues("app.enterprise.enabled=true")
                .run(c -> assertThat(c).hasSingleBean(CompanyZoom.class).hasSingleBean(CompanyWebex.class));
    }
}
