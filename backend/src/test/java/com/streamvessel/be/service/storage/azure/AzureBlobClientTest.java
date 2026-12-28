package com.streamvessel.be.service.storage.azure;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.streamvessel.be.service.storage.StorageException;
import java.io.IOException;
import java.time.Clock;
import java.time.Duration;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.http.ExecutableHttpRequest;
import software.amazon.awssdk.http.HttpExecuteResponse;
import software.amazon.awssdk.http.SdkHttpClient;
import software.amazon.awssdk.http.SdkHttpFullResponse;

class AzureBlobClientTest {

    /** Answers after half a second, unless it is aborted first. */
    private static AzureBlobClient clientOfASlowAccount(Duration limit) {
        SdkHttpClient http = mock(SdkHttpClient.class);
        when(http.prepareRequest(any())).thenReturn(new ExecutableHttpRequest() {
            private final CountDownLatch aborted = new CountDownLatch(1);

            @Override
            public HttpExecuteResponse call() throws IOException {
                try {
                    if (aborted.await(500, TimeUnit.MILLISECONDS)) {
                        throw new IOException("aborted");
                    }
                } catch (InterruptedException e) {
                    throw new IOException(e);
                }
                return HttpExecuteResponse.builder()
                        .response(SdkHttpFullResponse.builder().statusCode(200).build())
                        .build();
            }

            @Override
            public void abort() {
                aborted.countDown();
            }
        });
        return new AzureBlobClient(AzureAccount.of("acc", null, "sig=x"), http, limit, limit, Clock.systemUTC());
    }

    @Test
    void abortsACallPastItsLimitUnlessItHasNone() {
        AzureBlobClient client = clientOfASlowAccount(Duration.ofMillis(20));

        assertThatThrownBy(() -> client.run(AzureRequest.account("GET")))
                .isInstanceOf(StorageException.class)
                .hasStackTraceContaining("No answer within");

        AzureBlobClient relaying = clientOfASlowAccount(Duration.ofMillis(20));
        assertThat(relaying.run(AzureRequest.account("GET").unbounded()).status())
                .isEqualTo(200);
    }
}
