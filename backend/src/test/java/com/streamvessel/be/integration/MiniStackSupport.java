package com.streamvessel.be.integration;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.ministack.testcontainers.MiniStackContainer;

/**
 * A single MiniStack container shared across all integration tests in the JVM
 * (the Testcontainers "singleton container" pattern). Started once on first
 * class-load and reaped by Ryuk at JVM exit.
 *
 * This decouples {@link MiniStackTestConfiguration} from any specific test
 * class — previously the config reached into a {@code static} field on
 * {@code MiniStackS3IntegrationTest}, which made it impossible for a second
 * test to reuse the same S3 backend.
 */
public final class MiniStackSupport {

    public static final MiniStackContainer CONTAINER = new MiniStackContainer(pinnedVersion());

    static {
        CONTAINER.start();
    }

    private MiniStackSupport() {}

    /**
     * The image tag {@code compose.yaml} pins, so the tests run the MiniStack local dev runs and
     * one edit (or one Dependabot bump) moves both.
     */
    private static String pinnedVersion() {
        Path composeFile = Path.of("compose.yaml");
        String compose;
        try {
            compose = Files.readString(composeFile);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        Matcher image = Pattern.compile("^\\s*image:\\s*ministackorg/ministack:(\\S+)", Pattern.MULTILINE)
                .matcher(compose);
        if (!image.find() || !image.group(1).matches("\\d+(\\.\\d+)*")) {
            throw new IllegalStateException(
                    composeFile + " must pin ministackorg/ministack to a release such as 1.6.2, not a moving tag");
        }
        return image.group(1);
    }
}
