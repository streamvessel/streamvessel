package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

import java.net.URI;
import java.util.Arrays;
import java.util.Map;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;

/**
 * The presigned part URL is handed to a browser, which attaches its own Content-Type to the PUT.
 * That is only safe because the signature covers the host header alone — if an SDK upgrade started
 * signing extra headers or adding checksum parameters, every browser upload would break with
 * nothing else in the suite catching it.
 */
class V2StorageGatewayPresignTest {

    @Test
    void presignUploadPart_signsOnlyTheHostHeader_andCarriesThePartCoordinates() {
        try (S3Presigner presigner = S3Presigner.builder()
                .credentialsProvider(StaticCredentialsProvider.create(AwsBasicCredentials.create("ak", "sk")))
                .region(Region.US_EAST_1)
                .build()) {
            V2StorageGateway gateway = new V2StorageGateway(mock(S3Client.class), bucket -> presigner);

            String url = gateway.presignUploadPart("some-bucket", "videos/big.mp4", "upload-id-1", 7, 60);

            Map<String, String> query = queryOf(url);
            // Decoded and compared whole: the signed-header list is %3B-joined and sorted, so every
            // header an SDK upgrade might add sorts after "host" — a prefix match would still pass.
            assertThat(query.get("X-Amz-SignedHeaders")).isEqualTo("host");
            assertThat(query).containsEntry("partNumber", "7");
            assertThat(query).containsEntry("uploadId", "upload-id-1");
            assertThat(url).doesNotContain("x-amz-checksum");
            assertThat(url).doesNotContain("x-amz-sdk-checksum");
        }
    }

    private static Map<String, String> queryOf(String url) {
        return Arrays.stream(URI.create(url).getQuery().split("&"))
                .map(pair -> pair.split("=", 2))
                .collect(Collectors.toMap(pair -> pair[0], pair -> pair.length > 1 ? pair[1] : ""));
    }
}
