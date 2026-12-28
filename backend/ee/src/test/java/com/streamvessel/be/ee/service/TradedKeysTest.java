package com.streamvessel.be.ee.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.streamvessel.be.ee.provider.TestProviderStorageFacts;
import com.streamvessel.be.security.outbound.StorageEndpointPolicy;
import com.streamvessel.be.service.storage.ProviderError;
import com.streamvessel.be.service.storage.StorageException;
import java.net.ConnectException;
import java.time.Clock;
import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;
import software.amazon.awssdk.awscore.exception.AwsErrorDetails;
import software.amazon.awssdk.core.exception.SdkClientException;
import software.amazon.awssdk.services.sts.model.StsException;

class TradedKeysTest {

    @Test
    void aRefusedTokenKeepsTheStsStatusAndCode() {
        StsException refused = (StsException) StsException.builder()
                .statusCode(403)
                .awsErrorDetails(AwsErrorDetails.builder()
                        .errorCode("AccessDenied")
                        .errorMessage("token audience mismatch")
                        .build())
                .build();

        StorageException translated = TradedKeys.translate(refused);

        assertThat(translated.getKind()).isEqualTo(StorageException.Kind.SERVICE);
        assertThat(translated.getStatusCode()).isEqualTo(403);
        assertThat(translated.getErrorCode()).isEqualTo("AccessDenied");
        assertThat(translated.getFailedService()).isEqualTo(StorageException.FailedService.STS);
        assertThat(translated.providerError().message()).isEqualTo("token audience mismatch");
    }

    @Test
    void aMissingPolicyKeepsItsStatusAndTheProvidersOwnText() {
        StorageException translated = TradedKeys.translate(
                refusal(400, "InvalidRequest", "policies [\"reader\"] did not resolve to current policies"));

        assertThat(translated.providerError())
                .isEqualTo(new ProviderError(400, "policies [\"reader\"] did not resolve to current policies"));
    }

    private static StsException refusal(int status, String code, String message) {
        return (StsException) StsException.builder()
                .statusCode(status)
                .awsErrorDetails(AwsErrorDetails.builder()
                        .errorCode(code)
                        .errorMessage(message)
                        .build())
                .build();
    }

    /** The provider lookup reads a status below 500 as a refusal only the provider's admin can lift. */
    @Test
    void anOverloadedProviderKeepsItsServerError() {
        assertThat(TradedKeys.translate(refusal(503, "SlowDown", "Please reduce your request rate"))
                        .getStatusCode())
                .isEqualTo(503);
    }

    @Test
    void aThrottledTradeIsA429SoClientsRetryIt() {
        assertThat(TradedKeys.translate(refusal(400, "Throttling", "Rate exceeded"))
                        .getStatusCode())
                .isEqualTo(429);
    }

    @Test
    void anStsThatNeverAnsweredIsUnreachable() {
        SdkClientException unanswered = SdkClientException.builder()
                .message("Unable to execute HTTP request")
                .cause(new ConnectException("Connection refused"))
                .build();

        StorageException translated = TradedKeys.translate(unanswered);

        assertThat(translated.getKind()).isEqualTo(StorageException.Kind.CLIENT);
        assertThat(translated.noAnswerCode()).isEqualTo("StorageUnreachable");
        assertThat(translated.getFailedService()).isEqualTo(StorageException.FailedService.STS);
    }

    @Test
    void aTokenIsNeverSentToAHostOutsideTheProvidersStorageHosts() {
        MockEnvironment environment = new MockEnvironment().withProperty("provider.storage-hosts", "s3.provider.test");
        TradedKeys trade = new TradedKeys(
                new StorageEndpointPolicy(false, environment), Clock.systemUTC(), new TestProviderStorageFacts());
        try {
            assertThatThrownBy(() -> trade.trade(TradedKeys.userGrant("http://127.0.0.1:9", 1), "token"))
                    .isInstanceOfSatisfying(StorageException.class, refused -> {
                        assertThat(refused.getKind()).isEqualTo(StorageException.Kind.CLIENT);
                        assertThat(refused.getFailedService()).isEqualTo(StorageException.FailedService.STS);
                        assertThat(refused).hasRootCauseInstanceOf(StorageEndpointPolicy.RefusedHost.class);
                    });
        } finally {
            trade.close();
        }
    }

    /** An STS on this machine that records each form it is sent and answers with fixed keys. */
    @Test
    void aUserTradeAsksForFifteenMinutesCappedToS3() throws Exception {
        java.util.List<String> forms = new java.util.concurrent.CopyOnWriteArrayList<>();
        com.sun.net.httpserver.HttpServer sts =
                com.sun.net.httpserver.HttpServer.create(new java.net.InetSocketAddress("127.0.0.1", 0), 0);
        sts.createContext("/", exchange -> {
            forms.add(java.net.URLDecoder.decode(
                    new String(exchange.getRequestBody().readAllBytes(), java.nio.charset.StandardCharsets.UTF_8),
                    java.nio.charset.StandardCharsets.UTF_8));
            byte[] answer = STS_ANSWER.getBytes(java.nio.charset.StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", "text/xml");
            exchange.sendResponseHeaders(200, answer.length);
            exchange.getResponseBody().write(answer);
            exchange.close();
        });
        sts.start();
        MockEnvironment environment = new MockEnvironment().withProperty("provider.storage-hosts", "127.0.0.1");
        TradedKeys trade = new TradedKeys(
                new StorageEndpointPolicy(false, environment), Clock.systemUTC(), new TestProviderStorageFacts());
        try {
            var keys = trade.trade(
                    TradedKeys.userGrant("http://127.0.0.1:" + sts.getAddress().getPort(), 42), "the-token");

            assertThat(keys.accessKeyId()).isEqualTo("AKTRADED");
            assertThat(forms)
                    .singleElement()
                    .satisfies(form -> assertThat(form)
                            .contains("Action=AssumeRoleWithWebIdentity")
                            .contains("WebIdentityToken=the-token")
                            .contains("DurationSeconds=900")
                            .contains("RoleSessionName=stream-vessel-user-42")
                            .contains("Policy=" + TradedKeys.S3_ONLY_POLICY));
        } finally {
            trade.close();
            sts.stop(0);
        }
    }

    private static final String STS_ANSWER = """
            <AssumeRoleWithWebIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/">
              <AssumeRoleWithWebIdentityResult>
                <Credentials>
                  <AccessKeyId>AKTRADED</AccessKeyId>
                  <SecretAccessKey>traded-secret</SecretAccessKey>
                  <SessionToken>traded-session</SessionToken>
                  <Expiration>2099-01-01T00:00:00Z</Expiration>
                </Credentials>
              </AssumeRoleWithWebIdentityResult>
            </AssumeRoleWithWebIdentityResponse>""";
}
