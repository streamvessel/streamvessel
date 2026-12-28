package com.streamvessel.be.assistant.run;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.assistant.aiservice.ToolCall;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import tools.jackson.databind.json.JsonMapper;

/** The table in docs/design-notes/assistant.md, Tools, row by row. */
class ChangeClassifierTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final UUID ON_SCREEN = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID OTHER = UUID.fromString("22222222-2222-2222-2222-222222222222");
    private static final RunAgentInput.ExplorerView VIEW =
            new RunAgentInput.ExplorerView(ON_SCREEN, "photos", "", List.of());

    private static ClassifiedCall classify(String name, String extraArguments, Set<UUID> read) {
        String json = "{\"connectionId\":\"" + ON_SCREEN + "\"" + (extraArguments.isEmpty() ? "" : "," + extraArguments)
                + "}";
        return ChangeClassifier.classify(new ToolCall("c1", name, JSON.readTree(json)), VIEW, read);
    }

    @ParameterizedTest(name = "{0} {1} -> {2} {3}, asks {4}")
    @CsvSource(delimiter = '|', textBlock = """
            list_objects        | "bucket":"photos"                                                   | READ   |              | false
            read_object         | "bucket":"other","key":"k"                                          | READ   |              | false
            write_object        | "bucket":"photos","key":"k","content":"x"                           | CREATE | CREATE       | false
            write_object        | "bucket":"photos","key":"k","content":"x","overwrite":true          | CHANGE | OVERWRITE    | true
            write_object        | "bucket":"photos","key":"k","content":"x","ifMatch":"\\"e1\\""      | CHANGE | OVERWRITE    | true
            write_object        | "bucket":"other","key":"k","content":"x"                            | CREATE | CREATE       | true
            copy_object         | "sourceBucket":"other","sourceKey":"a","destinationBucket":"photos","destinationKey":"b" | CREATE | CREATE | false
            copy_prefix         | "sourceBucket":"photos","sourcePrefix":"a/","destinationBucket":"photos","destinationPrefix":"b/","overwrite":true | CHANGE | OVERWRITE | true
            move_object         | "sourceBucket":"photos","sourceKey":"a","destinationBucket":"photos","destinationKey":"b" | CHANGE | MOVE | true
            delete_objects      | "bucket":"photos","keys":["a","b"]                                  | CHANGE | DELETE       | true
            delete_prefix       | "bucket":"photos","keyPrefix":"logs/"                               | CHANGE | DELETE       | true
            set_object_metadata | "bucket":"photos","key":"k","set":{"a":"b"}                         | CHANGE | SET_METADATA | true
            set_storage_class   | "bucket":"photos","key":"k","storageClass":"STANDARD_IA"         | CHANGE | SET_STORAGE_CLASS | true
            abort_unfinished_uploads | "bucket":"photos","uploads":[]                                 | CHANGE | ABORT_UPLOADS | true
            """)
    void eachToolIsClassifiedFromItsOwnArguments(
            String tool, String arguments, CallClass expected, ChangeAction action, boolean asks) {
        ClassifiedCall classified = classify(tool, arguments, Set.of());

        assertThat(classified.callClass()).isEqualTo(expected);
        assertThat(classified.action()).isEqualTo(action);
        assertThat(classified.asks()).isEqualTo(asks);
    }

    /** A shared file must not be able to tell the model to copy private files out. */
    @org.junit.jupiter.api.Test
    void aCreateAfterReadingAnotherConnectionAsks() {
        ClassifiedCall classified =
                classify("write_object", "\"bucket\":\"photos\",\"key\":\"k\",\"content\":\"x\"", Set.of(OTHER));

        assertThat(classified.callClass()).isEqualTo(CallClass.CREATE);
        assertThat(classified.asks()).isTrue();
    }

    @org.junit.jupiter.api.Test
    void aMoveNamesBothBuckets() {
        ClassifiedCall classified = classify(
                "move_object",
                "\"sourceBucket\":\"photos\",\"sourceKey\":\"a\",\"destinationBucket\":\"archive\",\"destinationKey\":\"a\"",
                Set.of());

        assertThat(classified.buckets()).containsExactly("photos", "archive");
    }
}
