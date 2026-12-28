package com.streamvessel.be.integration;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.service.storage.PresignedPut;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * The create-only presign against a real S3-compatible backend. The first test proves the backend
 * overwrites freely without the condition, so the 412 in the second cannot be the backend refusing
 * every second write regardless.
 */
class IngestIT extends AbstractMiniStackGatewayIT {

    private static final String BUCKET = "ingest-it";
    private static final HttpClient HTTP = HttpClient.newHttpClient();
    private static final byte[] BODY = "{\"msg\":\"hello\"}\n".getBytes(StandardCharsets.UTF_8);

    @BeforeEach
    void bucket() {
        freshBucket(BUCKET);
    }

    @Test
    void withoutTheConditionASecondPutOverwrites() throws Exception {
        PresignedPut put = gateway().presignPut(BUCKET, "agents/a/web-1/20261020/plain.log.gz", 5, false);

        assertThat(put.headers()).isEmpty();
        assertThat(send(put, BODY).statusCode()).isEqualTo(200);
        assertThat(send(put, BODY).statusCode()).isEqualTo(200);
    }

    /** A replayed batch maps to the same key; with the condition signed, the second PUT is refused. */
    @Test
    void ifNoneMatchMakesTheWriteCreateOnlyAndTheBytesLand() throws Exception {
        String key = "agents/a/web-1/20261020/once.log.gz";
        PresignedPut put = gateway().presignPut(BUCKET, key, 5, true);

        assertThat(put.url()).contains("X-Amz-SignedHeaders=host%3Bif-none-match");
        assertThat(send(put, BODY).statusCode()).isEqualTo(200);
        assertThat(send(put, "replayed".getBytes(StandardCharsets.UTF_8)).statusCode())
                .isEqualTo(412);
        assertThat(adminS3().getObjectAsBytes(b -> b.bucket(BUCKET).key(key)).asByteArray())
                .isEqualTo(BODY);
    }

    private static HttpResponse<String> send(PresignedPut put, byte[] body) throws Exception {
        HttpRequest.Builder request = HttpRequest.newBuilder(URI.create(put.url()));
        put.headers().forEach(request::header);
        return HTTP.send(
                request.PUT(HttpRequest.BodyPublishers.ofByteArray(body)).build(),
                HttpResponse.BodyHandlers.ofString());
    }
}
