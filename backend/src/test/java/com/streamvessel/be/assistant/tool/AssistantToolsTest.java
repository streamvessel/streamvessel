package com.streamvessel.be.assistant.tool;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.assistant.aiservice.ToolSpec;
import com.streamvessel.be.mcp.tool.McpMultipartTools;
import com.streamvessel.be.mcp.tool.McpMutationTools;
import java.lang.reflect.Method;
import java.util.Set;
import java.util.TreeSet;
import org.junit.jupiter.api.Test;
import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.ai.mcp.annotation.method.tool.utils.McpJsonSchemaGenerator;
import org.springframework.aop.support.AopUtils;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.ApplicationContext;
import org.springframework.test.context.aot.DisabledInAotMode;
import tools.jackson.databind.json.JsonMapper;

/** The catalogue built from the real MCP tool beans, in the shared test context. */
@SpringBootTest
@DisabledInAotMode
class AssistantToolsTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();

    @Autowired
    private AssistantTools tools;

    @Autowired
    private ApplicationContext context;

    @Test
    void everyToolTheNoteNamesIsOfferedAndNoOther() {
        assertThat(tools.specs()).extracting(ToolSpec::name).containsExactlyInAnyOrderElementsOf(AssistantTools.NAMES);
    }

    @Test
    void linkAndExposureToolsAreOfferedAndUploadToolsAreNot() {
        assertThat(tools.specs())
                .extracting(ToolSpec::name)
                .contains("create_download_link", "create_download_links", "check_bucket_exposure")
                .doesNotContain(
                        "create_upload_link",
                        "start_multipart_upload",
                        "presign_upload_parts",
                        "complete_multipart_upload",
                        "measure_bucket");
    }

    /** Every MCP tool name, offered or not, from the tool beans themselves. */
    private Set<String> everyMcpTool() {
        Set<String> names = new TreeSet<>();
        for (Object bean : context.getBeansOfType(Object.class).values()) {
            for (Method method : AopUtils.getTargetClass(bean).getMethods()) {
                McpTool tool = method.getAnnotation(McpTool.class);
                if (tool != null) {
                    names.add(tool.name());
                }
            }
        }
        return names;
    }

    @Test
    void noTextTheModelIsGivenNamesAToolItIsNotOffered() {
        Set<String> leftOut = new TreeSet<>(everyMcpTool());
        leftOut.removeAll(AssistantTools.NAMES);
        assertThat(leftOut).contains("create_upload_link", "measure_bucket");
        for (ToolSpec spec : tools.specs()) {
            String text = spec.description() + spec.inputSchema();
            assertThat(leftOut).as(spec.name()).noneMatch(text::contains);
        }
    }

    @Test
    void setStorageClassDoesNotTellTheModelToAskInText() {
        ToolSpec spec = tools.specs().stream()
                .filter(offered -> offered.name().equals("set_storage_class"))
                .findFirst()
                .orElseThrow();

        assertThat(spec.description()).doesNotContain("tell the user").contains("the user is asked before it runs");
    }

    @Test
    void aRefusalThatPointsAtAnUploadLinkPointsAtTheFileBrowser() {
        ToolRun run = tools.run(
                new AssistantCaller(42L, false),
                "write_object",
                JSON.readTree("{\"connectionId\":\"" + ID + "\",\"bucket\":\"b\",\"key\":\"k\",\"content\":\""
                        + "x".repeat(300_000) + "\"}"));

        assertThat(run.refused()).isTrue();
        assertThat(run.content()).doesNotContain("create_upload_link").endsWith("upload it in the file browser.");
    }

    @Test
    void aBlankUploadIdIsExplainedWithAToolTheAssistantHas() {
        ToolRun run = tools.run(
                new AssistantCaller(42L, false),
                "abort_multipart_upload",
                JSON.readTree("{\"connectionId\":\"" + ID + "\",\"bucket\":\"b\",\"key\":\"k\",\"uploadId\":\" \"}"));

        assertThat(run.refused()).isTrue();
        assertThat(run.content()).startsWith("Give the uploadId list_multipart_uploads returned: ");
    }

    /** The MCP text of the offered tools as MCP clients get it: descriptions and input schemas. */
    private String offeredMcpText() {
        StringBuilder text = new StringBuilder();
        for (Object bean : context.getBeansOfType(Object.class).values()) {
            for (Method method : AopUtils.getTargetClass(bean).getMethods()) {
                McpTool tool = method.getAnnotation(McpTool.class);
                if (tool != null && AssistantTools.NAMES.contains(tool.name())) {
                    text.append(tool.description())
                            .append(McpJsonSchemaGenerator.generateForMethodInput(method))
                            .append('\n');
                }
            }
        }
        return text.toString();
    }

    /** Refusals and results are reworded from the MCP classes' own constants; the rest must still be found. */
    @Test
    void everyRewordedSentenceIsStillFoundInTheMcpText() {
        String offered = offeredMcpText();
        Set<String> fromConstants = Set.of(
                McpMutationTools.TOO_LARGE_REMEDY,
                McpMultipartTools.UNFINISHED_REMEDY,
                McpMultipartTools.UPLOAD_ID_REFUSAL);
        assertThat(AssistantTools.REWORDED.keySet())
                .filteredOn(sentence -> !fromConstants.contains(sentence))
                .hasSize(3)
                .allSatisfy(sentence -> assertThat(offered).as(sentence).contains(sentence));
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
