package com.streamvessel.be.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * The 512MB instance survives on the JVM flags in the Dockerfile ENTRYPOINT: an A/B against the
 * prod image (512MB/1cpu cgroup, zero load) measured 334MB → 262MB idle RSS from the heap-shrink
 * and JIT flags below, and C1-only compilation removes the C2 arena bursts that can OOM-kill the
 * container under load. Nothing else exercises the Dockerfile, so this test reads it off disk —
 * deleting a flag fails the build instead of silently regressing prod memory.
 */
class DockerfileJvmFlagsTest {

    /** This folder's own, else the one a folder up, as in {@code build.gradle}. */
    private static final Path DOCKERFILE =
            Files.isRegularFile(Path.of("Dockerfile")) ? Path.of("Dockerfile") : Path.of("../Dockerfile");

    @Test
    void entrypointCarriesTheMemoryTuningFlags() throws IOException {
        String entrypoint = readEntrypoint();

        // SerialGC over G1 — G1's native bookkeeping outweighs its benefit at this heap size.
        assertThat(entrypoint).as("SerialGC keeps GC native overhead near zero").contains("-XX:+UseSerialGC");

        // Heap shrink: live set idles at ~40MB; without these SerialGC hoards ~55MB of free heap.
        assertThat(entrypoint)
                .as("small initial heap so committed tracks the live set")
                .contains("-Xms32m");
        assertThat(entrypoint)
                .as("explicit ceiling (the former 25%-of-RAM default, pinned)")
                .contains("-Xmx128m");
        assertThat(entrypoint).as("aggressive shrink threshold").contains("-XX:MinHeapFreeRatio=10");
        assertThat(entrypoint).as("aggressive shrink threshold").contains("-XX:MaxHeapFreeRatio=30");

        // C1-only: smaller code cache, no C2 compiler arena spikes, and faster boot on 1 vCPU.
        assertThat(entrypoint).as("C1-only JIT").contains("-XX:TieredStopAtLevel=1");

        // JDK 25 product flag: smaller object headers; A/B measured ~-14MB idle, grows with live set.
        assertThat(entrypoint).as("compact object headers").contains("-XX:+UseCompactObjectHeaders");

        // Returns freed glibc malloc memory to the OS (JDK 21+).
        assertThat(entrypoint).as("periodic native-heap trim").contains("-XX:TrimNativeHeapInterval=30000");

        // Caps that turn silent container OOM-kills into diagnosable JVM errors.
        assertThat(entrypoint).as("metaspace cap").contains("-XX:MaxMetaspaceSize=192m");
        assertThat(entrypoint).as("code cache cap").contains("-XX:ReservedCodeCacheSize=64m");
        assertThat(entrypoint).as("carrier/platform thread stacks").contains("-Xss512k");

        // A heap OOM left the app half-alive behind 504s; exit so the platform restarts it.
        assertThat(entrypoint).as("exit on heap OOM").contains("-XX:+ExitOnOutOfMemoryError");
        assertThat(entrypoint).as("heap dump on OOM").contains("-XX:+HeapDumpOnOutOfMemoryError");
        assertThat(entrypoint).as("heap dump to the writable tmpdir").contains("-XX:HeapDumpPath=/tmp");
    }

    /**
     * The JVM silently drops the AOT cache when training and production flags disagree on
     * GC/heap/header-sensitive options — no error, just a boot that is quietly 2x slower, which
     * nothing else in the build or the probes would ever surface. Every future flag edit must
     * touch the ENTRYPOINT and the training RUN together; this makes forgetting one a build
     * failure.
     */
    @Test
    void aotTrainingRunUsesTheSameJvmFlagsAsTheEntrypoint() throws IOException {
        String entrypoint = readEntrypoint();
        assertThat(entrypoint).as("AOT cache from the training run").contains("-XX:AOTCache=");
        String training = readInstructionContaining("-XX:AOTCacheOutput=");

        for (String flag : entrypoint.split("[\",\s]+")) {
            if ((flag.startsWith("-XX:") && !flag.startsWith("-XX:AOTCache"))
                    || flag.startsWith("-Xm")
                    || flag.startsWith("-Xss")) {
                assertThat(training)
                        .as("training run must carry %s or the JVM silently ignores the cache", flag)
                        .contains(flag);
            }
        }
    }

    private static String readEntrypoint() throws IOException {
        return readInstruction(line -> line.stripLeading().startsWith("ENTRYPOINT"), "an ENTRYPOINT");
    }

    private static String readInstructionContaining(String marker) throws IOException {
        return readInstruction(line -> line.contains(marker), "an instruction containing " + marker);
    }

    /** The first matching Dockerfile instruction, with backslash line-continuations joined. */
    private static String readInstruction(java.util.function.Predicate<String> start, String what) throws IOException {
        assertThat(DOCKERFILE)
                .as("Dockerfile must be readable at %s", DOCKERFILE.toAbsolutePath())
                .isRegularFile();
        List<String> lines = Files.readAllLines(DOCKERFILE);
        StringBuilder instruction = new StringBuilder();
        boolean joining = false;
        for (String line : lines) {
            if (!joining && !start.test(line)) {
                continue;
            }
            joining = line.stripTrailing().endsWith("\\");
            instruction.append(line, 0, joining ? line.lastIndexOf('\\') : line.length());
            if (!joining) {
                break;
            }
        }
        assertThat(instruction).as("Dockerfile must declare %s", what).isNotEmpty();
        return instruction.toString();
    }
}
