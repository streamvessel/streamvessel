package com.streamvessel.be.controller;

/**
 * A public endpoint under /support served by a {@link PublicSupportController}, contributed as a
 * bean: the connection report's in {@code AppConfiguration}, or a module's own. The login chain
 * lets anyone POST to each one without a session or a CSRF token.
 *
 * @param path the context-relative path, without /be
 */
public record AnonymousSupportEndpoint(String path) {}
