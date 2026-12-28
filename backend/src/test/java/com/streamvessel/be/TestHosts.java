package com.streamvessel.be;

/**
 * The web app's address in tests, named after its value. On the reserved .test domain, so no test
 * can reach a real host. {@code HTTPS_APP_STREAMVESSEL_TEST} is also {@code app.front-end.base-url}
 * in src/test/resources/application.properties, which a constant cannot feed: change both together.
 */
public final class TestHosts {

    public static final String APP_STREAMVESSEL_TEST = "app.streamvessel.test";
    public static final String HTTPS_APP_STREAMVESSEL_TEST = "https://app.streamvessel.test";

    private TestHosts() {}
}
