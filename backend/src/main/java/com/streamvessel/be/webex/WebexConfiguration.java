package com.streamvessel.be.webex;

import com.streamvessel.be.webex.api.WebexApi;
import com.streamvessel.be.webex.api.WebexOAuthClient;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.time.Duration;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.web.client.RestClient;

/**
 * Webex's HTTP clients, built as Zoom's are (ZoomConfiguration): dedicated, with timeouts, and not
 * beans themselves. The API client never follows a redirect, so the token cannot travel off
 * {@code webexapis.com}; the download client follows (https only) and never carries a token.
 */
@Configuration
@EnableConfigurationProperties(WebexProperties.class)
public class WebexConfiguration {

    static final Duration CONNECT = Duration.ofSeconds(5);
    static final Duration API_READ = Duration.ofSeconds(60);
    /** A read waits this long for the next bytes of a recording, not for the whole of it. */
    static final Duration CONTENT_READ = Duration.ofMinutes(5);

    @Bean
    WebexApi webexApi() {
        return new WebexApi(client(false, API_READ), client(true, CONTENT_READ));
    }

    @Bean
    WebexOAuthClient webexOAuthClient(WebexProperties properties) {
        return new WebexOAuthClient(client(false, API_READ), properties);
    }

    /** HttpURLConnection, for a read timeout that bounds a stall rather than a whole transfer. */
    private static RestClient client(boolean followRedirects, Duration read) {
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory() {
            @Override
            protected void prepareConnection(HttpURLConnection connection, String httpMethod) throws IOException {
                super.prepareConnection(connection, httpMethod);
                connection.setInstanceFollowRedirects(followRedirects);
            }
        };
        factory.setConnectTimeout(CONNECT);
        factory.setReadTimeout(read);
        return RestClient.builder().requestFactory(factory).build();
    }
}
