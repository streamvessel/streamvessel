package com.streamvessel.be.mcp.tool;

import static org.assertj.core.api.Assertions.assertThat;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.lang.reflect.ParameterizedType;
import java.lang.reflect.RecordComponent;
import java.lang.reflect.Type;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.springframework.ai.mcp.annotation.McpTool;
import org.springframework.context.annotation.ClassPathScanningCandidateComponentProvider;
import org.springframework.core.type.filter.AnnotationTypeFilter;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.stereotype.Component;

/**
 * Spring AI serializes whatever a tool returns, so a tool returning {@code S3ConnectionEntity}
 * would hand a user's accessKey, secretKey and salt to the model. This walks the whole return-type
 * graph of every discovered tool rather than naming known types, so a tool added later is covered
 * without editing this test. It also pins the tool annotations, which nothing else asserts.
 *
 * <p><strong>Known blind spots, deliberately left open.</strong> A component named outside
 * {@link #CREDENTIAL_NAMES} (accessKeyId, apiToken, privateKey all pass); a tool class outside
 * {@link #TOOL_PACKAGE}; an <em>inherited</em> {@code @McpTool} method; and a DTO record that
 * merely <em>contains</em> a JDK container alongside app-owned fields, whose contents nothing here
 * constrains ({@code McpObjectMetadata.userMetadata}).
 */
class McpToolReturnTypeTest {

    private static final String TOOL_PACKAGE = "com.streamvessel.be.mcp.tool";
    private static final String DTO_PACKAGE = "com.streamvessel.be.mcp.dto";
    private static final String APP_PACKAGE = "com.streamvessel.be";
    private static final Set<String> CREDENTIAL_NAMES =
            Set.of("accesskey", "secretkey", "salt", "password", "secret", "credentials", "headervalue");

    /**
     * Fields that hand the user's credential for their own target to the agent on purpose, as the
     * web app's reveal does. Named by tool, record and field, so any other credential field fails.
     */
    private static final Set<String> TARGET_CREDENTIAL_FIELDS = Set.of(
            "create_automation:McpCreatedAutomation.secret",
            "reveal_automation_secret:McpAutomationSecret.secret",
            "rotate_automation_secret:McpAutomationSecret.secret",
            "reveal_automation_header:McpAutomationHeader.headerValue");

    /**
     * A tool returning a bare JDK container has an <em>empty</em> app-owned type graph, so both
     * walks below pass vacuously. Naming such a tool here makes that a review decision rather than
     * a default.
     */
    private static final Set<String> TOOLS_RETURNING_UNINSPECTABLE_JDK_VALUES =
            // abort_multipart_upload answers a sentence, like delete_object: there is nothing to
            // report but that the upload is gone, and no field that could carry a credential.
            // The three automation tools below answer a sentence for the same reason: the service
            // returns nothing.
            Set.of(
                    "list_buckets",
                    "delete_object",
                    "abort_multipart_upload",
                    "delete_automation",
                    "set_automation_secret",
                    "remove_automation_header");

    @Test
    void everyToolReturnsOnlyMcpDtosAndJdkTypes() {
        List<Method> tools = toolMethods();
        assertThat(tools)
                .as("no @McpTool methods found — the scan is broken, not the code")
                .isNotEmpty();

        for (Method tool : tools) {
            for (Class<?> type : returnTypeGraph(tool)) {
                assertThat(type.getPackageName())
                        .as(
                                "%s.%s returns %s, which is outside the MCP DTO package",
                                tool.getDeclaringClass().getSimpleName(), tool.getName(), type.getName())
                        .isEqualTo(DTO_PACKAGE);
            }
        }
    }

    @Test
    void noToolReturnTypeCarriesACredentialField() {
        for (Method tool : toolMethods()) {
            for (Class<?> type : returnTypeGraph(tool)) {
                assertThat(componentNames(type))
                        .as(
                                "%s.%s returns %s",
                                tool.getDeclaringClass().getSimpleName(), tool.getName(), type.getSimpleName())
                        .filteredOn(name -> !TARGET_CREDENTIAL_FIELDS.contains(
                                tool.getAnnotation(McpTool.class).name() + ":" + type.getSimpleName() + "." + name))
                        .noneMatch(name -> CREDENTIAL_NAMES.contains(name.toLowerCase()));
            }
        }
    }

