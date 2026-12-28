package com.streamvessel.be.zoom;

import com.streamvessel.be.zoom.api.ZoomApi;
import com.streamvessel.be.zoom.api.ZoomOAuthClient;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.time.Duration;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.web.client.RestClient;

/**
 * Zoom's HTTP clients. Each has timeouts, and none is a bean, so nothing can inject one by type and
 * reuse its redirect rule by mistake.
 *
 * The API and content clients never follow a redirect: a recording's download link answers 302 to
 * a CDN, and the token must not travel there. The CDN client follows on its own (https only) and is
 * never given a token.
 */
@Configuration
@EnableConfigurationProperties(ZoomProperties.class)
public class ZoomConfiguration {

    static final Duration CONNECT = Duration.ofSeconds(5);
    static final Duration API_READ = Duration.ofSeconds(60);
    /** A read waits this long for the next bytes of a recording, not for the whole of it. */
    static final Duration CONTENT_READ = Duration.ofMinutes(5);

    @Bean
    ZoomApi zoomApi() {
        return new ZoomApi(client(false, API_READ), client(false, CONTENT_READ), client(true, CONTENT_READ));
    }

    @Bean
    ZoomOAuthClient zoomOAuthClient() {
        return new ZoomOAuthClient(client(false, API_READ));
    }

    /**
     * HttpURLConnection, not the JDK HttpClient factory: there Spring applies the read timeout to the
     * whole exchange, body included, which would cut off every recording longer than it to download.
     * Here it is a socket read timeout, so it bounds a stall, not a transfer.
     */
    private static RestClient client(boolean followRedirects, Duration read) {
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory() {
            @Override
            protected void prepareConnection(HttpURLConnection connection, String httpMethod) throws IOException {
                super.prepareConnection(connection, httpMethod);
                // HttpURLConnection never follows a redirect to another protocol, so https stays https.
                connection.setInstanceFollowRedirects(followRedirects);
            }
        };
        factory.setConnectTimeout(CONNECT);
        factory.setReadTimeout(read);
        return RestClient.builder().requestFactory(factory).build();
    }
}
