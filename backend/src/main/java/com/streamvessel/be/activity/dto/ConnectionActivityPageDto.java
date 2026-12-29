package com.streamvessel.be.activity.dto;

import java.util.List;

/** One page of a connection's activity, newest first; {@code nextBefore} is null on the last page. */
public record ConnectionActivityPageDto(List<ConnectionActivityEntryDto> entries, Long nextBefore) {}
