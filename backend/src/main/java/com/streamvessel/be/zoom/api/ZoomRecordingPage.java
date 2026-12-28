package com.streamvessel.be.zoom.api;

import java.util.List;

/** One page of {@code GET /users/{id}/recordings}; {@code nextPageToken} is null on the last. */
public record ZoomRecordingPage(List<ZoomMeeting> meetings, String nextPageToken, long totalRecords) {}
