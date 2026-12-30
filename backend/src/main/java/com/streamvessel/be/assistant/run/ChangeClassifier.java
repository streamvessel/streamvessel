package com.streamvessel.be.assistant.run;

import com.streamvessel.be.assistant.aiservice.ToolCall;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.UUID;

/**
 * Sorts a tool call by what it does, from the call's own arguments: {@code overwrite} or
 * {@code ifMatch} make a write an overwrite. Pure, so the table in the design note is tested whole.
 */
final class ChangeClassifier {

    private ChangeClassifier() {}

    static ClassifiedCall classify(ToolCall call) {
        ChangeArguments args = ChangeArguments.of(call.arguments());
        UUID connectionId = args.connectionId();
        boolean overwrite = args.overwrite();
        String bucket = args.sourceBucket();
        String destination = args.destinationBucket();
        CallClass callClass;
        ChangeAction action;
        List<String> buckets = new ArrayList<>();
        switch (call.name()) {
            case "write_object" -> {
                boolean replaces = overwrite || args.ifMatch();
                callClass = replaces ? CallClass.CHANGE : CallClass.CREATE;
                action = replaces ? ChangeAction.OVERWRITE : ChangeAction.CREATE;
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
                buckets.add(bucket);
                if (destination != null && !destination.equals(bucket)) {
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
                callClass = CallClass.READ;
                action = ChangeAction.READ;
                if (bucket != null) {
                    buckets.add(bucket);
                }
            }
        }
        return new ClassifiedCall(
                call,
                callClass,
                action,
                connectionId,
                buckets.stream().filter(Objects::nonNull).toList());
    }
}
