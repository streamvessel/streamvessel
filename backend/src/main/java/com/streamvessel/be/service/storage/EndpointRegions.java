package com.streamvessel.be.service.storage;

import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The region an S3-compatible endpoint's host names, for the providers whose host names one: the
 * region a custom endpoint is first signed for. See "Signing regions on a custom endpoint" in
 * docs/design-notes/secrets-and-storage.md. Mirrors the frontend's {@code endpointRegion}
 * (packages/s3-endpoint-kit/src/regions.ts), with the same host cases in {@code EndpointRegionsTest}.
 */
public final class EndpointRegions {

    /** Any labels in front, where a bucket in the host (virtual-hosted style) would be. */
    private static final String BUCKET = "^(?:.+\\.)?";

    private static final String LABEL = "([a-z0-9-]+)";

    // Source: https://docs.digitalocean.com/products/spaces/details/availability/
    private static final String DO_REGIONS = "(nyc3|sfo2|sfo3|sgp1|fra1|ams3|lon1|syd1|tor1|blr1|atl1|ric1|mkc1)";

    private static final List<Pattern> PROVIDERS = List.of(
            // RunPod: s3api-eu-cz-1.runpod.io
            Pattern.compile(BUCKET + "s3api-" + LABEL + "\\.runpod\\.io$"),
            // Oracle OCI: <namespace>.compat.objectstorage.eu-frankfurt-1.oraclecloud.com
            Pattern.compile(BUCKET + "compat\\.objectstorage\\." + LABEL + "\\.oraclecloud\\.com$"),
            // Synology C2: eu-002.s3.synologyc2.net
            Pattern.compile(BUCKET + LABEL + "\\.s3\\.synologyc2\\.net$"),
            // OVHcloud: s3.gra.io.cloud.ovh.net, s3.gra.perf.cloud.ovh.net, s3.gra.cloud.ovh.net, ...ovh.us
            Pattern.compile(BUCKET + "s3\\." + LABEL + "\\.(?:io\\.|perf\\.)?cloud\\.ovh\\.(?:net|us)$"),
            // Wasabi: s3.eu-central-1.wasabisys.com; the bare s3.wasabisys.com is us-east-1, the default anyway
            Pattern.compile(BUCKET + "s3\\." + LABEL + "\\.wasabisys\\.com$"),
            // Backblaze B2: s3.us-west-004.backblazeb2.com
            Pattern.compile(BUCKET + "s3\\." + LABEL + "\\.backblazeb2\\.com$"),
            // DigitalOcean Spaces: fra1.digitaloceanspaces.com; a set, because cdn.digitaloceanspaces.com is no region
            Pattern.compile(BUCKET + DO_REGIONS + "\\.digitaloceanspaces\\.com$"));

    private EndpointRegions() {}

    /** The region {@code host} names, or empty for a host of no provider listed here. */
    public static Optional<String> of(String host) {
        if (host == null || host.isBlank()) {
            return Optional.empty();
        }
        String lower = host.toLowerCase(Locale.ROOT);
        for (Pattern provider : PROVIDERS) {
            Matcher m = provider.matcher(lower);
            if (m.matches()) {
                String region = m.group(1);
                // "s3" is a bucket called s3 in front of a host that names no region, not a region.
                return region.equals("s3") ? Optional.empty() : PlainRegion.of(region);
            }
        }
        return Optional.empty();
    }
}
