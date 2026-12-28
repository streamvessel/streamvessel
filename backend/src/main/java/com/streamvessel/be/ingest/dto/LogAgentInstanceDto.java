package com.streamvessel.be.ingest.dto;

import com.streamvessel.be.ingest.LogAgentInstance;
import java.time.Instant;

public record LogAgentInstanceDto(String name, Instant firstSeenAt, Instant lastSeenAt) {

    public static LogAgentInstanceDto from(LogAgentInstance instance) {
        return new LogAgentInstanceDto(instance.getName(), instance.getFirstSeenAt(), instance.getLastSeenAt());
    }
}