    @Test
    void aToolReturningAnUninspectableJdkContainerIsNamedExplicitly() {
        for (Method tool : toolMethods()) {
            String name = tool.getAnnotation(McpTool.class).name();
            if (TOOLS_RETURNING_UNINSPECTABLE_JDK_VALUES.contains(name)) {
                continue;
            }
            assertThat(returnTypeGraph(tool))
                    .as(
                            "%s returns only JDK types, so the credential walk cannot see inside it. "
                                    + "Wrap it in an mcp.dto record, or add it to "
                                    + "TOOLS_RETURNING_UNINSPECTABLE_JDK_VALUES once you have read what it "
                                    + "actually serializes",
                            name)
                    .isNotEmpty();
        }
    }

    /**
     * {@code destructiveHint} defaults to <em>true</em> and {@code readOnlyHint} to <em>false</em>,
     * so an unset hint is inherited rather than decided. Pinning one expected pair per tool name is
     * what forces the decision.
     *
     * <p>It cannot check that the decision was <em>right</em> — {@code copy_object} shipped as
     * {@code destructiveHint=false} and this test happily pinned it. That guard is behavioural:
     * every {@code destructive=false} entry needs a case proving the tool cannot replace data.
     */
    /**
     * The same boundary, on the way in. A tool taking a service or controller type as a parameter
     * would make the published input schema a function of an internal one — add a field there and
     * the model is silently told to send it. The return walk below never sees a parameter.
     */
    @Test
    void everyToolTakesOnlyMcpDtosAndJdkTypes() {
        for (Method tool : toolMethods()) {
            for (Type parameter : tool.getGenericParameterTypes()) {
                Set<Class<?>> owned = new LinkedHashSet<>();
                collect(parameter, owned);
                assertThat(owned)
                        .as(
                                "%s takes an application type that is not an mcp.dto record",
                                tool.getAnnotation(McpTool.class).name())
                        .allSatisfy(type -> assertThat(type.getPackageName()).isEqualTo("com.streamvessel.be.mcp.dto"));
            }
        }
    }

    /** See mcp-server.md, Rules that are load-bearing: the title belongs in the annotations only. */
    @Test
    void everyToolCarriesItsTitleInTheAnnotationsOnly() {
        for (Method tool : toolMethods()) {
            McpTool annotation = tool.getAnnotation(McpTool.class);
            String name = annotation.name();
            assertThat(annotation.annotations().title())
                    .as("%s: a title is what a client renders instead of the tool name", name)
                    .isNotBlank();
            assertThat(annotation.title())
                    .as("%s: a second title in @McpTool could drift from the one the directory reads", name)
                    .isEmpty();
        }
    }

    @Test
    void everyToolDeclaresItsReadOnlyAndDestructiveHintsExplicitly() {
        List<Method> tools = toolMethods();
        Set<String> seen = new LinkedHashSet<>();

        for (Method tool : tools) {
            McpTool annotation = tool.getAnnotation(McpTool.class);
            String name = annotation.name();
            seen.add(name);

            ToolHints expected = EXPECTED_HINTS.get(name);
            assertThat(expected)
                    .as(
                            "%s has no entry in EXPECTED_HINTS — a newly added tool must have its "
                                    + "readOnlyHint/destructiveHint pair consciously decided, not defaulted",
                            name)
                    .isNotNull();

            McpTool.McpAnnotations hints = annotation.annotations();
            assertThat(hints.readOnlyHint()).as("%s: readOnlyHint", name).isEqualTo(expected.readOnly());
            assertThat(hints.destructiveHint()).as("%s: destructiveHint", name).isEqualTo(expected.destructive());
            assertThat(hints.idempotentHint()).as("%s: idempotentHint", name).isEqualTo(expected.idempotent());
            // Not in the table: the storage tools reach one configured storage account, never an
            // open-ended world, and the annotation defaults to true. Only OPEN_WORLD_TOOLS differ.
            assertThat(hints.openWorldHint()).as("%s: openWorldHint", name).isEqualTo(OPEN_WORLD_TOOLS.contains(name));
        }

        assertThat(seen)
                .as("EXPECTED_HINTS names a tool that no longer exists — remove the stale entry")
                .isEqualTo(EXPECTED_HINTS.keySet());
    }

    private record ToolHints(boolean readOnly, boolean destructive, boolean idempotent) {}

