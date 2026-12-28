package com.streamvessel.be.security.otp;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * @param ttlSeconds                  lifetime of a challenge
 * @param maxAttempts                 guesses per challenge
 * @param maxRequestsPerEmailPerHour  caps outbound mail per address
 * @param maxRequestsPerIpPerHour     effectively a global cap where a proxy hides client IPs
 * @param maxFailuresPerEmailPerDay   the control that actually bounds blind guessing
 * @param maxResendsPerChallenge      bounds mail from one reused row, which row-counting cannot
 */
@ConfigurationProperties(prefix = "app.auth.otp")
public record OtpProperties(
        long ttlSeconds,
        short maxAttempts,
        int maxRequestsPerEmailPerHour,
        int maxRequestsPerIpPerHour,
        int maxFailuresPerEmailPerDay,
        int maxResendsPerChallenge) {}
