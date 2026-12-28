package com.streamvessel.be.service;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * Defaults live here and nowhere else — @DefaultValue keeps each property optional, so an unset
 * environment degrades to the documented value instead of failing startup, and no test properties
 * file needs to restate them. Relaxed binding maps APP_SUPPORT_INBOX onto {@code inbox}.
 *
 * @param inbox where connection-failure notifications and the share alarms are delivered. Blank,
 *              the default, sends that mail nowhere and logs instead
 */
@ConfigurationProperties(prefix = "app.support")
public record ConnectionReportProperties(
        @DefaultValue("") String inbox, @DefaultValue Report report) {

    /**
     * @param maxBytes         hard body cap, enforced before parsing
     * @param maxConcurrent    bounds requests buffering a body at once — the ceilings below all run
     *                         after the buffering, so only this one bounds the heap it costs. Far
     *                         above any legitimate load at 200 reports an hour, far below what a
     *                         512 MB instance could not absorb.
     * @param maxPerIpPerHour  bounds one reporter; assumes an adversary who cannot rotate addresses
     * @param maxPerHour       bounds the table against one who can
     * @param maxEmailsPerHour bounds the shared support inbox, which the per-IP cap does not protect
     * @param enabled          whether /support/connection-report answers at all. Off by default: the
     *                         reports are one operator's support channel, so a self-hosted server
     *                         serves 404 unless it opts in
     */
    public record Report(
            @DefaultValue("262144") int maxBytes,
            @DefaultValue("16") int maxConcurrent,
            @DefaultValue("5") int maxPerIpPerHour,
            @DefaultValue("200") int maxPerHour,
            @DefaultValue("20") int maxEmailsPerHour,
            @DefaultValue("false") boolean enabled) {}

    public boolean hasInbox() {
        return inbox != null && !inbox.isBlank();
    }
}
