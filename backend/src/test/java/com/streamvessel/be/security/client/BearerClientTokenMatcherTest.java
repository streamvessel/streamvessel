package com.streamvessel.be.security.client;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockHttpServletRequest;

class BearerClientTokenMatcherTest {

    private final BearerClientTokenMatcher matcher = new BearerClientTokenMatcher();

    @Test
    void matchesAClientToken() {
        assertThat(matcher.matches(withAuthorization("Bearer svcs_abc"))).isTrue();
    }

    @Test
    void matchesRegardlessOfSchemeCase() {
        // RFC 7235: the scheme word is case-insensitive, the token is not.
        assertThat(matcher.matches(withAuthorization("bearer svcs_abc"))).isTrue();
        assertThat(matcher.matches(withAuthorization("BEARER svcs_abc"))).isTrue();
    }

    @Test
    void doesNotMatchAnMcpToken() {
        assertThat(matcher.matches(withAuthorization("Bearer svmcp_abc"))).isFalse();
    }

    @Test
    void doesNotMatchAnUppercasedTokenPrefix() {
        assertThat(matcher.matches(withAuthorization("Bearer SVCS_abc"))).isFalse();
    }

    @Test
    void doesNotMatchAnotherScheme() {
        assertThat(matcher.matches(withAuthorization("Basic svcs_abc"))).isFalse();
    }

    @Test
    void doesNotMatchAMissingHeader() {
        assertThat(matcher.matches(new MockHttpServletRequest("GET", "/auth"))).isFalse();
    }

    private MockHttpServletRequest withAuthorization(String value) {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/auth");
        request.addHeader(HttpHeaders.AUTHORIZATION, value);
        return request;
    }
}
