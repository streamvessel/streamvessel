package com.streamvessel.be.recording;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.feature.FeatureSwitches;
import com.streamvessel.be.repository.entity.Connector;
import java.util.List;
import org.junit.jupiter.api.Test;

/** A connector switched off on this server leaves its archive rules inert. */
class RecordingSourcesTest {

    private static RecordingSource configured(Connector connector) {
        RecordingSource source = mock(RecordingSource.class);
        when(source.connector()).thenReturn(connector);
        when(source.configured()).thenReturn(true);
        return source;
    }

    private final RecordingSources sources =
            new RecordingSources(List.of(configured(Connector.ZOOM), configured(Connector.WEBEX)));

    @Test
    void onlySwitchedOnProvidersRun() {
        var zoomOff = new FeatureSwitches(true, true, true, false, false, false, true, true);

        assertThat(sources.configuredProviders(zoomOff::connectorOn)).containsExactly("webex");
    }

    @Test
    void everyConfiguredProviderRunsWhileSwitchedOn() {
        var allOn = new FeatureSwitches(true, true, true, false, false, true, true, true);

        assertThat(sources.configuredProviders(allOn::connectorOn)).containsExactlyInAnyOrder("zoom", "webex");
    }

    @Test
    void companyConnectionsRunOnlyForConfiguredProvidersThatOfferThem() {
        assertThat(sources.companyProviders(List.of("zoom", "webex"))).isEmpty();

        when(sources.require(Connector.ZOOM).offersCompanies()).thenReturn(true);
        when(sources.require(Connector.WEBEX).offersCompanies()).thenReturn(true);

        assertThat(sources.companyProviders(List.of("webex"))).containsExactly("webex");
    }
}
