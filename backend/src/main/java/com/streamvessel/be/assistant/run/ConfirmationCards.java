package com.streamvessel.be.assistant.run;

import com.streamvessel.be.assistant.run.ConfirmChangeArgs.CardChoice;
import com.streamvessel.be.assistant.run.ConfirmChangeArgs.CardFact;
import com.streamvessel.be.assistant.run.ConfirmChangeArgs.CardKind;
import com.streamvessel.be.assistant.run.ConfirmChangeArgs.CardList;
import com.streamvessel.be.assistant.run.ConfirmChangeArgs.CardOffer;
import com.streamvessel.be.assistant.run.ConfirmChangeArgs.CardPlace;
import com.streamvessel.be.assistant.run.ConfirmChangeArgs.CardText;
import com.streamvessel.be.assistant.run.ConfirmChangeArgs.CardTone;
import com.streamvessel.be.assistant.run.ConfirmChangeArgs.ChoiceStyle;
import com.streamvessel.be.assistant.run.ConfirmChangeArgs.OfferType;
import com.streamvessel.be.assistant.versioning.VersioningRequestService;
import com.streamvessel.be.feature.ConditionalOnSwitch;
import com.streamvessel.be.feature.FeatureSwitch;
import com.streamvessel.be.repository.entity.User;
import com.streamvessel.be.service.share.ConnectionAccess;
import com.streamvessel.be.service.share.ConnectionShareService;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.versioning.BucketVersioningService;
import com.streamvessel.be.util.BucketPath;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/**
 * Writes every card (docs/design-notes/assistant.md, Assistant rules). All wording is here; names the
 * user or the model chose go in as values, never into the text. A bucket's versioning is cached one
 * minute.
 */
@Slf4j
@Component
@ConditionalOnSwitch(FeatureSwitch.ASSISTANT)
@RequiredArgsConstructor
public class ConfirmationCards {

    static final int KEYS_SHOWN = 20;
    static final Duration VERSIONING_CACHED = Duration.ofMinutes(1);
    static final int MAX_CACHED_VERSIONING = 1000;

    static final String ALLOW = "ALLOW";
    static final String DENY = "DENY";

    private record CachedVersioning(ConfirmCardVersioning versioning, Instant readAt) {}

    private final ConnectionShareService connectionShareService;
    private final BucketVersioningService bucketVersioningService;
    private final VersioningRequestService versioningRequests;
    private final Map<String, CachedVersioning> versioning = new ConcurrentHashMap<>();

    /** {@code sentTo} names who receives what the assistant reads. An unreachable connection gets no card. */
    ConfirmChangeArgs card(User user, ClassifiedCall classified, CardQuestion question, String sentTo) {
        ConnectionAccess access = connectionShareService.resolveAccess(user, classified.connectionId());
        ConfirmChangeArgs.ConfirmChangeArgsBuilder card =
                switch (question) {
                    case CardQuestion.ReadBucket read -> readCard(read, sentTo);
                    case CardQuestion.CopyOut copy -> copyCard(copy, sentTo);
                    case CardQuestion.LoseData loss -> lossCard(user, access, loss);
                    case CardQuestion.ChangeStorageClass change -> storageClassCard(change);
                };
        List<List<CardText>> written = card.build().lines();
        List<List<CardText>> lines = new ArrayList<>(written == null ? List.of() : written);
        if (!access.owner()) {
            lines.add(List.of(
                    CardText.text("This connection belongs to "),
                    CardText.value(versioningRequests.ownerName(access)),
                    CardText.text(".")));
        }
        return card.confirmationId(UUID.randomUUID().toString())
                .toolCallId(classified.call().id())
                .lines(lines.isEmpty() ? null : lines)
                .build();
    }

    private static ConfirmChangeArgs.ConfirmChangeArgsBuilder readCard(CardQuestion.ReadBucket read, String sentTo) {
        return ConfirmChangeArgs.builder()
                .kind(CardKind.READ)
                .tone(CardTone.INFO)
                .title(List.of(
                        CardText.text("Let the assistant read "),
                        CardText.value(read.bucket(), new CardPlace(read.connectionId(), read.bucket(), "")),
                        CardText.text("?")))
                .lines(List.of(
                        List.of(
                                CardText.text("Its file names and contents will be sent to "),
                                CardText.value(sentTo),
                                CardText.text(".")),
                        List.of(CardText.text("Kept until you take it back in settings."))))
                .choices(List.of(
                        new CardChoice(ALLOW, "Allow", ChoiceStyle.PRIMARY, "Allowed."),
                        new CardChoice(DENY, "Don't allow", ChoiceStyle.PLAIN, "Not allowed.")));
    }

