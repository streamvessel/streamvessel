package com.streamvessel.be.assistant.run;

import com.streamvessel.be.assistant.aiservice.ToolCall;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Sorts a tool call into read, create or change, from the call's own arguments: {@code overwrite}
 * or {@code ifMatch} make a write a change. Pure, so the table in the design note is tested whole.
 */
final class ChangeClassifier {

    /** Marks a read of every connection, as list_connections is: any change after it reaches beyond the view. */
    static final UUID EVERY_CONNECTION = new UUID(0, 0);

    private ChangeClassifier() {}

    static ClassifiedCall classify(ToolCall call, RunAgentInput.ExplorerView view, Set<UUID> readConnections) {
        ChangeArguments args = ChangeArguments.of(call.arguments());
        UUID connectionId = args.connectionId();
        boolean overwrite = args.overwrite();
        boolean ifMatch = args.ifMatch();
        String bucket = args.sourceBucket();
        String destination = args.destinationBucket();
        String source = args.sourceBucket();
        CallClass callClass;
        ChangeAction action;
        List<String> buckets = new ArrayList<>();
        switch (call.name()) {
            case "write_object" -> {
                callClass = overwrite || ifMatch ? CallClass.CHANGE : CallClass.CREATE;
                action = callClass == CallClass.CHANGE ? ChangeAction.OVERWRITE : ChangeAction.CREATE;
                buckets.add(bucket);
            }
            case "copy_object", "copy_prefix" -> {
                callClass = overwrite ? CallClass.CHANGE : CallClass.CREATE;
                action = overwrite ? ChangeAction.OVERWRITE : ChangeAction.CREATE;
                buckets.add(destination);
            }
            case "move_object", "move_prefix" -> {
                callClass = CallClass.CHANGE;
                action = ChangeAction.MOVE;
                buckets.add(source);
                if (destination != null && !destination.equals(source)) {
                    buckets.add(destination);
                }
            }
            case "delete_object", "delete_objects", "delete_prefix" -> {
                callClass = CallClass.CHANGE;
                action = ChangeAction.DELETE;
                buckets.add(bucket);
            }
            case "set_object_metadata" -> {
                callClass = CallClass.CHANGE;
                action = ChangeAction.SET_METADATA;
                buckets.add(bucket);
            }
            case "set_storage_class" -> {
                callClass = CallClass.CHANGE;
                action = ChangeAction.SET_STORAGE_CLASS;
                buckets.add(bucket);
            }
            case "abort_multipart_upload", "abort_unfinished_uploads" -> {
                callClass = CallClass.CHANGE;
                action = ChangeAction.ABORT_UPLOADS;
                buckets.add(bucket);
            }
            default -> {
                return new ClassifiedCall(call, CallClass.READ, null, connectionId, List.of(), false);
            }
        }
        boolean outsideView = view == null
                || !view.connectionId().equals(connectionId)
                || buckets.stream().anyMatch(target -> target == null || !target.equals(view.bucket()));
        boolean readElsewhere = readConnections.stream().anyMatch(read -> !read.equals(connectionId));
        return new ClassifiedCall(call, callClass, action, connectionId, buckets, outsideView || readElsewhere);
    }
}
