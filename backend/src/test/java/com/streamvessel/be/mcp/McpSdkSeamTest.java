package com.streamvessel.be.mcp;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;

/**
 * The invariant: <strong>in {@code src/main/java}, only the storage package, the client factory it
 * is built from, and the CloudWatch reader may name the AWS SDK</strong> — everything else reaches
 * storage through {@code StorageGateway} / {@code StoredObjectContent}. Re-adding the import
 * compiles and every other test stays green, so nothing else catches a leak.
 *
 * <p>All of main is scanned, not the {@code mcp} package alone: MCP wiring already lives outside it
 * ({@code SecurityConfig}). Test sources are scanned under {@code mcp} only, because the MCP e2e
 * tests legitimately drive a real S3 client to seed their fixtures.
 *
 * <p>Source text rather than bytecode, so an import that is merely written down — javac drops
 * unused ones — fails here too, as does a fully-qualified name with no import at all.
 */
class McpSdkSeamTest {

    private static final String SDK_PACKAGE = "software.amazon";
    private static final Path MAIN_ROOT = Path.of("src/main/java");
    private static final Path MCP_TEST_ROOT = Path.of("src/test/java/com/streamvessel/be/mcp");
    /** The gateway implementation, the client factory behind it, its STS half ({@code RoleSessionOpener}),
     *  the session keys any trade renews ({@code RenewingSession}), the federated key trade and its per-user
     *  cache ({@code TradedKeys}, {@code FederatedKeys}, behind {@code FederatedKeySource}) and the CloudWatch reader: the SDK's only owners. {@code BucketMetricsService} sits beside {@code S3ClientProvider} rather than under
     *  {@code storage/} because it is not a {@code StorageGateway} operation — S3 and its
     *  S3-compatible peers all speak that gateway; CloudWatch is AWS-only and answers a different
     *  question (Amazon's own published figure, not an object listing), so it gets its own direct,
     *  connection-specific integration the same way region probing and addressing do. {@code RustFsLookup}
     *  signs RustFS admin calls with bridge mode's lookup key: no connection and no object, so no
     *  gateway operation either. {@code ConsoleAccountLookup} signs one such admin call with the
     *  console session a user signs in with, for the same reason. */
    private static final List<String> SDK_OWNERS = List.of(
            "src/main/java/com/streamvessel/be/service/storage/",
            "src/main/java/com/streamvessel/be/service/S3ClientProvider.java",
            "src/main/java/com/streamvessel/be/service/RoleSessionOpener.java",
            "src/main/java/com/streamvessel/be/service/RenewingSession.java",
            "src/main/java/com/streamvessel/be/service/FederatedKeySource.java",
            "src/main/java/com/streamvessel/be/service/BucketMetricsService.java");

    /** The Enterprise code's sources, which a build may leave out, and its SDK owners. */
    private static final Path ENTERPRISE_MAIN_ROOT = Path.of("ee/src/main/java");

    private static final List<String> ENTERPRISE_SDK_OWNERS = List.of(
            "ee/src/main/java/com/streamvessel/be/ee/service/TradedKeys.java",
            "ee/src/main/java/com/streamvessel/be/ee/service/FederatedKeys.java",
            "ee/src/main/java/com/streamvessel/be/ee/provider/rustfs/lookup/RustFsLookup.java",
            "ee/src/main/java/com/streamvessel/be/ee/provider/rustfs/pickup/ConsoleAccountLookup.java");
    /** This file names the package it forbids, so it is the one source allowed to mention it. */
    private static final String SELF = "McpSdkSeamTest.java";

    @Test
    void onlyTheStoragePackageAndItsClientFactoryReferenceTheAwsSdkInMain() throws IOException {
        List<String> owners = sdkOwners();
        for (Path source : mainSources()) {
            if (owners.stream().anyMatch(owner -> relative(source).startsWith(owner))) {
                continue;
            }
            assertThat(Files.readString(source))
                    .as(
                            "%s reaches into the AWS SDK. Storage detail belongs behind the gateway, "
                                    + "not in an MCP tool — add an owner above only after deciding it is one",
                            source)
                    .doesNotContain(SDK_PACKAGE);
        }
    }

    @Test
    void noMcpTestSourceReferencesTheAwsSdk() throws IOException {
        for (Path source : javaSources(MCP_TEST_ROOT)) {
            assertThat(Files.readString(source))
                    .as(
                            "%s reaches into the AWS SDK, so an MCP test could pin a shape the MCP code "
                                    + "is not allowed to have",
                            source)
                    .doesNotContain(SDK_PACKAGE);
        }
    }

    /** An allowlist entry that no longer matches anything hides a move rather than reporting it. */
    @Test
    void everySdkOwnerStillExistsAndStillOwnsTheSdk() throws IOException {
        List<Path> sources = mainSources();
        for (String owner : sdkOwners()) {
            assertThat(sources)
                    .filteredOn(source -> relative(source).startsWith(owner))
                    .as("%s names no source that uses the SDK — it moved, and the allowlist did not", owner)
                    .isNotEmpty()
                    .anySatisfy(source -> assertThat(Files.readString(source)).contains(SDK_PACKAGE));
        }
    }

    private static List<String> sdkOwners() {
        return Files.isDirectory(ENTERPRISE_MAIN_ROOT)
                ? Stream.concat(SDK_OWNERS.stream(), ENTERPRISE_SDK_OWNERS.stream())
                        .toList()
                : SDK_OWNERS;
    }

    private static List<Path> mainSources() throws IOException {
        return Files.isDirectory(ENTERPRISE_MAIN_ROOT)
                ? Stream.concat(javaSources(MAIN_ROOT).stream(), javaSources(ENTERPRISE_MAIN_ROOT).stream())
                        .toList()
                : javaSources(MAIN_ROOT);
    }

    private static List<Path> javaSources(Path root) throws IOException {
        assertThat(root)
                .as("sources must be readable at %s — a scan over nothing proves nothing", root.toAbsolutePath())
                .isDirectory();
        try (Stream<Path> paths = Files.walk(root)) {
            List<Path> sources = paths.filter(Files::isRegularFile)
                    .filter(path -> path.getFileName().toString().endsWith(".java"))
                    .filter(path -> !path.getFileName().toString().equals(SELF))
                    .toList();
            assertThat(sources).as("no .java files under %s", root).isNotEmpty();
            return sources;
        }
    }

    private static String relative(Path source) {
        return source.toString().replace(File.separatorChar, '/');
    }
}