    private static ConfirmChangeArgs.ConfirmChangeArgsBuilder copyCard(CardQuestion.CopyOut copy, String sentTo) {
        String verb = copy.move() ? "Move" : "Copy";
        List<List<CardText>> lines = new ArrayList<>();
        if (copy.sourceUnread()) {
            lines.add(List.of(
                    CardText.text("Once there, the assistant can read them and send them to "),
                    CardText.value(sentTo),
                    CardText.text(".")));
        }
        boolean exposed = copy.destinationExposure() != PublicBucketCheck.Exposure.PRIVATE;
        if (copy.destinationExposure() == PublicBucketCheck.Exposure.PUBLIC) {
            lines.add(List.of(
                    CardText.value(copy.destination(), new CardPlace(copy.connectionId(), copy.destination(), "")),
                    CardText.text(" can be read by anyone on the internet.")));
        } else if (exposed) {
            lines.add(List.of(
                    CardText.value(copy.destination(), new CardPlace(copy.connectionId(), copy.destination(), "")),
                    CardText.text(" may be open to anyone on the internet: it could not be checked.")));
        }
        return ConfirmChangeArgs.builder()
                .kind(CardKind.COPY)
                .tone(exposed ? CardTone.DANGER : CardTone.WARN)
                .title(List.of(
                        CardText.text(verb + " files from "),
                        CardText.value(copy.source(), new CardPlace(copy.connectionId(), copy.source(), "")),
                        CardText.text(" into "),
                        CardText.value(copy.destination(), new CardPlace(copy.connectionId(), copy.destination(), "")),
                        CardText.text("?")))
                .lines(lines)
                .list(list(copy.connectionId(), copy.source(), copy.items()))
                .choices(List.of(
                        new CardChoice(ALLOW, verb, exposed ? ChoiceStyle.DANGER : ChoiceStyle.PRIMARY, "Allowed."),
                        new CardChoice(
                                DENY, "Don't " + verb.toLowerCase(Locale.ROOT), ChoiceStyle.PLAIN, "Not done.")));
    }

