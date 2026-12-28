package com.streamvessel.be.security.otp;

import static com.streamvessel.be.TestHosts.HTTPS_APP_STREAMVESSEL_TEST;
import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class MagicLinkBuilderTest {

    @Test
    void buildsLinkFromConfiguredBaseUrlOnly() {
        var builder = new MagicLinkBuilder(HTTPS_APP_STREAMVESSEL_TEST);

        assertThat(builder.buildLoginLink("tok-123"))
                .isEqualTo(HTTPS_APP_STREAMVESSEL_TEST + "/login/verify#token=tok-123");
    }

    @Test
    void toleratesTrailingSlashInBaseUrl() {
        var builder = new MagicLinkBuilder(HTTPS_APP_STREAMVESSEL_TEST + "/");

        assertThat(builder.buildLoginLink("tok-123"))
                .isEqualTo(HTTPS_APP_STREAMVESSEL_TEST + "/login/verify#token=tok-123");
    }

    @Test
    void urlEncodesTheToken() {
        var builder = new MagicLinkBuilder(HTTPS_APP_STREAMVESSEL_TEST);

        assertThat(builder.buildLoginLink("a+b/c=")).endsWith("token=a%2Bb%2Fc%3D");
    }
}
