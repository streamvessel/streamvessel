package com.streamvessel.be.owner;

import com.streamvessel.be.controller.dto.settings.S3ConnectionDto;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.UserService;
import com.streamvessel.be.service.account.S3ConnectionService;
import java.net.URI;
import java.time.Duration;
import java.util.List;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;

/**
 * Connects {@code app.owner.storage} to the owner's account at start-up, creating the account if
 * it is new, so an installer can hand over a server whose storage is already there. A connection
 * the owner already has, by endpoint and access key, is left as it is.
 *
 * A failure is logged and the server still starts: the owner can add the connection by hand.
 */
@Component
@Profile("server")
@RequiredArgsConstructor
@Slf4j
public class OwnerStorageConnector implements ApplicationRunner {

    /** A provider can take a few seconds to accept a key it has just created. */
    private static final int ATTEMPTS = 6;

    private final OwnerProperties owner;
    private final UserService users;
    private final S3ConnectionService connections;

    @Value("${app.owner.storage.retry-delay:5s}")
    private Duration retryDelay = Duration.ZERO;

    @Value("${app.front-end.base-url}")
    private String webAppOrigin;

    @Override
    public void run(ApplicationArguments args) throws InterruptedException {
        if (!owner.storage().configured()) {
            return;
        }
        User user = users.resolveOrCreateByEmail(owner.email());
        for (String endpoint : owner.storage().endpoints()) {
            connect(user, endpoint);
        }
    }

    // deploy/digitalocean reads both outcomes from the log: "Owner storage connected" and "not connected".
    private void connect(User user, String endpoint) throws InterruptedException {
        if (alreadyConnected(user, endpoint)) {
            log.info("Owner storage connected before: {}", endpoint);
            return;
        }
        for (int attempt = 1; ; attempt++) {
            try {
                var saved = connections.createConnection(user.getId(), connectionTo(endpoint), webAppOrigin);
                List<String> withoutCors = saved.corsOutcomes().stream()
                        .filter(outcome -> !outcome.status().isCorsEffective())
                        .map(outcome -> outcome.bucket())
                        .toList();
                log.info("Owner storage connected: {}, buckets whose CORS was not set: {}", endpoint, withoutCors);
                return;
            } catch (RuntimeException e) {
                if (attempt == ATTEMPTS) {
                    log.error("Owner storage not connected: {}", endpoint, e);
                    return;
                }
                log.warn("Owner storage {} refused attempt {} of {}: {}", endpoint, attempt, ATTEMPTS, e.toString());
                Thread.sleep(retryDelay);
            }
        }
    }

    private boolean alreadyConnected(User user, String endpoint) {
        return connections.getConnections(user.getId()).stream()
                .anyMatch(connection -> endpoint.equals(connection.getServiceEndpoint())
                        && owner.storage().accessKey().equals(connection.getAccessKey()));
    }

    private S3ConnectionDto connectionTo(String endpoint) {
        var connection = new S3ConnectionDto();
        connection.setConnectionName(nameOf(endpoint));
        connection.setServiceEndpoint(endpoint);
        connection.setAccessKey(owner.storage().accessKey());
        connection.setSecretKey(owner.storage().secretKey());
        connection.setCorsAllowed(true);
        return connection;
    }

    /** Several endpoints under one name are told apart by their host's first label, the region. */
    private String nameOf(String endpoint) {
        String host = URI.create(endpoint).getHost();
        host = host == null ? endpoint : host;
        String name = owner.storage().name();
        if (!StringUtils.hasText(name)) {
            return host;
        }
        return owner.storage().endpoints().size() == 1 ? name : name + " " + host.split("\\.", 2)[0];
    }
}
