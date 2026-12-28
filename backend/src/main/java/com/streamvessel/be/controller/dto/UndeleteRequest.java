package com.streamvessel.be.controller.dto;

import jakarta.validation.constraints.Size;
import java.util.List;

/**
 * Bring deleted files back: the files named in {@code keys}, or every deleted file under
 * {@code prefix}, one page per call. Give exactly one. With {@code prefix}, pass the previous
 * answer's {@code nextKeyMarker} until none comes back.
 */
public record UndeleteRequest(@Size(max = 1000) List<String> keys, String prefix, String keyMarker) {}
