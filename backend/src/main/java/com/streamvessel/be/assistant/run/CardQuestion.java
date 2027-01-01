package com.streamvessel.be.assistant.run;

import com.streamvessel.be.assistant.run.ChangeInspector.ChangeFacts;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.stream.Stream;

/**
 * What a kept call asks the user, kept on the server: the card is written from it, and Allow does
 * what it says. Calls whose questions share a {@link #group} wait under one card; {@link #with}
 * adds one call's question to the card's.
 */
sealed interface CardQuestion {

    Object group();

    CardQuestion with(CardQuestion other);

    /** A bucket on a connection. */
    record BucketPlace(UUID connectionId, String bucket) {}

    /**
     * Rule 1: the assistant may not read {@code buckets} yet. Reads one model step asks for are merged
     * ({@link #merged}) into one question, so the user answers once for them all.
     */
    record ReadBucket(List<BucketPlace> buckets) implements CardQuestion {

        ReadBucket(UUID connectionId, String bucket) {
            this(List.of(new BucketPlace(connectionId, bucket)));
        }

        /** One question for every bucket {@code reads} name, in the order first named. */
        static ReadBucket merged(List<ReadBucket> reads) {
            return new ReadBucket(reads.stream()
                    .flatMap(read -> read.buckets().stream())
                    .distinct()
                    .toList());
        }

        @Override
        public Object group() {
            return List.of("READ", buckets);
        }

        @Override
        public CardQuestion with(CardQuestion other) {
            return merged(List.of(this, (ReadBucket) other));
        }
    }

    /** A copy or move into another bucket from a bucket the assistant may not read, or into one that may be public. */
    record CopyOut(
            UUID connectionId,
            String source,
            String destination,
            boolean move,
            boolean sourceUnread,
            PublicBucketCheck.Exposure destinationExposure,
            List<String> items)
            implements CardQuestion {

        static Object groupFor(UUID connectionId, String source, String destination) {
            return List.of("COPY", Objects.toString(connectionId), source, destination);
        }

        @Override
        public Object group() {
            return groupFor(connectionId, source, destination);
        }

        @Override
        public CardQuestion with(CardQuestion other) {
            CopyOut more = (CopyOut) other;
            return new CopyOut(
                    connectionId,
                    source,
                    destination,
                    move || more.move,
                    sourceUnread,
                    destinationExposure,
                    Stream.concat(items.stream(), more.items.stream())
                            .distinct()
                            .toList());
        }
    }

    /**
     * One file's move to another storage class: {@code from} is the class it is in now, null when it
     * could not be read.
     */
    record ClassChange(String key, String from, String to) {}

    /**
     * Rule 2: moving files to another storage class, which can cost money whatever the versioning.
     * Asked once per bucket, whatever the classes.
     */
    record ChangeStorageClass(UUID connectionId, String bucket, List<ClassChange> changes) implements CardQuestion {

        static Object groupFor(UUID connectionId, String bucket) {
            return List.of("STORAGE_CLASS", Objects.toString(connectionId), Objects.toString(bucket));
        }

        @Override
        public Object group() {
            return groupFor(connectionId, bucket);
        }

        @Override
        public CardQuestion with(CardQuestion other) {
            ChangeStorageClass more = (ChangeStorageClass) other;
            return new ChangeStorageClass(
                    connectionId,
                    bucket,
                    Stream.concat(changes.stream(), more.changes.stream())
                            .distinct()
                            .toList());
        }

        List<String> keys() {
            return changes.stream().map(ClassChange::key).distinct().toList();
        }
    }

    /**
     * Rule 2: a change that cannot be undone, over {@code calls} calls. {@code objects} and
     * {@code bytes} are their totals, null when one could not be counted; {@code items} are the keys
     * or folders named.
     */
    record LoseData(ClassifiedCall call, int calls, Long objects, Long bytes, List<String> items)
            implements CardQuestion {

        static LoseData of(ClassifiedCall call, ChangeFacts facts) {
            ChangeArguments args = call.arguments();
            ChangeInspector.Count count = facts.count();
            return new LoseData(
                    call,
                    1,
                    count.counted() ? count.objects() : null,
                    count.bytes(),
                    args.prefix() != null ? List.of(args.prefix()) : args.keys());
        }

        @Override
        public Object group() {
            return call.cardGroup();
        }

        @Override
        public CardQuestion with(CardQuestion other) {
            LoseData more = (LoseData) other;
            return new LoseData(
                    call,
                    calls + more.calls,
                    objects == null || more.objects == null ? null : objects + more.objects,
                    bytes == null || more.bytes == null ? null : bytes + more.bytes,
                    Stream.concat(items.stream(), more.items.stream())
                            .distinct()
                            .toList());
        }

        long folders() {
            return items.stream().filter(item -> item.endsWith("/")).count();
        }
    }
}
