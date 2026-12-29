package com.streamvessel.be.install;

import com.streamvessel.be.feature.FeatureSwitches;
import com.streamvessel.be.provider.ProviderProperties;
import com.streamvessel.be.security.SignInMethods;
import com.streamvessel.be.service.ConnectionReportProperties;
import com.streamvessel.be.webex.CompanyWebex;
import com.streamvessel.be.webex.WebexProperties;
import com.streamvessel.be.webex.dto.WebexAvailability;
import com.streamvessel.be.zoom.CompanyZoom;
import com.streamvessel.be.zoom.ZoomProperties;
import com.streamvessel.be.zoom.dto.ZoomAvailability;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/** Anonymous: an app reads it before sign-in, for its sign-in page, branding and features. */
@RestController
@RequiredArgsConstructor
public class InstallConfigController {

    public static final String PATH = "/api/install/config";

    private final ProviderProperties provider;
    /** Asked only in a dedicated install, which does not start without one. */
    private final ObjectProvider<ProviderFront> providerFront;

    private final SignInMethods signInMethods;
    private final FeatureSwitches switches;
    private final ZoomProperties zoom;
    private final WebexProperties webex;
    private final ObjectProvider<CompanyZoom> companyZoom;
    private final ObjectProvider<CompanyWebex> companyWebex;
    private final ConnectionReportProperties connectionReports;

    @GetMapping(PATH)
    public ResponseEntity<InstallConfig> config() {
        var features = new InstallFeatures(
                switches.sharing(),
                switches.publicLinks(),
                switches.mcp(),
                switches.logIngest(),
                switches.automations(),
                ZoomAvailability.of(switches.zoom(), zoom, companyZoom.getIfAvailable() != null),
                WebexAvailability.of(switches.webex(), webex, companyWebex.getIfAvailable() != null),
                connectionReports.report().enabled(),
                switches.maintenance(),
                switches.assistant(),
                switches.sharing(),
                switches.mcp());
        var front = provider.dedicated() ? providerFront.getObject() : null;
        // Asked again on every read: a switch changed at the next deploy must not be served stale.
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noCache())
                .body(new InstallConfig(
                        provider.dedicated(),
                        front == null ? null : front.branding(),
                        front == null ? SignIn.streamVessel(signInMethods) : front.signIn(),
                        features));
    }
}