    /**
     * The tools that send the user's file details to an address outside this server, or arrange
     * for them to be sent, so a client that asks before open-world calls asks here.
     */
    private static final Set<String> OPEN_WORLD_TOOLS =
            Set.of("create_automation", "update_automation", "test_automation");

    /**
     * One entry per {@code @McpTool} name, curated rather than derived, so adding a tool forces a
     * human to answer "is this a read, can it destroy data, is a repeat call free".
     *
     * <p>Only the two key-addressed deletes earn {@code idempotentHint}: {@code delete_prefix}
     * leaves objects behind on a truncated run, so an identical repeat deletes the next batch.
     */
    private static final Map<String, ToolHints> EXPECTED_HINTS = Map.ofEntries(
            Map.entry("list_connections", new ToolHints(true, false, false)),
            Map.entry("list_buckets", new ToolHints(true, false, false)),
            Map.entry("list_objects", new ToolHints(true, false, false)),
            Map.entry("find_objects", new ToolHints(true, false, false)),
            Map.entry("stat_prefix", new ToolHints(true, false, false)),
            Map.entry("get_object_metadata", new ToolHints(true, false, false)),
            Map.entry("read_object", new ToolHints(true, false, false)),
            Map.entry("create_download_link", new ToolHints(true, false, false)),
            Map.entry("create_download_links", new ToolHints(true, false, false)),
            Map.entry("write_object", new ToolHints(false, true, false)),
            Map.entry("create_upload_link", new ToolHints(false, true, false)),
            Map.entry("set_object_metadata", new ToolHints(false, true, false)),
            Map.entry("get_storage_class", new ToolHints(true, false, false)),
            // Destructive: a class with a minimum storage duration bills for it even if moved back.
            Map.entry("set_storage_class", new ToolHints(false, true, false)),
            Map.entry("copy_object", new ToolHints(false, true, false)),
            Map.entry("move_object", new ToolHints(false, true, false)),
            Map.entry("delete_object", new ToolHints(false, true, true)),
            Map.entry("delete_objects", new ToolHints(false, true, true)),
            Map.entry("copy_prefix", new ToolHints(false, true, false)),
            Map.entry("move_prefix", new ToolHints(false, true, false)),
            Map.entry("delete_prefix", new ToolHints(false, true, false)),
            // Both repeatable: asking for the same part URLs again costs a call, and aborting an
            // upload that is already gone is the state the caller wanted.
            Map.entry("start_multipart_upload", new ToolHints(false, true, false)),
            Map.entry("presign_upload_parts", new ToolHints(false, true, true)),
            Map.entry("complete_multipart_upload", new ToolHints(false, true, false)),
            Map.entry("abort_multipart_upload", new ToolHints(false, true, true)),
            Map.entry("list_multipart_uploads", new ToolHints(true, false, false)),
            // Not repeatable: a second call with the same ids reports them as failed, not aborted.
            Map.entry("abort_unfinished_uploads", new ToolHints(false, true, false)),
            // Hints copied from list_multipart_uploads (design spec §5): reads nothing Stream
            // Vessel owns, even though it does send an outbound request to the bucket's own host.
            Map.entry("check_bucket_exposure", new ToolHints(true, false, false)),
            // Not idempotent for the same reason list_multipart_uploads isn't: objects can be
            // added or removed between calls, so a repeat is not guaranteed to answer the same.
            Map.entry("measure_bucket", new ToolHints(true, false, false)),
            Map.entry("get_bucket_versioning", new ToolHints(true, false, true)),
            Map.entry("list_object_versions", new ToolHints(true, false, false)),
            Map.entry("read_object_version", new ToolHints(true, false, false)),
            Map.entry("create_version_download_link", new ToolHints(true, false, false)),
            Map.entry("get_object_version_metadata", new ToolHints(true, false, false)),
            // Destructive: on a suspended bucket the copy replaces the current file and keeps no copy of it.
            Map.entry("restore_object_version", new ToolHints(false, true, false)),
            // Not destructive: it only removes delete markers, and a file written since is left as it is.
            Map.entry("undelete_objects", new ToolHints(false, false, true)),
            Map.entry("delete_object_version", new ToolHints(false, true, false)),
            Map.entry("list_connection_activity", new ToolHints(true, false, true)),
            Map.entry("compare_objects", new ToolHints(true, false, true)),
            Map.entry("list_automations", new ToolHints(true, false, false)),
            Map.entry("get_automation", new ToolHints(true, false, false)),
            Map.entry("list_automation_deliveries", new ToolHints(true, false, false)),
            Map.entry("list_automation_activity", new ToolHints(true, false, false)),
            Map.entry("list_approved_addresses", new ToolHints(true, false, false)),
            Map.entry("create_automation", new ToolHints(false, false, false)),
            // Destructive: it can replace where the user's files go, which nothing restores.
            Map.entry("update_automation", new ToolHints(false, true, false)),
            // Both no-ops on an automation already in the state asked for.
            Map.entry("pause_automation", new ToolHints(false, false, true)),
            Map.entry("resume_automation", new ToolHints(false, false, true)),
            // Not idempotent: a second call answers not found.
            Map.entry("delete_automation", new ToolHints(false, true, false)),
            Map.entry("test_automation", new ToolHints(false, false, false)),
            // Not read-only: each reveal writes an activity row, and a client must not run it unasked.
            Map.entry("reveal_automation_secret", new ToolHints(false, false, false)),
            Map.entry("reveal_automation_header", new ToolHints(false, false, false)),
            // Destructive: the target's checks fail once the old value stops being sent.
            Map.entry("rotate_automation_secret", new ToolHints(false, true, false)),
            Map.entry("set_automation_secret", new ToolHints(false, true, true)),
            Map.entry("set_automation_header", new ToolHints(false, true, true)),
            Map.entry("remove_automation_header", new ToolHints(false, true, false)));