    private ConfirmChangeArgs.ConfirmChangeArgsBuilder lossCard(
            User user, ConnectionAccess access, CardQuestion.LoseData loss) {
        ClassifiedCall classified = loss.call();
        ChangeArguments args = classified.arguments();
        UUID connectionId = classified.connectionId();
        // The bucket that loses data: a move's source, a copy's destination, else the one written.
        String affected = classified.action() != ChangeAction.MOVE && args.copiesOrMoves()
                ? args.destinationBucket()
                : args.sourceBucket();
        ConfirmCardVersioning state = versioningOf(user, access, affected);
        // The keys and folders named are the source's, a copy's or move's included.
        String listed = args.sourceBucket();
        List<CardText> title = new ArrayList<>();
        String allowLabel;
        String denyLabel;
        switch (classified.action()) {
            case DELETE -> {
                title.add(CardText.text("Delete " + amount(loss) + " in "));
                allowLabel = "Delete";
                denyLabel = "Don't delete";
            }
            case MOVE -> {
                title.add(CardText.text("Move " + amount(loss) + " from "));
                title.add(CardText.value(args.sourceBucket(), new CardPlace(connectionId, args.sourceBucket(), "")));
                title.add(CardText.text(" to "));
                allowLabel = "Move";
                denyLabel = "Don't move";
            }
            case ABORT_UPLOADS -> {
                title.add(CardText.text("Discard " + count(loss.items().size(), "unfinished upload") + " in "));
                allowLabel = "Discard";
                denyLabel = "Keep them";
            }
            default -> {
                title.add(CardText.text("Replace " + amount(loss) + " in "));
                allowLabel = "Replace";
                denyLabel = "Don't replace";
            }
        }
        String titled = classified.action() == ChangeAction.MOVE ? args.destinationBucket() : affected;
        title.add(CardText.value(titled, new CardPlace(connectionId, titled, "")));
        title.add(CardText.text("?"));
        List<List<CardText>> lines = new ArrayList<>();
        lines.add(List.of(CardText.text(
                classified.action() == ChangeAction.ABORT_UPLOADS
                        ? "Their uploaded parts cannot be brought back."
                        : switch (state) {
                            case NOT_SUPPORTED -> "This storage has no versioning: this cannot be undone.";
                            case UNKNOWN -> "Versioning could not be checked: this may not be undoable.";
                            default -> "Versioning is off: this cannot be undone.";
                        })));
        if (classified.action() == ChangeAction.OVERWRITE && args.copiesOrMoves()) {
            lines.add(List.of(
                    CardText.text("Files already there are replaced by copies from "),
                    CardText.value(args.sourceBucket(), new CardPlace(connectionId, args.sourceBucket(), "")),
                    CardText.text(".")));
        }
        List<CardFact> facts = new ArrayList<>();
        if (loss.bytes() != null) {
            facts.add(new CardFact("Size", size(loss.bytes())));
        }
        List<CardOffer> offers = new ArrayList<>();
        if (classified.action() != ChangeAction.ABORT_UPLOADS && canTurnOnVersioning(access, affected, state)) {
            offers.add(new CardOffer(OfferType.TURN_ON_VERSIONING, connectionId, affected, null));
        }
        if (classified.action() != ChangeAction.ABORT_UPLOADS
                && state.canBeTurnedOn()
                && versioningRequests.offered(access, affected)) {
            offers.add(
                    new CardOffer(OfferType.ASK_OWNER, connectionId, affected, versioningRequests.ownerName(access)));
        }
        return ConfirmChangeArgs.builder()
                .kind(
                        switch (classified.action()) {
                            case DELETE -> CardKind.DELETE;
                            case MOVE -> CardKind.MOVE;
                            case ABORT_UPLOADS -> CardKind.ABORT_UPLOADS;
                            default -> CardKind.OVERWRITE;
                        })
                .tone(CardTone.DANGER)
                .title(title)
                .lines(lines)
                .facts(facts.isEmpty() ? null : facts)
                .list(list(connectionId, listed, loss.items()))
                .offers(offers.isEmpty() ? null : offers)
                .choices(List.of(
                        new CardChoice(ALLOW, allowLabel, ChoiceStyle.DANGER, "Allowed."),
                        new CardChoice(DENY, denyLabel, ChoiceStyle.PLAIN, "Not done.")));
    }

    /** The S3 API's archive classes: a file in one must be restored before it can be read. */
    private static final Set<String> ARCHIVE_CLASSES = Set.of("GLACIER", "DEEP_ARCHIVE");

    private static String costLine(CardQuestion.ChangeStorageClass change) {
        boolean one = change.keys().size() == 1;
        if (ARCHIVE_CLASSES.contains(change.storageClass())) {
            return (one ? "It" : "They") + " must be restored before " + (one ? "it" : "they")
                    + " can be opened, which takes hours and costs money.";
        }
        return "Reading " + (one ? "it" : "them") + " back, or moving " + (one ? "it" : "them")
                + " again early, can cost money.";
    }

    private static ConfirmChangeArgs.ConfirmChangeArgsBuilder storageClassCard(CardQuestion.ChangeStorageClass change) {
        return ConfirmChangeArgs.builder()
                .kind(CardKind.STORAGE_CLASS)
                .tone(CardTone.WARN)
                .title(List.of(
                        CardText.text("Change the storage class of "
                                + count(change.keys().size(), "file") + " in "),
                        CardText.value(change.bucket(), new CardPlace(change.connectionId(), change.bucket(), "")),
                        CardText.text(" to "),
                        CardText.value(change.storageClass()),
                        CardText.text("?")))
                .lines(List.of(List.of(CardText.text(costLine(change)))))
                .list(list(change.connectionId(), change.bucket(), change.keys()))
                .choices(List.of(
                        new CardChoice(ALLOW, "Change", ChoiceStyle.PRIMARY, "Allowed."),
                        new CardChoice(DENY, "Don't change", ChoiceStyle.PLAIN, "Not done.")));
    }

