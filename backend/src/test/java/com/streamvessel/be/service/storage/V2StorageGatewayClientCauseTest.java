package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.service.storage.StorageException.ClientCause;
import java.net.ConnectException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import javax.net.ssl.SSLHandshakeException;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.core.exception.ApiCallAttemptTimeoutException;
import software.amazon.awssdk.core.exception.ApiCallTimeoutException;
import software.amazon.awssdk.core.exception.SdkClientException;

class V2StorageGatewayClientCauseTest {

    private static SdkClientException wrapping(Throwable cause) {
        return SdkClientException.builder()
                .message("Unable to execute HTTP request")
                .cause(cause)
                .build();
    }

    @Test
    void anAddressThatDoesNotResolveIsAnUnknownHost() {
        assertThat(V2StorageGateway.clientCauseOf(wrapping(new UnknownHostException("nope.example"))))
                .isEqualTo(ClientCause.UNKNOWN_HOST);
    }

    @Test
    void aRefusedOrTimedOutConnectionIsUnreachable() {
        assertThat(V2StorageGateway.clientCauseOf(wrapping(new ConnectException("Connection refused"))))
                .isEqualTo(ClientCause.UNREACHABLE);
        assertThat(V2StorageGateway.clientCauseOf(wrapping(new SocketTimeoutException("Connect timed out"))))
                .isEqualTo(ClientCause.UNREACHABLE);
    }

    @Test
    void theSdksOwnDeadlinesAreUnreachable() {
        assertThat(V2StorageGateway.clientCauseOf(
                        ApiCallTimeoutException.builder().message("deadline").build()))
                .isEqualTo(ClientCause.UNREACHABLE);
        assertThat(V2StorageGateway.clientCauseOf(ApiCallAttemptTimeoutException.builder()
                        .message("attempt")
                        .build()))
                .isEqualTo(ClientCause.UNREACHABLE);
    }

    @Test
    void aRejectedCertificateIsATlsFailure() {
        assertThat(V2StorageGateway.clientCauseOf(wrapping(new SSLHandshakeException("PKIX path building failed"))))
                .isEqualTo(ClientCause.TLS);
    }

    @Test
    void aFailureThatNeverLeftTheServerIsOther() {
        assertThat(V2StorageGateway.clientCauseOf(wrapping(new IllegalArgumentException("Bucket cannot be empty."))))
                .isEqualTo(ClientCause.OTHER);
    }
}
