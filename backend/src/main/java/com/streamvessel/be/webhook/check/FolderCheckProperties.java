package com.streamvessel.be.webhook.check;

import java.time.Duration;
import lombok.Data;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

/** {@code app.automations.check.*}; see the worker design for how each was sized. */
@Data
@Component
@FolderChecksEnabled
@ConfigurationProperties(prefix = "app.automations.check")
public class FolderCheckProperties {

    /** Checks running at once; raise with the worker's size. */
    private int maxConcurrent = 4;

    /**
     * The largest folder one check lists. A folder past it is set {@code too_large}, never
     * half-checked: a partial listing would read every file it never reached as unchanged.
     */
    private int maxObjects = 10_000;

    /**
     * How long other workers leave a taken automation alone: a worker that dies mid-check delays the
     * retry this long, and a check slower than this may be listed twice (only one result is saved).
     */
    private Duration takenFor = Duration.ofMinutes(15);

    /**
     * Pending deliveries one automation may have. Past it a new file only adds to the missed count,
     * so a huge burst of files, or a target down for days, cannot fill the database.
     */
    private long maxWaitingDeliveries = 10_000;

    /** Failed checks for this long turn the automation off. */
    private Duration giveUpAfter = Duration.ofDays(3);
}