    /** "8 folders, 6,400 files", "1 file", "files" when nothing could be counted. */
    static String amount(CardQuestion.LoseData loss) {
        long folders = loss.folders();
        String files = loss.objects() == null ? null : count(loss.objects(), "file");
        if (folders > 0) {
            return count(folders, "folder") + (files == null ? "" : ", " + files);
        }
        if (files != null) {
            return files;
        }
        return loss.items().isEmpty() ? "files" : count(loss.items().size(), "file");
    }

    static String count(long number, String noun) {
        return String.format(Locale.ROOT, "%,d %s%s", number, noun, number == 1 ? "" : "s");
    }

    static String size(long bytes) {
        String[] units = {"B", "kB", "MB", "GB", "TB"};
        double value = bytes;
        int unit = 0;
        while (value >= 1000 && unit < units.length - 1) {
            value /= 1000;
            unit++;
        }
        return unit == 0 ? bytes + " B" : String.format(Locale.ROOT, "%.1f %s", value, units[unit]);
    }

    private static CardList list(UUID connectionId, String bucket, List<String> items) {
        if (items == null || items.isEmpty()) {
            return null;
        }
        return new CardList(
                items.stream()
                        .limit(KEYS_SHOWN)
                        .map(item -> CardText.value(item, new CardPlace(connectionId, bucket, item)))
                        .toList(),
                Math.max(0, items.size() - KEYS_SHOWN));
    }

    /** Versioning is on in every bucket {@code classified} changes. Unfinished uploads are never versioned. */
    boolean undoable(User user, ClassifiedCall classified) {
        if (classified.action() == ChangeAction.ABORT_UPLOADS || classified.connectionId() == null) {
            return false;
        }
        ConnectionAccess access = connectionShareService
                .findAccess(user, classified.connectionId())
                .orElse(null);
        if (access == null || classified.buckets().isEmpty()) {
            return false;
        }
        return classified.buckets().stream()
                .allMatch(bucket -> bucket != null && versioningOf(user, access, bucket) == ConfirmCardVersioning.ON);
    }

    /** The owner, on a connection that reaches the whole bucket, while the storage says versioning is off. */
    private static boolean canTurnOnVersioning(ConnectionAccess access, String bucket, ConfirmCardVersioning state) {
        // A provider's own connection leaves versioning to the provider, as it leaves CORS.
        if (!access.owner() || !state.canBeTurnedOn() || access.connection().isFederated()) {
            return false;
        }
        return BucketPath.parse(access.connection().getBucketPath()).reachesWholeBucket(bucket);
    }

    /**
     * Keyed by user as well: a recipient whose share does not cover a bucket must not see its state
     * from the owner's card. Bounded, since the bucket name comes from the model.
     */
    private ConfirmCardVersioning versioningOf(User user, ConnectionAccess access, String bucket) {
        String key = user.getId() + "/" + access.connection().getId() + "/" + bucket;
        if (versioning.size() >= MAX_CACHED_VERSIONING) {
            Instant stale = Instant.now().minus(VERSIONING_CACHED);
            versioning.values().removeIf(entry -> entry.readAt().isBefore(stale));
            if (versioning.size() >= MAX_CACHED_VERSIONING) {
                versioning.clear();
            }
        }
        CachedVersioning cached = versioning.get(key);
        if (cached != null && cached.readAt().plus(VERSIONING_CACHED).isAfter(Instant.now())) {
            return cached.versioning();
        }
        ConfirmCardVersioning state;
        try {
            state = ConfirmCardVersioning.of(
                    bucketVersioningService.read(access, bucket).status());
        } catch (RuntimeException unreadable) {
            // A refused read must not stop the question, nor read as off: off offers a turn-on the storage may refuse.
            state = ConfirmCardVersioning.UNKNOWN;
            if (unreadable instanceof StorageException refused) {
                log.info(
                        "Versioning read failed for a card (connectionId={}): {}",
                        access.connection().getId(),
                        refused.summary());
            } else {
                log.warn(
                        "Versioning read failed for a card (connectionId={})",
                        access.connection().getId(),
                        unreadable);
            }
        }
        versioning.put(key, new CachedVersioning(state, Instant.now()));
        return state;
    }
}
