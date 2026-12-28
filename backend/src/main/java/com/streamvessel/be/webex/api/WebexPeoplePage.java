package com.streamvessel.be.webex.api;

import java.util.List;

/** One page of {@code /people}; {@code next} is Webex's next-page link, or null. */
public record WebexPeoplePage(List<WebexPerson> people, String next) {}
