package com.streamvessel.be.assistant.run;

import com.streamvessel.be.assistant.aiservice.ToolCall;
import com.streamvessel.be.assistant.permission.BucketPermission;
import com.streamvessel.be.mcp.token.FilePermission;
import com.streamvessel.be.mcp.token.FilePermissions;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Stream;

/**
 * A tool call with what it touches. {@code buckets} are those it reads or changes: for a move both,
 * for a copy the destination, none for listing connections or buckets.
 */
public record ClassifiedCall(
        ToolCall call, CallClass callClass, ChangeAction action, UUID connectionId, List<String> buckets) {

    private static final Set<ChangeAction> CAN_LOSE_DATA =
            Set.of(ChangeAction.DELETE, ChangeAction.OVERWRITE, ChangeAction.ABORT_UPLOADS);

    ChangeArguments arguments() {
        return ChangeArguments.of(call.arguments());
    }

    /** The bucket whose data a read sends to the AI service (rule 1). */
    public List<String> bucketsRead() {
        return callClass == CallClass.READ ? buckets : List.of();
    }

    /** A copy or move whose source and destination are different buckets. */
    boolean copiesBetweenBuckets() {
        ChangeArguments args = arguments();
        return args.copiesOrMoves()
                && args.sourceBucket() != null
                && args.destinationBucket() != null
                && !args.sourceBucket().equals(args.destinationBucket());
    }

    /**
     * Rule 2, before versioning is looked at. A move loses data only when it replaces files: the tool
     * refuses one onto files already there. Discarding a list of uploads loses data only with
     * {@code includeRecent}, since the tool otherwise skips uploads started in the last 24 hours. One
     * upload named by its id may still be running, so it can.
     */
    public boolean canLoseData() {
        return switch (action) {
            case MOVE -> arguments().overwrite();
            case ABORT_UPLOADS ->
                !"abort_unfinished_uploads".equals(call.name()) || arguments().includeRecent();
            default -> CAN_LOSE_DATA.contains(action);
        };
    }

    /** The buckets where {@link #canLoseData} loses it: a move's destination, else {@code buckets}. */
    List<String> bucketsLosingData() {
        ChangeArguments args = arguments();
        return action == ChangeAction.MOVE && args.destinationBucket() != null
                ? List.of(args.destinationBucket())
                : buckets;
    }

    /** The MCP file permissions the call runs with. */
    FilePermissions filePermissions() {
        return switch (callClass) {
            // The tool lists unfinished uploads only for a caller that may write.
            case READ ->
                "list_multipart_uploads".equals(call.name())
                        ? FilePermissions.of(FilePermission.LIST, FilePermission.OPEN, FilePermission.WRITE)
                        : BucketPermission.READING;
            case CREATE -> FilePermissions.of(FilePermission.LIST, FilePermission.OPEN, FilePermission.WRITE);
            case CHANGE -> FilePermissions.ON_CURRENT_FILE;
        };
    }

    /** Every bucket the call names: the places its caller is limited to. */
    List<String> namedBuckets() {
        ChangeArguments args = arguments();
        return Stream.of(args.sourceBucket(), args.destinationBucket())
                .filter(Objects::nonNull)
                .distinct()
                .toList();
    }

    /**
     * Calls that share one card: the same action on the same connection and buckets, from the same
     * source bucket, so one title fits them all.
     */
    Object cardGroup() {
        ChangeArguments args = arguments();
        String source = args.copiesOrMoves() ? args.sourceBucket() : "";
        return List.of(action, Objects.toString(connectionId), buckets, Objects.toString(source));
    }
}
