package com.streamvessel.be.zoom;

import java.time.ZoneId;

/**
 * One Zoom user an archive run lists.
 *
 * @param id the user's Zoom id, recorded on each archive item; a personal connection still lists as {@code me}
 */
public record ZoomArchiveUser(String id, String email, ZoneId zone) {}
