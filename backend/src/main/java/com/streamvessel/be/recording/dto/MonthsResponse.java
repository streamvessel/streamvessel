package com.streamvessel.be.recording.dto;

import java.util.List;

/** Only months with recordings, newest first. */
public record MonthsResponse(List<Month> months) {

    public record Month(int month, long count) {}
}
