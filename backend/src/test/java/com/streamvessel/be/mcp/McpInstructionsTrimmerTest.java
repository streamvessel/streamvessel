package com.streamvessel.be.mcp;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.feature.FeatureSwitch;
import java.util.List;
import java.util.Properties;
import org.junit.jupiter.api.Test;
import org.springframework.ai.mcp.server.common.autoconfigure.properties.McpServerProperties;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.support.PropertiesLoaderUtils;
import org.springframework.mock.env.MockEnvironment;

/** A client is never told about a tool a switch has left out. */
class McpInstructionsTrimmerTest {

    private static final String INSTRUCTIONS = "Start with list_connections: it names every connection."
            + " check_bucket_exposure probes one bucket. measure_bucket counts one chunk."
            + " Automations (list_automations and the rest) watch a folder.";

    private static String instructionsWith(MockEnvironment environment) {
        var processor = new McpInstructionsTrimmer();
        processor.setEnvironment(environment);
        var properties = new McpServerProperties();
        properties.setInstructions(INSTRUCTIONS);
        processor.postProcessBeforeInitialization(properties, "mcpServerProperties");
        return properties.getInstructions();
    }

    @Test
    void everySwitchOnKeepsEverySentence() {
        assertThat(instructionsWith(new MockEnvironment().withProperty("app.automations.enabled", "yes")))
                .isEqualTo(INSTRUCTIONS);
    }

    @Test
    void maintenanceOffDropsTheSentencesAboutItsTools() {
        assertThat(instructionsWith(new MockEnvironment()
                        .withProperty(FeatureSwitch.MAINTENANCE.property(), "off")
                        .withProperty("app.automations.enabled", "true")))
                .isEqualTo("Start with list_connections: it names every connection."
                        + " Automations (list_automations and the rest) watch a folder.");
    }

    @Test
    void automationsUnsetDropsTheirSentence() {
        assertThat(instructionsWith(new MockEnvironment()))
                .isEqualTo("Start with list_connections: it names every connection."
                        + " check_bucket_exposure probes one bucket. measure_bucket counts one chunk.");
    }

    @Test
    void aToolNameMatchesOnlyAsAWholeWord() {
        assertThat(McpInstructionsTrimmer.withoutSentencesNaming(
                        "Use measure_buckets here. Then stop.", List.of("measure_bucket")))
                .isEqualTo("Use measure_buckets here. Then stop.");
    }

    // The shipped instructions, read from src/main/resources: the test tier's own
    // application.properties shadows the main one on the classpath.
    @Test
    void theShippedInstructionsLoseExactlyTheSentencesAboutSwitchedOffTools() throws Exception {
        Properties shipped = PropertiesLoaderUtils.loadProperties(
                new FileSystemResource("src/main/resources/application.properties"));
        String instructions = shipped.getProperty("spring.ai.mcp.server.instructions");

        String trimmed = McpInstructionsTrimmer.withoutSentencesNaming(
                instructions, List.of("check_bucket_exposure", "measure_bucket", "list_automations"));

        assertThat(trimmed)
                .doesNotContain("check_bucket_exposure", "measure_bucket", "list_automations")
                .contains("list_connections", "delete_prefix", "abort_unfinished_uploads");
        assertThat(instructions.length() - trimmed.length()).isBetween(400, 1000);
    }

    /** Version history has no switch of its own: with every switch off its tools are still served and still named. */
    @Test
    void everySwitchOffKeepsTheVersionToolsAndTheirPermissions() throws Exception {
        Properties shipped = PropertiesLoaderUtils.loadProperties(
                new FileSystemResource("src/main/resources/application.properties"));
        MockEnvironment everySwitchOff = new MockEnvironment();
        for (FeatureSwitch featureSwitch : FeatureSwitch.values()) {
            everySwitchOff.withProperty(featureSwitch.property(), "false");
        }
        var processor = new McpInstructionsTrimmer();
        processor.setEnvironment(everySwitchOff);
        var properties = new McpServerProperties();
        properties.setInstructions(shipped.getProperty("spring.ai.mcp.server.instructions"));
        processor.postProcessBeforeInitialization(properties, "mcpServerProperties");

        assertThat(properties.getInstructions())
                .contains(
                        "HISTORY to see old versions and deleted files",
                        "PURGE to delete versions forever",
                        "Call get_bucket_versioning first; on a versioned bucket deleted objects can be "
                                + "restored with undelete_objects.",
                        "list_object_versions",
                        "read_object_version",
                        "create_version_download_link",
                        "get_object_version_metadata",
                        "restore_object_version",
                        "delete_object_version",
                        "list_connection_activity",
                        "use compare_objects rather than reading both");
    }
}
