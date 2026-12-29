package com.streamvessel.be.owner;

import com.streamvessel.be.util.Emails;
import java.util.List;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.util.StringUtils;

/**
 * Who runs this server, set by its operator. Blank by default: then nobody is special.
 *
 * @param email   the owner's address, who may always create an account
 * @param storage storage to connect to the owner's account at start-up
 */
@ConfigurationProperties(prefix = "app.owner")
public record OwnerProperties(String email, Storage storage) {

    public OwnerProperties {
        email = Emails.normalize(email);
        storage = storage == null ? new Storage(null, null, null, null) : storage;
        if (storage.configured()) {
            require(!email.isEmpty(), "APP_OWNER_EMAIL");
            require(StringUtils.hasText(storage.accessKey()), "APP_OWNER_STORAGE_ACCESS_KEY");
            require(StringUtils.hasText(storage.secretKey()), "APP_OWNER_STORAGE_SECRET_KEY");
        }
    }

    private static void require(boolean present, String variable) {
        if (!present) {
            throw new IllegalArgumentException("APP_OWNER_STORAGE_ENDPOINTS also needs " + variable);
        }
    }

    /**
     * One access key, used at every endpoint: a provider such as DigitalOcean Spaces has an
     * endpoint per region.
     *
     * @param name what to call the connection; blank uses the endpoint's host
     */
    public record Storage(List<String> endpoints, String accessKey, String secretKey, String name) {

        public Storage {
            endpoints = endpoints == null
                    ? List.of()
                    : endpoints.stream()
                            .filter(StringUtils::hasText)
                            .map(String::trim)
                            .toList();
        }

        boolean configured() {
            return !endpoints.isEmpty();
        }

        /** Without the keys, so a log line cannot print them. */
        @Override
        public String toString() {
            return "Storage[endpoints=" + endpoints + ", name=" + name + "]";
        }
    }
}
