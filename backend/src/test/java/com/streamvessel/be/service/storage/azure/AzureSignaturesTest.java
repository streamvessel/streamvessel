package com.streamvessel.be.service.storage.azure;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Base64;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.utils.http.SdkHttpUtils;

class AzureSignaturesTest {

    private static final String VERSION_ID = "2026-01-01T00:00:00.1234567Z";
    private static final String KEY = Base64.getEncoder().encodeToString("test key".getBytes());
    private static final AzureAccount ACCOUNT = AzureAccount.of("acc", "https://acc.blob.example.test", KEY);

    private final AzureStorageGateway gateway = new AzureStorageGateway(
            new AzureBlobClient(
                    ACCOUNT,
                    null,
                    Duration.ofSeconds(5),
                    Duration.ofSeconds(5),
                    Clock.fixed(Instant.parse("2026-01-01T00:55:00Z"), ZoneOffset.UTC)),
            ticket -> "unused");

    /** The signature is the one Microsoft's own library made for the same values. */
    @Test
    void aLinkToAVersionIsSignedForThatVersionAlone() {
        String link = gateway.presignGetVersion("logs", "dir/a b.txt", VERSION_ID, 5, "attachment", "text/plain");

        assertThat(link)
                .startsWith("https://acc.blob.example.test/logs/dir/a%20b.txt?")
                .contains("versionid=" + SdkHttpUtils.urlEncode(VERSION_ID))
                .contains("sr=bv")
                .contains("sp=r&")
                .contains("sig=PWlGCsTW26%2BiYN%2B%2B7IVOELHJsqlsxWZCryyG3nv8wmg%3D");
    }

    @Test
    void aLinkToTheCurrentFileNamesNoVersion() {
        assertThat(gateway.presignGet("logs", "a.txt", 5, null, null))
                .contains("sr=b&")
                .doesNotContain("versionid");
    }
}
