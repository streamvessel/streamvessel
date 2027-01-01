package com.streamvessel.be.assistant.run;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.streamvessel.be.assistant.aiservice.ToolCall;
import com.streamvessel.be.assistant.tool.AssistantCaller;
import com.streamvessel.be.assistant.tool.AssistantTools;
import com.streamvessel.be.assistant.tool.ToolRun;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

/** What the inspector reads about a change before its card: here, a destination the tool would refuse. */
class ChangeInspectorTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final UUID CONNECTION = UUID.fromString("11111111-1111-1111-1111-111111111111");

    private final AssistantTools tools = mock(AssistantTools.class);
    private final ChangeInspector inspector = new ChangeInspector(tools);

    @BeforeEach
    void setUp() {
        when(tools.run(any(), any(), any())).thenReturn(new ToolRun("Refused.", true));
    }

    private ClassifiedCall classified(String tool, String arguments) {
        ToolCall call =
                new ToolCall("c1", tool, JSON.readTree("{\"connectionId\":\"" + CONNECTION + "\"," + arguments + "}"));
        return ChangeClassifier.classify(call);
    }

    private static final String COPY_PHOTOS =
            "\"sourceBucket\":\"photos\",\"sourcePrefix\":\"photos/\",\"destinationBucket\":\"archive\","
                    + "\"destinationPrefix\":\"photos/\"";

    @Test
    void aFolderWithAFileIsOccupiedButItsOwnMarkerIsNot() {
        when(tools.run(any(), eq("list_objects"), any()))
                .thenReturn(new ToolRun("{\"objects\":[{\"key\":\"photos/\"}]}", false));
        assertThat(inspector
                        .inspect(new AssistantCaller(42L, false), classified("copy_prefix", COPY_PHOTOS))
                        .occupiedDestination())
                .isNull();

        when(tools.run(any(), eq("list_objects"), any()))
                .thenReturn(new ToolRun("{\"objects\":[{\"key\":\"photos/\"},{\"key\":\"photos/a.jpg\"}]}", false));
        assertThat(inspector
                        .inspect(new AssistantCaller(42L, false), classified("copy_prefix", COPY_PHOTOS))
                        .occupiedDestination())
                .isEqualTo("photos/ in archive");
    }

    @Test
    void anOverwritingCopyIsNeverOccupied() {
        when(tools.run(any(), eq("list_objects"), any()))
                .thenReturn(new ToolRun("{\"objects\":[{\"key\":\"photos/a.jpg\"}]}", false));

        assertThat(inspector
                        .inspect(
                                new AssistantCaller(42L, false),
                                classified("copy_prefix", COPY_PHOTOS + ",\"overwrite\":true"))
                        .occupiedDestination())
                .isNull();
    }

    @Test
    void aFileCopyOntoAnExistingFileIsOccupied() {
        when(tools.run(any(), eq("get_object_metadata"), any())).thenReturn(new ToolRun("{}", false));

        assertThat(inspector
                        .inspect(
                                new AssistantCaller(42L, false),
                                classified(
                                        "copy_object",
                                        "\"sourceBucket\":\"photos\",\"sourceKey\":\"a\",\"destinationBucket\":\"archive\","
                                                + "\"destinationKey\":\"a\""))
                        .occupiedDestination())
                .isEqualTo("a in archive");
    }

    @Test
    void aFilesStorageClassIsReadForItsKeyAlone() {
        when(tools.run(any(), eq("get_storage_class"), any()))
                .thenReturn(new ToolRun("{\"key\":\"a.raw\",\"storageClass\":\"STANDARD\"}", false));

        assertThat(inspector.storageClassOf(new AssistantCaller(42L, false), CONNECTION, "photos", "a.raw"))
                .isEqualTo("STANDARD");
        verify(tools)
                .run(
                        any(),
                        eq("get_storage_class"),
                        argThat(args -> args.path("key").asString().equals("a.raw")
                                && args.path("bucket").asString().equals("photos")));
    }

    /** A class that cannot be read, or that the provider does not name, is unknown: the card asks anyway. */
    @Test
    void aStorageClassThatCannotBeReadIsUnknown() {
        assertThat(inspector.storageClassOf(new AssistantCaller(42L, false), CONNECTION, "photos", "a.raw"))
                .isNull();

        when(tools.run(any(), eq("get_storage_class"), any()))
                .thenReturn(new ToolRun("{\"key\":\"a.raw\",\"storageClass\":null}", false));
        assertThat(inspector.storageClassOf(new AssistantCaller(42L, false), CONNECTION, "photos", "a.raw"))
                .isNull();
    }

    @Test
    void anUploadListedAsADayOldOrMoreStartedADayAgo() {
        when(tools.run(any(), eq("list_multipart_uploads"), any()))
                .thenReturn(new ToolRun(
                        "{\"uploads\":[{\"key\":\"big.iso\",\"uploadId\":\"u-old\",\"ageDays\":3}],"
                                + "\"truncated\":false}",
                        false));
        AssistantCaller caller = new AssistantCaller(42L, false);

        assertThat(inspector.uploadStartedADayAgo(caller, CONNECTION, "photos", "big.iso", "u-old"))
                .isTrue();
        verify(tools)
                .run(
                        any(),
                        eq("list_multipart_uploads"),
                        argThat(args -> args.path("prefix").asString().equals("big.iso")
                                && args.path("olderThanDays").asInt() == 1));
    }

    /** Another key under the same prefix, another id, or no answer: it may still be running. */
    @Test
    void anUploadNotListedAsADayOldMayStillBeRunning() {
        AssistantCaller caller = new AssistantCaller(42L, false);
        assertThat(inspector.uploadStartedADayAgo(caller, CONNECTION, "photos", "big.iso", "u-old"))
                .isFalse();

        when(tools.run(any(), eq("list_multipart_uploads"), any()))
                .thenReturn(new ToolRun(
                        "{\"uploads\":[{\"key\":\"big.iso.part\",\"uploadId\":\"u-old\"},"
                                + "{\"key\":\"big.iso\",\"uploadId\":\"u-other\"}]}",
                        false));
        assertThat(inspector.uploadStartedADayAgo(caller, CONNECTION, "photos", "big.iso", "u-old"))
                .isFalse();

        when(tools.run(any(), eq("list_multipart_uploads"), any())).thenReturn(new ToolRun("Refused: no", true));
        assertThat(inspector.uploadStartedADayAgo(caller, CONNECTION, "photos", "big.iso", "u-old"))
                .isFalse();
    }
}