    /** Application-owned classes reachable from the method's return type, generics included. */
    private static Set<Class<?>> returnTypeGraph(Method tool) {
        Set<Class<?>> found = new LinkedHashSet<>();
        collect(tool.getGenericReturnType(), found);
        return found;
    }

    private static void collect(Type type, Set<Class<?>> found) {
        switch (type) {
            case ParameterizedType parameterized -> {
                collect(parameterized.getRawType(), found);
                Arrays.stream(parameterized.getActualTypeArguments()).forEach(arg -> collect(arg, found));
            }
            case Class<?> clazz
            when clazz.getName().startsWith(APP_PACKAGE) -> {
                if (found.add(clazz)) {
                    Arrays.stream(componentTypes(clazz)).forEach(component -> collect(component, found));
                }
            }
            default -> {
                // JDK types (String, List, UUID, Instant, Map, primitives) carry nothing of ours.
            }
        }
    }

    /** Fields, not just record components — a non-record DTO used to stop the walk dead. */
    private static Type[] componentTypes(Class<?> clazz) {
        return clazz.isRecord()
                ? Arrays.stream(clazz.getRecordComponents())
                        .map(RecordComponent::getGenericType)
                        .toArray(Type[]::new)
                : instanceFields(clazz).map(Field::getGenericType).toArray(Type[]::new);
    }

    private static List<String> componentNames(Class<?> clazz) {
        return clazz.isRecord()
                ? Arrays.stream(clazz.getRecordComponents())
                        .map(RecordComponent::getName)
                        .toList()
                : instanceFields(clazz).map(Field::getName).toList();
    }

    /** Synthetic fields (this$0, $jacocoData) and statics are not part of what gets serialized. */
    private static Stream<Field> instanceFields(Class<?> clazz) {
        return Arrays.stream(clazz.getDeclaredFields())
                .filter(field -> !field.isSynthetic() && !Modifier.isStatic(field.getModifiers()));
    }

    private static List<Method> toolMethods() {
        // The scanner evaluates @Conditional, so a feature-flagged tool class needs its flag on here
        // or every check in this class silently skips it.
        var scanner = new ClassPathScanningCandidateComponentProvider(
                false, new MockEnvironment().withProperty("app.automations.enabled", "true"));
        scanner.addIncludeFilter(new AnnotationTypeFilter(Component.class));
        List<Method> methods = new ArrayList<>();
        for (var candidate : scanner.findCandidateComponents(TOOL_PACKAGE)) {
            Class<?> toolClass = loadClass(candidate.getBeanClassName());
            Arrays.stream(toolClass.getDeclaredMethods())
                    .filter(m -> m.isAnnotationPresent(McpTool.class))
                    .forEach(methods::add);
        }
        return methods;
    }

    private static Class<?> loadClass(String name) {
        try {
            return Class.forName(name);
        } catch (ClassNotFoundException e) {
            throw new AssertionError(e);
        }
    }
}
