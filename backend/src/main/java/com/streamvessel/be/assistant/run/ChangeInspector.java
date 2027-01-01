package com.streamvessel.be.assistant.run;

import com.streamvessel.be.assistant.tool.AssistantTools;
import com.streamvessel.be.assistant.tool.ToolRun;
import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.mcp.ToolCaller;
import java.util.UUID;
import java.util.function.Consumer;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * Reads what a change would touch, through the caller's own read tools, once per call: how many
 * objects it changes, whether a destination it may not overwrite is taken, what an overwrite finds
 * there, and the storage class of a file whose class would change. The checks before a card and the
 * card use these facts.
 */
@Component
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
@RequiredArgsConstructor
public class ChangeInspector {

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final AssistantTools tools;

    /**
     * How many objects a call changes, and their size when a folder was counted. {@code counted} is
     * false when the folder could not be counted, or only in part: such a call always asks.
     */
    record Count(long objects, Long bytes, boolean counted) {

        Count(long objects, Long bytes) {
            this(objects, bytes, true);
        }

        static Count unknown(Long bytes) {
            return new Count(0, bytes, false);
        }
    }

    /**
     * {@code occupiedDestination} names where a copy or move that does not overwrite would land on
     * files already there ("photos/ in backup"); the tool would refuse it. {@code objectsAtDestination},
     * on an overwriting copy or move: the objects already in the destination folder, or 1 when the
     * destination file exists. Each is null when it does not apply or could not be read.
     */
    record ChangeFacts(Count count, String occupiedDestination, Long objectsAtDestination) {}

    ChangeFacts inspect(ToolCaller caller, ClassifiedCall classified) {
        ChangeArguments args = classified.arguments();
        Count count = count(caller, classified);
        if (!args.copiesOrMoves()) {
            return new ChangeFacts(count, null, null);
        }
        boolean overwrites = args.overwrite() || classified.action() == ChangeAction.OVERWRITE;
        try {
            return overwrites
                    ? new ChangeFacts(count, null, objectsAtDestination(caller, args))
                    : new ChangeFacts(count, occupiedDestination(caller, args), null);
        } catch (RuntimeException unreadable) {
            return new ChangeFacts(count, null, null);
        }
    }

    /**
     * Counts what {@code classified} would change: its keys, or a folder's objects counted now. A
     * folder that cannot be counted is shown on its card without a count.
     */
    Count count(ToolCaller caller, ClassifiedCall classified) {
        ChangeArguments args = classified.arguments();
        if (args.prefix() == null) {
            return new Count(Math.max(1, args.keys().size()), null);
        }
        try {
            ToolRun stats = probe(
                    caller,
                    "stat_prefix",
                    args.connectionId(),
                    args.sourceBucket(),
                    node -> node.put("prefix", args.prefix()));
            if (stats.refused()) {
                return Count.unknown(null);
            }
            JsonNode counted = JSON.readTree(stats.content());
            if (counted.path("truncated").asBoolean(false)) {
                return Count.unknown(counted.path("totalBytes").asLong(0));
            }
            return new Count(
                    counted.path("objects").asLong(0),
                    counted.path("totalBytes").asLong(0));
        } catch (RuntimeException uncounted) {
            return Count.unknown(null);
        }
    }

    /**
     * Where a copy or move that does not overwrite would land on files already there, or null. Also
     * asked after the tool refused such a call, to tell the user why in plain words.
     */
    String occupiedDestination(ToolCaller caller, ChangeArguments args) {
        String bucket = args.destinationBucket();
        if (args.destinationPrefix() != null) {
            String prefix = args.destinationPrefix();
            ToolRun listed = probe(
                    caller,
                    "list_objects",
                    args.connectionId(),
                    bucket,
                    node -> node.put("prefix", prefix).put("pageSize", 2).put("recursive", true));
            if (listed.refused()) {
                return null;
            }
            // The folder's own marker, a zero-byte object keyed as the prefix, is not a file there.
            for (JsonNode entry : JSON.readTree(listed.content()).path("objects")) {
                if (!entry.path("key").asString("").equals(prefix)) {
                    return (prefix.isEmpty() ? "The bucket root" : prefix) + " in " + bucket;
                }
            }
            return null;
        }
        String key = args.destinationKey();
        return key != null && exists(caller, args.connectionId(), bucket, key) ? key + " in " + bucket : null;
    }

    private Long objectsAtDestination(ToolCaller caller, ChangeArguments args) {
        if (args.destinationKey() != null) {
            return exists(caller, args.connectionId(), args.destinationBucket(), args.destinationKey()) ? 1L : null;
        }
        String prefix = args.destinationPrefix();
        if (prefix == null || prefix.isEmpty()) {
            // The bucket root: counting the whole bucket would be slow, and not what the card means.
            return null;
        }
        ToolRun stats = probe(
                caller,
                "stat_prefix",
                args.connectionId(),
                args.destinationBucket(),
                node -> node.put("prefix", prefix));
        if (stats.refused()) {
            return null;
        }
        JsonNode counted = JSON.readTree(stats.content());
        return counted.path("truncated").asBoolean(false)
                ? null
                : counted.path("objects").asLong(0);
    }

    /**
     * The storage class {@code key} is in now, read with the caller's own {@code get_storage_class},
     * or null when it could not be read or the provider names none.
     */
    String storageClassOf(ToolCaller caller, UUID connectionId, String bucket, String key) {
        try {
            ToolRun read = probe(caller, "get_storage_class", connectionId, bucket, node -> node.put("key", key));
            if (read.refused()) {
                return null;
            }
            String storageClass =
                    JSON.readTree(read.content()).path("storageClass").asString("");
            return storageClass.isBlank() ? null : storageClass;
        } catch (RuntimeException unreadable) {
            return null;
        }
    }

    /**
     * Whether one unfinished upload started at least a day ago, as {@code abort_unfinished_uploads}
     * judges an upload no longer running. False when it is younger, has no start time, is not on the
     * listing's first page, or cannot be listed.
     */
    boolean uploadStartedADayAgo(ToolCaller caller, UUID connectionId, String bucket, String key, String uploadId) {
        if (key == null || uploadId == null) {
            return false;
        }
        try {
            ToolRun listed = probe(
                    caller,
                    "list_multipart_uploads",
                    connectionId,
                    bucket,
                    node -> node.put("prefix", key).put("olderThanDays", 1));
            if (listed.refused()) {
                return false;
            }
            for (JsonNode upload : JSON.readTree(listed.content()).path("uploads")) {
                if (key.equals(upload.path("key").asString(""))
                        && uploadId.equals(upload.path("uploadId").asString(""))) {
                    return true;
                }
            }
            return false;
        } catch (RuntimeException unreadable) {
            return false;
        }
    }

    /** A refusal cannot tell a missing file from one the caller may not read: both read as absent. */
    private boolean exists(ToolCaller caller, UUID connectionId, String bucket, String key) {
        return !probe(caller, "get_object_metadata", connectionId, bucket, node -> node.put("key", key))
                .refused();
    }

    private ToolRun probe(ToolCaller caller, String tool, UUID connectionId, String bucket, Consumer<ObjectNode> more) {
        ObjectNode arguments = JSON.createObjectNode()
                .put("connectionId", String.valueOf(connectionId))
                .put("bucket", bucket);
        more.accept(arguments);
        return tools.run(caller, tool, arguments);
    }
}
