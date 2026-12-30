package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * Keep these cases identical to the frontend's (packages/s3-endpoint-kit/src/regions.spec.ts,
 * {@code endpointRegion}): a provider added on one side only is a case the other fails.
 */
class EndpointRegionsTest {

    @ParameterizedTest
    @CsvSource({
        // RunPod network volumes
        "s3api-eu-cz-1.runpod.io, eu-cz-1",
        "s3api-us-ks-2.runpod.io, us-ks-2",
        "my-volume.s3api-eu-cz-1.runpod.io, eu-cz-1",
        // Oracle OCI S3 compatibility API
        "axaxnpcrorw5.compat.objectstorage.eu-frankfurt-1.oraclecloud.com, eu-frankfurt-1",
        "bucket.axaxnpcrorw5.compat.objectstorage.us-ashburn-1.oraclecloud.com, us-ashburn-1",
        // Synology C2
        "eu-002.s3.synologyc2.net, eu-002",
        "us-001.s3.synologyc2.net, us-001",
        "photos.eu-002.s3.synologyc2.net, eu-002",
        // OVHcloud
        "s3.gra.io.cloud.ovh.net, gra",
        "s3.sbg.perf.cloud.ovh.net, sbg",
        "s3.de.cloud.ovh.net, de",
        "s3.us-east-va.io.cloud.ovh.us, us-east-va",
        // Wasabi
        "s3.eu-central-1.wasabisys.com, eu-central-1",
        "bucket.s3.ap-northeast-1.wasabisys.com, ap-northeast-1",
        // Backblaze B2
        "s3.us-west-004.backblazeb2.com, us-west-004",
        "my.bucket.s3.eu-central-003.backblazeb2.com, eu-central-003",
        // DigitalOcean Spaces
        "fra1.digitaloceanspaces.com, fra1",
        "atl1.digitaloceanspaces.com, atl1",
        "photos.nyc3.digitaloceanspaces.com, nyc3",
        // Hosts are case-insensitive
        "S3.EU-CENTRAL-1.WASABISYS.COM, eu-central-1",
    })
    void readsTheRegionAProvidersHostNames(String host, String region) {
        assertThat(EndpointRegions.of(host)).contains(region);
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                // A host that names no region: the default stays
                "s3.wasabisys.com",
                "photos.s3.wasabisys.com",
                "s3.s3.wasabisys.com",
                "0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com",
                "minio.example.com",
                "s3.example.com",
                "cdn.digitaloceanspaces.com",
                "nyc3.cdn.digitaloceanspaces.com",
                // Look-alikes that are not the provider's domain
                "s3api-eu-cz-1.runpod.io.evil.example",
                "s3.eu-central-1.wasabisys.com.evil.example",
                "s3api-eu-cz-1.notrunpod.io",
                "",
            })
    void namesNoRegionForAnyOtherHost(String host) {
        assertThat(EndpointRegions.of(host)).isEmpty();
    }
}
