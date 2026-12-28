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
            Set.of(ChangeAction.DELETE, ChangeAction.OVERWRITE, ChangeAction.MOVE, ChangeAction.ABORT_UPLOADS);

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

    /** Rule 2, before versioning is looked at. */
    public boolean canLoseData() {
        return CAN_LOSE_DATA.contains(action);
    }

    /** The MCP file permissions the call runs with. */
    FilePermissions filePermissions() {
        return switch (callClass) {
            case READ -> BucketPermission.READING;
            case CREATE -> FilePermissions.of(FilePermission.LIST, FilePermission.OPEN, FilePermission.WRITE);
            case CHANGE -> FilePermissions.ALL;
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

    /** Calls that share one card: the same action on the same connection and buckets. */
    Object cardGroup() {
        return List.of(action, Objects.toString(connectionId), buckets);
    }
}
