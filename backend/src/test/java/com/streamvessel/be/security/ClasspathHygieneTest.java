package com.streamvessel.be.security;

import static org.junit.jupiter.api.Assertions.assertThrows;

import org.junit.jupiter.api.Test;

/**
 * Keeps heavy client stacks off the small instance. A gRPC client loaded about 4,600 classes at
 * start-up (35 MB of metaspace and symbols, permanently). The test classpath is a superset of the
 * runtime classpath, so a dependency bump that brings one of these in fails the build here.
 */
class ClasspathHygieneTest {

    @Test
    void grpcStackIsAbsent() {
        assertAbsent("io.grpc.Channel");
        assertAbsent("com.google.protobuf.Message");
        assertAbsent("org.conscrypt.Conscrypt");
        assertAbsent("io.grpc.netty.shaded.io.netty.channel.Channel");
    }

    /**
     * google-auth-library brings google-http-client, which needs io.grpc.Context through
     * OpenCensus, and guava.
     */
    @Test
    void googleClientLibrariesAreAbsent() {
        assertAbsent("com.google.auth.oauth2.GoogleCredentials");
        assertAbsent("com.google.api.client.http.HttpTransport");
        assertAbsent("com.google.common.collect.ImmutableList");
    }

    /**
     * The AWS SDK's default HTTP lookup prefers Apache 5 when it is present, which would move every
     * client built without an explicit httpClient off the Apache 4 stack the S3 path uses.
     * build.gradle excludes it.
     */
    @Test
    void awsSdkApache5ClientIsAbsent() {
        assertAbsent(
                "software.amazon.awssdk.http.apache5.Apache5HttpClient",
                "see the apache5-client exclude in build.gradle before re-adding it");
    }

    private static void assertAbsent(String className) {
        assertAbsent(className, "it costs too much memory; see this class's javadoc");
    }

    private static void assertAbsent(String className, String why) {
        assertThrows(
                ClassNotFoundException.class,
                () -> Class.forName(className),
                className + " is back on the classpath — " + why);
    }
}
