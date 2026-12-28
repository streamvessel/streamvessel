package com.streamvessel.be.security;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;

class SafeRedirectTest {

    @ParameterizedTest(name = "allows same-origin path: {0}")
    @ValueSource(
            strings = {
                "/",
                "/dashboard",
                "/#/app/",
                "/a/b?x=y&z=1#frag",
                "/path%20with%20encoding",
                // A literal '\' is refused outright (it can normalise to '/'), so the escape hatch for
                // a genuinely needed backslash is to percent-encode it — as a URL should anyway.
                "/dashboard?next=a%5Cb",
            })
    void allowsSameOriginPaths(String target) {
        assertThat(SafeRedirect.isSafe(target)).isTrue();
    }

    @ParameterizedTest(name = "refuses: {0}")
    @ValueSource(
            strings = {
                "https://evil.example/", // absolute
                "http://evil.example/",
                "//evil.example/", // protocol-relative
                "/\\evil.example/", // '\' normalises to '/', so this is protocol-relative too
                "/\\/evil.example/",
                "\\\\evil.example/",
                "dashboard", // not rooted -> resolves relative to the current page
                "javascript:alert(1)",
                "/ok\r\nSet-Cookie: x=y", // CR/LF would forge response headers
            })
    void refusesAnythingThatCanLeaveTheOrigin(String target) {
        assertThat(SafeRedirect.isSafe(target)).isFalse();
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = "   ")
    void refusesNullAndBlank(String target) {
        assertThat(SafeRedirect.isSafe(target)).isFalse();
    }

    @Test
    void forLog_neutralisesControlCharacters() {
        // A rejected target is attacker-controlled: it must not be able to forge log lines.
        assertThat(SafeRedirect.forLog("/a\r\nFAKE LOG LINE")).isEqualTo("/a??FAKE LOG LINE");
    }

    @Test
    void forLog_truncatesOverlongTargets() {
        assertThat(SafeRedirect.forLog("/" + "x".repeat(500))).hasSize(123).endsWith("...");
    }
}
