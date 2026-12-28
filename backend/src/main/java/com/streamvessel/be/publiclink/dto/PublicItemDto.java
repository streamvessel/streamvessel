package com.streamvessel.be.publiclink.dto;

import java.time.Instant;

/** One row of a shared folder, keyed relative to the shared folder (a sub-folder ends in '/'). */
public record PublicItemDto(String path, boolean folder, Long size, Instant lastModified) {}
