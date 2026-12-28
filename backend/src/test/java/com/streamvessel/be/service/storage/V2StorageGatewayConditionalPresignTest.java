package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Map;
import java.util.stream.Collectors;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;

/**
 * The presigned PUTs that sign more than the host: log ingest's create-only one and the MCP upload
 * link's typed one. The signed set is read back from the URL itself, and the headers handed to the
 * uploader must be exactly that set minus Host.
 */
class V2StorageGatewayConditionalPresignTest {

    private final S3Presigner presigner = S3Presigner.builder()
            .credentialsProvider(StaticCredentialsProvider.create(AwsBasicCredentials.create("ak", "sk")))
            .region(Region.US_EAST_1)
            .build();
    private final V2StorageGateway gateway = new V2StorageGateway(mock(S3Client.class), bucket -> presigner);

    @AfterEach
    void close() {
        presigner.close();
    }

    @Test
    void signsIfNoneMatchAndHandsItBack() {
        PresignedPut put = gateway.presignPut("logs-bucket", "agents/a/i/20261020/x.log.gz", 5, true);

        assertThat(queryOf(put.url()).get("X-Amz-SignedHeaders")).isEqualTo("host;if-none-match");
        assertThat(put.headers()).containsOnly(Map.entry("if-none-match", "*"));
        assertThat(queryOf(put.url())).containsEntry("X-Amz-Expires", "300");
    }

    /** Without the condition it is the plain presign: Host alone, nothing for the uploader to send. */
    @Test
    void withoutTheConditionOnlyHostIsSigned() {
        PresignedPut put = gateway.presignPut("logs-bucket", "k.log.gz", 60, false);

        assertThat(queryOf(put.url()).get("X-Amz-SignedHeaders")).isEqualTo("host");
        assertThat(put.headers()).isEmpty();
    }

    /** A type or metadata is stored only by being signed in, so each must be in the URL's signed set
     *  and handed back for the uploader to send. */
    @Test
    void signsTheAttributesItIsGivenAndHandsThemBack() {
        PresignedPut put = gateway.presignPut(
                "b",
                "k.json",
                5,
                false,
                new ObjectAttributes("application/json", null, null, null, null, Map.of("stage", "final")));

        assertThat(queryOf(put.url()).get("X-Amz-SignedHeaders")).isEqualTo("content-type;host;x-amz-meta-stage");
        assertThat(put.headers())
                .containsOnly(Map.entry("content-type", "application/json"), Map.entry("x-amz-meta-stage", "final"));
    }

    /** The condition and the attributes are one signed set, so a create-only typed link carries both. */
    @Test
    void signsTheConditionAndTheContentHeadersTogether() {
        PresignedPut put = gateway.presignPut(
                "b",
                "k.gz",
                5,
                true,
                new ObjectAttributes("text/plain", "gzip", "en", "max-age=60", "attachment", Map.of()));

        assertThat(queryOf(put.url()).get("X-Amz-SignedHeaders"))
                .isEqualTo("cache-control;content-disposition;content-encoding;content-language;content-type;host;"
                        + "if-none-match");
        assertThat(put.headers()).hasSize(6);
    }

    /** Past ASCII the uploader picks the bytes, so a signed metadata value never carries Latin-1 raw. */
    @Test
    void encodesALatin1MetadataValueWhenSigning() {
        PresignedPut put = gateway.presignPut(
                "b", "k", 5, false, new ObjectAttributes(null, null, null, null, null, Map.of("author", "Jos\u00e9")));

        String signed = put.headers().get("x-amz-meta-author");
        assertThat(signed).startsWith("=?UTF-8?B?").endsWith("?=");
        assertThat(UserMetadataCodec.decodeValue(signed)).isEqualTo("Jos\u00e9");
    }

    private static Map<String, String> queryOf(String url) {
        return Arrays.stream(URI.create(url).getRawQuery().split("&"))
                .map(pair -> pair.split("=", 2))
                .collect(Collectors.toMap(
                        pair -> pair[0],
                        pair -> pair.length > 1 ? URLDecoder.decode(pair[1], StandardCharsets.UTF_8) : ""));
    }
}
