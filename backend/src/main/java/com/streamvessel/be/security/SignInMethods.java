package com.streamvessel.be.security;

/**
 * Which ways of signing in this server accepts: Google and GitHub when their OAuth2 registrations
 * are configured, email when {@code app.auth.email-login.enabled} is on.
 */
public record SignInMethods(boolean google, boolean github, boolean email) {}
