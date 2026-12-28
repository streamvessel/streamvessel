package com.streamvessel.be.zoom.api;

import java.util.List;

/** One page of {@code GET /users}; {@code nextPageToken} is null on the last. */
public record ZoomUserPage(List<ZoomUser> users, String nextPageToken) {}
