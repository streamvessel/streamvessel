package com.streamvessel.be.controller;

import static org.assertj.core.api.Assertions.assertThat;

import jakarta.servlet.FilterChain;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

/** A passed-through path is matched as the container routes it, not as the raw request line. */
class SwitchedOffEndpointFilterTest {

    private static final String AVAILABILITY = "/api/zoom/availability";

    private static int statusFor(String requestUri, String servletPath) throws Exception {
        var filter = SwitchedOffEndpointFilter.registration("zoomSwitchedOff", Set.of(AVAILABILITY), "/api/zoom/*")
                .getFilter();
        var request = new MockHttpServletRequest("GET", requestUri);
        request.setContextPath("/be");
        request.setServletPath(servletPath);
        var response = new MockHttpServletResponse();
        FilterChain chain = new MockFilterChain();
        filter.doFilter(request, response, chain);
        return response.getStatus();
    }

    @Test
    void thePassedThroughPathReachesItsHandler() throws Exception {
        assertThat(statusFor("/be" + AVAILABILITY, AVAILABILITY)).isEqualTo(200);
    }

    @Test
    void aSessionIdInThePathDoesNotTurnItInto404() throws Exception {
        assertThat(statusFor("/be" + AVAILABILITY + ";jsessionid=ABC", AVAILABILITY))
                .isEqualTo(200);
    }

    @Test
    void everyOtherPathOfTheFeatureIs404() throws Exception {
        assertThat(statusFor("/be/api/zoom/connections", "/api/zoom/connections"))
                .isEqualTo(404);
    }
}
