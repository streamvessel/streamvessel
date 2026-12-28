package com.streamvessel.be.recording.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.List;

public record MeetingsResponse(
        List<MeetingDto> meetings,
        @JsonInclude(JsonInclude.Include.NON_NULL) String nextPageToken) {}
