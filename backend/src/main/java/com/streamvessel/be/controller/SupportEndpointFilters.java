package com.streamvessel.be.controller;

import jakarta.servlet.Filter;
import org.springframework.boot.web.servlet.FilterRegistrationBean;

/** The filter in front of each public endpoint under /support. */
public final class SupportEndpointFilters {

    private SupportEndpointFilters() {}

    /**
     * Scoped registration, not a bare Filter bean: Boot auto-registers a Filter bean into the main
     * servlet chain application-wide. The pattern is context-relative, so it carries no /be. A
     * switched-off endpoint gets a filter that answers 404 in place of the size limit, ordered ahead
     * of Spring Security, whose CORS check would otherwise answer a cross-origin request first.
     */
    public static FilterRegistrationBean<Filter> register(
            String path, boolean enabled, int maxBytes, int maxConcurrent) {
        if (!enabled) {
            return SwitchedOffEndpointFilter.registration("switchedOff:" + path, path);
        }
        FilterRegistrationBean<Filter> registration =
                new FilterRegistrationBean<>(new ConnectionReportSizeLimitFilter(maxBytes, maxConcurrent));
        registration.addUrlPatterns(path);
        return registration;
    }
}
