package com.streamvessel.be.webhook.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import java.time.Duration;
import java.util.Arrays;

/** How often the watched folder is listed. Any other value is a 400. */
public enum CheckInterval {
    @JsonProperty("1m")
    ONE_MINUTE(Duration.ofMinutes(1)),
    @JsonProperty("5m")
    FIVE_MINUTES(Duration.ofMinutes(5)),
    @JsonProperty("15m")
    FIFTEEN_MINUTES(Duration.ofMinutes(15)),
    @JsonProperty("1h")
    ONE_HOUR(Duration.ofHours(1)),
    @JsonProperty("1d")
    ONE_DAY(Duration.ofDays(1));

    public static final CheckInterval DEFAULT = FIVE_MINUTES;

    private final Duration period;

    CheckInterval(Duration period) {
        this.period = period;
    }

    /** Stored as {@code webhook_subscription.interval_seconds}. */
    public int seconds() {
        return (int) period.toSeconds();
    }

    public static CheckInterval ofSeconds(int seconds) {
        return Arrays.stream(values())
                .filter(interval -> interval.seconds() == seconds)
                .findFirst()
                .orElseThrow(() -> new IllegalStateException("No interval of " + seconds + " seconds"));
    }
}
