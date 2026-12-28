package com.streamvessel.be.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;

import jakarta.servlet.Filter;
import jakarta.servlet.FilterChain;
import org.junit.jupiter.api.Test;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.core.Ordered;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

class SupportEndpointFiltersTest {

    @Test
    void anEnabledEndpointGetsItsSizeLimit() {
        FilterRegistrationBean<Filter> registration =
                SupportEndpointFilters.register("/support/connection-report", true, 8192, 16);

        assertThat(registration.getFilter()).isInstanceOf(ConnectionReportSizeLimitFilter.class);
        assertThat(registration.getUrlPatterns()).containsExactly("/support/connection-report");
    }

    /**
     * An empty, oversized or wrongly typed body must not change the answer: the filter replies
     * before anything reads it, which a check in the handler could not do.
     */
    @Test
    void aSwitchedOffEndpointAnswersNotFoundWithoutReadingTheBody() throws Exception {
        FilterRegistrationBean<Filter> registration =
                SupportEndpointFilters.register("/support/connection-report", false, 8192, 16);
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/support/connection-report");
        request.setContentType("text/plain");
        request.setContent(new byte[1 << 20]);
        MockHttpServletResponse response = new MockHttpServletResponse();
        FilterChain chain = mock(FilterChain.class);

        registration.getFilter().doFilter(request, response, chain);

        assertThat(registration.getFilter()).isInstanceOf(SwitchedOffEndpointFilter.class);
        assertThat(registration.getUrlPatterns()).containsExactly("/support/connection-report");
        // Ahead of Spring Security (order -100), whose CORS check would otherwise answer first.
        assertThat(registration.getOrder()).isEqualTo(Ordered.HIGHEST_PRECEDENCE);
        assertThat(response.getStatus()).isEqualTo(404);
        assertThat(response.getContentAsString()).isEqualTo("{\"error\":\"not_found\"}");
        verifyNoInteractions(chain);
    }
}
