package com.streamvessel.be.assistant.run;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.assistant.aiservice.ToolCall;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import tools.jackson.databind.json.JsonMapper;

/** The table in docs/design-notes/assistant.md, Tools, row by row. */
class ChangeClassifierTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final UUID CONNECTION = UUID.fromString("11111111-1111-1111-1111-111111111111");

    private static ClassifiedCall classify(String name, String extraArguments) {
        String json = "{\"connectionId\":\"" + CONNECTION + "\""
                + (extraArguments.isEmpty() ? "" : "," + extraArguments) + "}";
        return ChangeClassifier.classify(new ToolCall("c1", name, JSON.readTree(json)));
    }

    @ParameterizedTest(name = "{0} {1} -> {2} {3}, reads {4}, can lose data {5}")
    @CsvSource(delimiter = '|', textBlock = """
            list_connections    |                                                                     | READ   | READ         |        | false
            list_buckets        | "pageSize":10                                                       | READ   | READ         |        | false
            list_objects        | "bucket":"photos"                                                   | READ   | READ         | photos | false
            create_download_link | "bucket":"photos","key":"k"                                        | READ   | READ         | photos | false
            check_bucket_exposure | "bucket":"photos"                                                 | READ   | READ         | photos | false
            write_object        | "bucket":"photos","key":"k","content":"x"                           | CREATE | CREATE       |        | false
            write_object        | "bucket":"photos","key":"k","content":"x","overwrite":true          | CHANGE | OVERWRITE    |        | true
            write_object        | "bucket":"photos","key":"k","content":"x","ifMatch":"\\"e1\\""      | CHANGE | OVERWRITE    |        | true
            copy_object         | "sourceBucket":"private","sourceKey":"a","destinationBucket":"photos","destinationKey":"b" | CREATE | CREATE |   | false
            copy_object         | "sourceBucket":"photos","sourceKey":"a","destinationBucket":"photos","destinationKey":"b" | CREATE | CREATE |   | false
            copy_prefix         | "sourceBucket":"photos","sourcePrefix":"a/","destinationBucket":"photos","destinationPrefix":"b/","overwrite":true | CHANGE | OVERWRITE | | true
            move_object         | "sourceBucket":"archive","sourceKey":"a","destinationBucket":"photos","destinationKey":"b" | CHANGE | MOVE |   | false
            move_prefix         | "sourceBucket":"archive","sourcePrefix":"a/","destinationBucket":"photos","destinationPrefix":"b/","overwrite":true | CHANGE | MOVE | | true
            delete_objects      | "bucket":"photos","keys":["a","b"]                                  | CHANGE | DELETE       |        | true
            delete_prefix       | "bucket":"photos","keyPrefix":"logs/"                               | CHANGE | DELETE       |        | true
            set_object_metadata | "bucket":"photos","key":"k","set":{"a":"b"}                         | CHANGE | SET_METADATA |        | false
            set_storage_class   | "bucket":"photos","key":"k","storageClass":"STANDARD_IA"            | CHANGE | SET_STORAGE_CLASS |   | false
            abort_unfinished_uploads | "bucket":"photos","uploads":[]                                 | CHANGE | ABORT_UPLOADS |       | false
            abort_unfinished_uploads | "bucket":"photos","uploads":[],"includeRecent":true            | CHANGE | ABORT_UPLOADS |       | true
            abort_multipart_upload | "bucket":"photos","key":"k","uploadId":"u"                        | CHANGE | ABORT_UPLOADS |       | true
            """)
    void eachToolIsClassifiedFromItsOwnArguments(
            String tool, String arguments, CallClass expected, ChangeAction action, String read, boolean canLoseData) {
        ClassifiedCall classified = classify(tool, arguments == null ? "" : arguments);

        assertThat(classified.callClass()).isEqualTo(expected);
        assertThat(classified.action()).isEqualTo(action);
        assertThat(classified.bucketsRead()).isEqualTo(read == null ? List.of() : List.of(read));
        assertThat(classified.canLoseData()).isEqualTo(canLoseData);
    }

    @Test
    void copiesAndMovesBetweenBucketsAreToldApartFromThoseInsideOne() {
        assertThat(classify(
                                "copy_object",
                                "\"sourceBucket\":\"private\",\"sourceKey\":\"a\",\"destinationBucket\":\"photos\",\"destinationKey\":\"a\"")
                        .copiesBetweenBuckets())
                .isTrue();
        assertThat(classify(
                                "move_object",
                                "\"sourceBucket\":\"photos\",\"sourceKey\":\"a\",\"destinationBucket\":\"photos\",\"destinationKey\":\"b\"")
                        .copiesBetweenBuckets())
                .isFalse();
    }

    @Test
    void aMoveNamesBothBuckets() {
        ClassifiedCall classified = classify(
                "move_object",
                "\"sourceBucket\":\"photos\",\"sourceKey\":\"a\",\"destinationBucket\":\"archive\",\"destinationKey\":\"a\"");

        assertThat(classified.buckets()).containsExactly("photos", "archive");
    }

    @Test
    void changesOfOneKindInOneBucketShareACard() {
        assertThat(classify("delete_object", "\"bucket\":\"photos\",\"key\":\"a\"")
                        .cardGroup())
                .isEqualTo(classify("delete_prefix", "\"bucket\":\"photos\",\"keyPrefix\":\"b/\"")
                        .cardGroup())
                .isNotEqualTo(classify("delete_object", "\"bucket\":\"archive\",\"key\":\"a\"")
                        .cardGroup())
                .isNotEqualTo(classify(
                                "write_object",
                                "\"bucket\":\"photos\",\"key\":\"a\",\"content\":\"x\",\"overwrite\":true")
                        .cardGroup());
    }

    @Test
    void anOverwriteSharesACardOnlyWithOnesFromTheSameSource() {
        String write = "\"bucket\":\"photos\",\"key\":\"a\",\"content\":\"x\",\"overwrite\":true";
        String copyFromArchive = "\"sourceBucket\":\"archive\",\"sourceKey\":\"b\",\"destinationBucket\":\"photos\","
                + "\"destinationKey\":\"b\",\"overwrite\":true";
        assertThat(classify("copy_object", copyFromArchive).cardGroup())
                .isEqualTo(classify("copy_object", copyFromArchive.replace("\"b\"", "\"c\""))
                        .cardGroup())
                .isNotEqualTo(classify("write_object", write).cardGroup())
                .isNotEqualTo(classify("copy_object", copyFromArchive.replace("archive", "backup"))
                        .cardGroup());
    }

    @Test
    void aCallThatLeavesOutItsBucketIsLeftForTheToolToRefuse() {
        assertThat(classify("write_object", "\"key\":\"a\",\"content\":\"x\"").buckets())
                .isEmpty();
    }

    @Test
    void listingUnfinishedUploadsRunsWithTheWriteTheToolAsksFor() {
        assertThat(classify("list_multipart_uploads", "\"bucket\":\"photos\"")
                        .filePermissions()
                        .holds(com.streamvessel.be.mcp.token.FilePermission.WRITE))
                .isTrue();
    }
}
