package com.streamvessel.be.recording;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * {@code app.recordings.month-probe.*}: how far apart a year's month probes start; zero starts all at
 * once. Zoom's listing allows 2 requests a second on a Basic plan, 20 on Pro.
 *
 * @param zoomBasicInterval for a Zoom user who is not licensed, or whose type Zoom does not give
 * @param zoomLicensedInterval for a licensed (Pro or higher) Zoom user
 */
@ConfigurationProperties(prefix = "app.recordings.month-probe")
public record MonthProbeProperties(
        @DefaultValue("2s") Duration zoomBasicInterval,
        @DefaultValue("150ms") Duration zoomLicensedInterval,
        @DefaultValue("0s") Duration webexInterval) {}
