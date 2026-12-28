package com.streamvessel.be.ingest;

/**
 * One agent's own limits, each null where the deployment default applies. They can only lower a
 * limit: {@link IngestProperties} holds the ceilings, and {@link #effective} takes the smaller.
 */
public record IngestLimits(Integer uploadsPerMinute, Integer maxSlots) {

    public static IngestLimits effective(IngestLimits own, IngestProperties defaults) {
        IngestLimits lowering = own == null ? new IngestLimits(null, null) : own;
        return new IngestLimits(
                min(lowering.uploadsPerMinute, defaults.uploadsPerMinute()),
                min(lowering.maxSlots, defaults.maxSlots()));
    }

    private static int min(Integer own, int ceiling) {
        return own == null ? ceiling : Math.max(0, Math.min(own, ceiling));
    }
}
