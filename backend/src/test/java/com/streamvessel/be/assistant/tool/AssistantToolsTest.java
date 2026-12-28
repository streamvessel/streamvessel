package com.streamvessel.be.assistant.tool;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.assistant.aiservice.ToolSpec;
import com.streamvessel.be.mcp.dto.McpObjectContent;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.aot.DisabledInAotMode;
import tools.jackson.databind.json.JsonMapper;

/** The catalogue built from the real MCP tool beans, in the shared test context. */
@SpringBootTest
@DisabledInAotMode
class AssistantToolsTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();

    @Autowired
    private AssistantTools tools;

    @Test
    void everyToolTheNoteNamesIsOfferedAndNoOther() {
        assertThat(tools.specs()).extracting(ToolSpec::name).containsExactlyInAnyOrderElementsOf(AssistantTools.NAMES);
    }

    @Test
    void linkAndUploadToolsAreLeftOut() {
        assertThat(tools.specs())
                .extracting(ToolSpec::name)
                .doesNotContain(
                        "create_download_link",
                        "create_download_links",
                        "create_upload_link",
                        "start_multipart_upload",
                        "presign_upload_parts",
                        "complete_multipart_upload",
                        "check_bucket_exposure",
                        "create_automation");
    }

    @Test
    void everySchemaIsClosedToUndeclaredArguments() {
        assertThat(tools.specs())
                .allSatisfy(spec -> assertThat(
                                spec.inputSchema().path("additionalProperties").asBoolean(true))
                        .as(spec.name())
                        .isFalse());
        ToolSpec delete = tools.specs().stream()
                .filter(spec -> spec.name().equals("delete_prefix"))
                .findFirst()
                .orElseThrow();
        assertThat(delete.inputSchema().path("properties").has("progressContext"))
                .isFalse();
    }

    @Test
    void anUndeclaredArgumentIsRefusedBeforeTheToolRuns() {
        ToolRun run = tools.run(
                new AssistantCaller(42L, false),
                "delete_prefix",
                JSON.readTree("{\"connectionId\":\"11111111-2222-3333-4444-555555555555\",\"bucket\":\"b\","
                        + "\"keyPrefix\":\"logs/\",\"dryRun\":true}"));

        assertThat(run.refused()).isTrue();
        assertThat(run.content()).isEqualTo("Unknown argument 'dryRun'.");
    }

    @Test
    void anUnknownToolIsRefusedInWords() {
        ToolRun run = tools.run(new AssistantCaller(42L, false), "create_download_link", JSON.readTree("{}"));

        assertThat(run.refused()).isTrue();
    }

    @Test
    void aReadThatWouldAnswerALinkAnswersWithoutIt() {
        Object filtered = AssistantTools.withoutLink(new McpObjectContent(
                "video.mp4",
                10L,
                "video/mp4",
                null,
                false,
                "https://bucket.example/video.mp4?X-Amz-Signature=x",
                "binary"));

        assertThat(filtered).isInstanceOfSatisfying(McpObjectContent.class, content -> {
            assertThat(content.downloadUrl()).isNull();
            assertThat(content.reason()).isEqualTo(AssistantTools.LINK_LEFT_OUT);
        });
    }

    private static final String ID = "11111111-2222-3333-4444-555555555555";

    /** The review's first bypass: a lenient "True" read as false by one side and true by the other. */
    @Test
    void anOverwriteThatIsNotAJsonBooleanIsRefused() {
        for (String overwrite : new String[] {"\"True\"", "\"TRUE\"", "\" true \"", "\"true\"", "1"}) {
            assertThat(tools.argumentRefusal(
                            "write_object",
                            JSON.readTree("{\"connectionId\":\"" + ID + "\",\"bucket\":\"b\",\"key\":\"k\","
                                    + "\"content\":\"x\",\"overwrite\":" + overwrite + "}")))
                    .as(overwrite)
                    .contains("Argument 'overwrite' must be a JSON boolean.");
        }
        assertThat(tools.argumentRefusal(
                        "write_object",
                        JSON.readTree("{\"connectionId\":\"" + ID + "\",\"bucket\":\"b\",\"key\":\"k\","
                                + "\"content\":\"x\",\"overwrite\":true}")))
                .isEmpty();
    }

    /** The second: a padded or base64 id the classifier could not read but the tool could. */
    @Test
    void aConnectionIdOutsideTheCanonicalFormIsRefused() {
        for (String id : new String[] {" " + ID + " ", "\\n" + ID, "PywaTgttTB6afxI0VniQqw=="}) {
            assertThat(tools.argumentRefusal(
                            "read_object",
                            JSON.readTree("{\"connectionId\":\"" + id + "\",\"bucket\":\"b\",\"key\":\"k\"}")))
                    .as(id)
                    .isPresent();
        }
    }

    @Test
    void nestedArgumentsAreHeldToTheirSchemaToo() {
        assertThat(tools.argumentRefusal(
                        "abort_unfinished_uploads",
                        JSON.readTree("{\"connectionId\":\"" + ID
                                + "\",\"bucket\":\"b\",\"uploads\":[{\"key\":1,\"uploadId\":\"u\"}]}")))
                .contains("Argument 'uploads[0].key' must be a JSON string.");
        assertThat(tools.argumentRefusal(
                        "delete_objects", JSON.readTree("{\"connectionId\":\"" + ID + "\",\"bucket\":\"b\"}")))
                .contains("Missing argument 'keys'.");
    }
}
