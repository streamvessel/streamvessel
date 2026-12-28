package com.streamvessel.be.email;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "app.email")
public record EmailProperties(String from, String fromName, String notificationsFrom, Resend resend, Smtp smtp) {

    /** The address to send as: {@code from} when a caller names one, the configured default otherwise. */
    public String senderAddress(String from) {
        return from == null || from.isBlank() ? from() : from;
    }

    /** The configured display name, or {@code null} for a bare address when none is set. */
    public String senderName() {
        return fromName == null || fromName.isBlank() ? null : fromName;
    }

    public record Resend(String apiKey) {}

    /**
     * A relay this deployment's operator chose. {@code port} left unset means the usual port for
     * {@code security}; {@code username} left blank means the relay takes mail without signing in.
     */
    public record Smtp(String host, Integer port, String username, String password, SmtpSecurity security) {}

    public enum SmtpSecurity {
        /** Plain connect, then STARTTLS before anything else is said. A relay that does not offer it is refused. */
        STARTTLS(587),
        /** TLS from the first byte (implicit TLS). */
        SSL(465),
        /** No encryption at all, for a relay on the same host or private network. */
        NONE(25);

        final int defaultPort;

        SmtpSecurity(int defaultPort) {
            this.defaultPort = defaultPort;
        }
    }
}
