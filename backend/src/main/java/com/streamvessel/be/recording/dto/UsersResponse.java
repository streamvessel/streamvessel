package com.streamvessel.be.recording.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.util.List;

public record UsersResponse(
        List<RecordingUserDto> users,
        @JsonInclude(JsonInclude.Include.NON_NULL) String nextPageToken) {}
