package com.streamvessel.be.webex.api;

import java.util.List;

/** One page of {@code /recordings}; {@code next} is Webex's next-page link, or null. */
public record WebexRecordingPage(List<WebexRecording> recordings, String next) {}
