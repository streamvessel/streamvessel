package com.streamvessel.be.config;

import com.streamvessel.be.assistant.aiservice.AiServiceProperties;
import com.streamvessel.be.controller.AnonymousSupportEndpoint;
import com.streamvessel.be.controller.MultipartBodyFilter;
import com.streamvessel.be.controller.SupportEndpointFilters;
import com.streamvessel.be.mcp.McpProperties;
import com.streamvessel.be.mcp.audit.AuditLogController;
import com.streamvessel.be.mcp.audit.AuditLogProperties;
import com.streamvessel.be.owner.OwnerProperties;
import com.streamvessel.be.recording.MonthProbeProperties;
import com.streamvessel.be.security.otp.OtpProperties;
import com.streamvessel.be.service.ConnectionReportProperties;
import com.streamvessel.be.service.share.ShareProperties;
import jakarta.servlet.Filter;
import java.time.Clock;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableAsync;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

@Configuration
@EnableAsync
@Slf4j
@EnableConfigurationProperties({
    OtpProperties.class,
    McpProperties.class,
    AuditLogProperties.class,
    ConnectionReportProperties.class,
    ShareProperties.class,
    MonthProbeProperties.class,
    AiServiceProperties.class,
    OwnerProperties.class
})
public class AppConfiguration {

    private static final String CONNECTION_REPORT_PATH = "/support/connection-report";

    private final String chromeExtensionId;

    public AppConfiguration(@Value("${app.chrome-extension.id:}") String chromeExtensionId) {
        this.chromeExtensionId = chromeExtensionId;
    }

    /** Injected so time-dependent login-challenge logic is testable. */
    @Bean
    public Clock clock() {
        return Clock.systemUTC();
    }

    @Bean
    FilterRegistrationBean<MultipartBodyFilter> multipartBodyFilter() {
        return MultipartBodyFilter.registration();
    }

    @Bean
    FilterRegistrationBean<Filter> connectionReportEndpoint(ConnectionReportProperties properties) {
        ConnectionReportProperties.Report report = properties.report();
        return SupportEndpointFilters.register(
                CONNECTION_REPORT_PATH, report.enabled(), report.maxBytes(), report.maxConcurrent());
    }

    @Bean
    AnonymousSupportEndpoint connectionReportAnonymousEndpoint() {
        return new AnonymousSupportEndpoint(CONNECTION_REPORT_PATH);
    }

    @Bean
    public WebMvcConfigurer corsConfigurer() {
        return new WebMvcConfigurer() {
            @Override
            public void addCorsMappings(CorsRegistry registry) {
                // UrlBasedCorsConfigurationSource takes the first matching pattern, so a module with
                // a mapping of its own registers it ahead of the /** below, from a WebMvcConfigurer
                // ordered before this one.
                if (chromeExtensionId == null || chromeExtensionId.isBlank()) {
                    // No configured origin: register nothing (cross-origin forbidden) rather than
                    // expose the malformed "chrome-extension://" origin with credentials.
                    log.info("app.chrome-extension.id is unset — no extension CORS mapping registered.");
                    return;
                }
                registry.addMapping("/**")
                        // Literal origin (not allowedOriginPatterns): a single concrete origin is
                        // all we need, and literal matching fails closed if the configured id ever
                        // contains a stray '*' rather than silently widening the match.
                        .allowedOrigins("chrome-extension://" + chromeExtensionId)
                        .allowedMethods("GET", "POST", "PUT", "DELETE", "OPTIONS", "HEAD", "PATCH")
                        // Explicit whitelist, not "*": JSON body + the cookie-CSRF token header.
                        .allowedHeaders("Content-Type", "X-XSRF-TOKEN")
                        // The web app reads it to say the audit-log export was cut short.
                        .exposedHeaders(AuditLogController.TRUNCATED_HEADER)
                        .allowCredentials(true);
            }
        };
    }
}
