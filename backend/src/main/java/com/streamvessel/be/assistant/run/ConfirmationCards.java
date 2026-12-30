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
import com.streamvessel.be.assistant.run.ConfirmChangeArgs.StorageClassChange;
import com.streamvessel.be.assistant.run.ConfirmChangeArgs.Weight;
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
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Collectors;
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

    /**
     * {@code sentTo} names the AI service that receives what the assistant reads ("Work (Claude) ·
     * Anthropic"). An unreachable connection gets no card.
     */
    ConfirmChangeArgs card(User user, ClassifiedCall classified, CardQuestion question, String sentTo) {
        ConnectionAccess access = connectionShareService.resolveAccess(user, classified.connectionId());
        Draft draft =
                switch (question) {
                    case CardQuestion.ReadBucket read -> readCard(read, sentTo);
                    case CardQuestion.CopyOut copy -> copyCard(copy, sentTo);
                    case CardQuestion.LoseData loss -> lossCard(user, access, loss);
                    case CardQuestion.ChangeStorageClass change -> storageClassCard(change);
                };
        ConfirmChangeArgs.ConfirmChangeArgsBuilder card = draft.card();
        List<List<CardText>> lines = new ArrayList<>();
        draft.consequences().forEach(line -> lines.add(weighted(line, Weight.STRONG)));
        if (!access.owner()) {
            lines.add(weighted(sharedLine(card.build().kind(), versioningRequests.ownerName(access)), Weight.STRONG));
        }
        if (draft.reason() != null) {
            lines.add(weighted(draft.reason(), Weight.MUTED));
        }
        return card.confirmationId(UUID.randomUUID().toString())
                .toolCallId(classified.call().id())
                .lines(lines.isEmpty() ? null : lines)
                .build();
    }

    /**
     * A card before its lines are put together: {@code consequences} say what is lost or shared,
     * {@code reason} (or null) why. The line about a shared connection goes between them.
     */
    private record Draft(
            ConfirmChangeArgs.ConfirmChangeArgsBuilder card,
            List<List<CardText>> consequences,
            List<CardText> reason) {}

    private static List<CardText> weighted(List<CardText> line, Weight weight) {
        return line.stream().map(part -> part.weighted(weight)).toList();
    }

    /**
     * What Allow covers beyond the calls the card lists: the same kind of change in the same buckets,
     * until the user's next message ({@code AssistantThread#allowChange}).
     */
    private static List<CardText> footnote(String others, CardText... places) {
        List<CardText> footnote = new ArrayList<>(List.of(CardText.text("Covers the other " + others + " ")));
        for (int place = 0; place < places.length; place++) {
            if (place > 0) {
                footnote.add(CardText.text(" to "));
            }
            footnote.add(places[place]);
        }
        footnote.add(CardText.text(" for this request. Your next message asks again."));
        return footnote;
    }

    /** On a shared connection: whose files these are, and that a change reaches the owner too. */
    private static List<CardText> sharedLine(CardKind kind, String owner) {
        List<CardText> line = new ArrayList<>(List.of(CardText.text("These are "), CardText.value(owner)));
        switch (kind) {
            case DELETE ->
                line.addAll(List.of(
                        CardText.text("'s files. Deleting them deletes them for "),
                        CardText.value(owner),
                        CardText.text(" too.")));
            case OVERWRITE ->
                line.addAll(List.of(
                        CardText.text("'s files. Replacing them replaces them for "),
                        CardText.value(owner),
                        CardText.text(" too.")));
            case MOVE ->
                line.addAll(List.of(
                        CardText.text("'s files. Moving them moves them for "),
                        CardText.value(owner),
                        CardText.text(" too.")));
            default -> line.add(CardText.text("'s files, shared with you."));
        }
        return line;
    }

    private static CardText bucket(UUID connectionId, String bucket) {
        return CardText.value(bucket, new CardPlace(connectionId, bucket, ""));
    }

    private static Draft readCard(CardQuestion.ReadBucket read, String sentTo) {
        List<CardQuestion.BucketPlace> buckets = read.buckets();
        boolean one = buckets.size() == 1;
        List<CardText> title = new ArrayList<>(List.of(CardText.text("Let the assistant read ")));
        List<CardText> allowed;
        CardList list = null;
        if (one) {
            CardQuestion.BucketPlace only = buckets.getFirst();
            title.add(bucket(only.connectionId(), only.bucket()));
            allowed = List.of(
                    CardText.text("Allowed: the assistant may read "),
                    bucket(only.connectionId(), only.bucket()),
                    CardText.text("."));
        } else {
            title.add(CardText.text("these " + count(buckets.size(), "bucket")));
            allowed =
                    List.of(CardText.text("Allowed: the assistant may read " + count(buckets.size(), "bucket") + "."));
            list = new CardList(
                    buckets.stream()
                            .map(place -> bucket(place.connectionId(), place.bucket()))
                            .toList(),
                    0);
        }
        title.add(CardText.text("?"));
        return new Draft(
                ConfirmChangeArgs.builder()
                        .kind(CardKind.READ)
                        .tone(CardTone.INFO)
                        .title(title)
                        .list(list)
                        .choices(List.of(
                                CardChoice.answeredIn(ALLOW, "Allow reading", ChoiceStyle.PRIMARY, allowed),
                                new CardChoice(
                                        DENY, "Don't allow", ChoiceStyle.PLAIN, "Not allowed. Nothing was read."))),
                List.of(List.of(
                        CardText.text("File names and contents it reads there are sent to "),
                        CardText.value(sentTo),
                        CardText.text("."))),
                List.of(CardText.text((one ? "Asked once for this bucket." : "Asked once for each bucket.")
                        + " You can stop it in settings, but what was sent stays sent.")));
    }

    private static Draft copyCard(CardQuestion.CopyOut copy, String sentTo) {
        String verb = copy.move() ? "Move" : "Copy";
        UUID connectionId = copy.connectionId();
        List<List<CardText>> consequences = new ArrayList<>();
        List<CardText> reason = null;
        boolean exposed = copy.destinationExposure() != PublicBucketCheck.Exposure.PRIVATE;
        if (copy.destinationExposure() == PublicBucketCheck.Exposure.PUBLIC) {
            consequences.add(List.of(
                    CardText.text("Anyone on the internet can open files in "),
                    bucket(connectionId, copy.destination()),
                    CardText.text(".")));
        } else if (exposed) {
            consequences.add(List.of(
                    bucket(connectionId, copy.destination()),
                    CardText.text(" may be open to anyone on the internet.")));
            reason = List.of(CardText.text("Stream Vessel could not check."));
        }
        if (copy.sourceUnread()) {
            consequences.add(List.of(
                    CardText.text("The assistant may not read "),
                    bucket(connectionId, copy.source()),
                    CardText.text(". Once these files are in "),
                    bucket(connectionId, copy.destination()),
                    CardText.text(", it can read them and send them to "),
                    CardText.value(sentTo),
                    CardText.text(".")));
        }
        return new Draft(
                ConfirmChangeArgs.builder()
                        .kind(CardKind.COPY)
                        .tone(exposed ? CardTone.DANGER : CardTone.WARN)
                        .title(List.of(
                                CardText.text(verb + " " + amount(copy.items()) + " from "),
                                bucket(connectionId, copy.source()),
                                CardText.text(" to "),
                                bucket(connectionId, copy.destination()),
                                CardText.text("?")))
                        .list(list(connectionId, copy.source(), copy.items()))
                        .footnote(footnote(
                                (copy.move() ? "moves" : "copies") + " from",
                                bucket(connectionId, copy.source()),
                                bucket(connectionId, copy.destination())))
                        .choices(List.of(
                                CardChoice.answeredIn(
                                        ALLOW,
                                        verb,
                                        exposed ? ChoiceStyle.DANGER : ChoiceStyle.PRIMARY,
                                        List.of(
                                                CardText.text("Allowed: " + verb.toLowerCase(Locale.ROOT) + " to "),
                                                bucket(connectionId, copy.destination()),
                                                CardText.text("."))),
                                new CardChoice(
                                        DENY,
                                        "Don't " + verb.toLowerCase(Locale.ROOT),
                                        ChoiceStyle.PLAIN,
                                        copy.move() ? "Not moved." : "Not copied."))),
                consequences,
                reason);
    }

    /** Why a change cannot be undone, from the versioning of the bucket that loses data. */
    private static List<CardText> versioningReason(ConfirmCardVersioning state) {
        return List.of(CardText.text(
                switch (state) {
                    case NOT_SUPPORTED -> "This storage cannot keep old versions of files.";
                    case NOT_REPORTED -> "This storage does not say whether it keeps old versions of files.";
                    case UNKNOWN -> "Stream Vessel could not check whether this bucket keeps old versions.";
                    default -> "This bucket keeps no old versions of files.";
                }));
    }

    private Draft lossCard(User user, ConnectionAccess access, CardQuestion.LoseData loss) {
        ClassifiedCall classified = loss.call();
        ChangeArguments args = classified.arguments();
        UUID connectionId = classified.connectionId();
        ChangeAction action = classified.action();
        // The bucket that loses data: the destination of a copy or move that overwrites, else the one changed.
        String affected = args.copiesOrMoves() && (args.overwrite() || action == ChangeAction.OVERWRITE)
                ? args.destinationBucket()
                : args.sourceBucket();
        ConfirmCardVersioning state =
                action == ChangeAction.ABORT_UPLOADS ? null : versioningOf(user, access, affected);
        // "may be gone for good" where the versioning could not be read.
        boolean unsure = state == ConfirmCardVersioning.UNKNOWN || state == ConfirmCardVersioning.NOT_REPORTED;
        String lost = unsure ? "may be gone for good" : "cannot be brought back";
        // The keys and folders named are the source's, a copy's or move's included.
        String listed = args.sourceBucket();
        CardList list = list(connectionId, listed, loss.items());
        String amount = amount(loss.items());
        List<CardText> title = new ArrayList<>();
        List<List<CardText>> consequences = new ArrayList<>();
        List<CardText> reason = state == null ? null : versioningReason(state);
        List<CardFact> facts = new ArrayList<>();
        List<CardText> footnote;
        CardKind kind;
        String allowLabel;
        String denyLabel;
        // The Allow line, and the same line without the bucket for after versioning is turned on there.
        List<CardText> allowed;
        List<CardText> allowedOnceVersioned;
        String denied = "Nothing was changed.";
        switch (action) {
            case DELETE -> {
                kind = CardKind.DELETE;
                title.add(CardText.text("Delete " + amount + " from "));
                title.add(bucket(connectionId, affected));
                consequences.add(List.of(CardText.text("Deleted files " + lost + ".")));
                allowLabel = "Delete";
                denyLabel = "Don't delete";
                allowed = List.of(
                        CardText.text("Allowed: delete " + amount + " from "),
                        bucket(connectionId, affected),
                        CardText.text("."));
                allowedOnceVersioned = List.of(CardText.text("Allowed: delete " + amount + "."));
                denied = "Not deleted. " + denied;
                contents(loss).ifPresent(contents -> facts.add(new CardFact("", contents)));
                footnote = footnote("deletes in", bucket(connectionId, affected));
            }
            case MOVE -> {
                kind = CardKind.MOVE;
                String destination = args.destinationBucket();
                title.add(CardText.text("Move " + amount + " from "));
                title.add(bucket(connectionId, args.sourceBucket()));
                title.add(CardText.text(" to "));
                title.add(bucket(connectionId, destination));
                if (args.overwrite()) {
                    title.add(CardText.text(" and replace files there"));
                    consequences.add(List.of(
                            CardText.text("Files in "),
                            bucket(connectionId, destination),
                            CardText.text(" with the same names are replaced and " + lost + ".")));
                    allowLabel = "Move and replace";
                } else {
                    consequences.add(List.of(
                            CardText.text("Once moved, they are no longer in "),
                            bucket(connectionId, args.sourceBucket()),
                            CardText.text(".")));
                    allowLabel = "Move";
                }
                denyLabel = "Don't move";
                allowed = List.of(
                        CardText.text("Allowed: move " + amount + " to "),
                        bucket(connectionId, destination),
                        CardText.text("."));
                allowedOnceVersioned = List.of(CardText.text("Allowed: move " + amount + "."));
                denied = "Not moved. " + denied;
                contents(loss).ifPresent(contents -> facts.add(new CardFact("", contents)));
                footnote = footnote(
                        "moves from", bucket(connectionId, args.sourceBucket()), bucket(connectionId, destination));
            }
            case ABORT_UPLOADS -> {
                kind = CardKind.ABORT_UPLOADS;
                String uploads = count(loss.items().size(), "unfinished upload");
                title.add(CardText.text("Discard " + uploads + " in "));
                title.add(bucket(connectionId, affected));
                consequences.add(
                        List.of(
                                CardText.text(
                                        "The parts already uploaded are deleted. An upload still running will fail and must start again.")));
                reason = List.of(CardText.text("Finished files are not touched."));
                allowLabel = "Discard";
                denyLabel = "Keep them";
                allowed = List.of(CardText.text("Allowed: discard " + uploads + "."));
                allowedOnceVersioned = allowed;
                denied = "Kept.";
                footnote = footnote("unfinished uploads discarded in", bucket(connectionId, affected));
            }
            default -> {
                kind = CardKind.OVERWRITE;
                // One file written in place is named in the title: a list would repeat it.
                boolean named = !args.copiesOrMoves() && loss.items().size() == 1;
                CardText replaced = named ? CardText.value(loss.items().getFirst()) : CardText.text(amount);
                title.add(CardText.text("Replace "));
                if (named) {
                    title.add(CardText.value(
                            loss.items().getFirst(),
                            new CardPlace(connectionId, affected, loss.items().getFirst())));
                    list = null;
                } else {
                    title.add(CardText.text(amount));
                }
                title.add(CardText.text(" in "));
                title.add(bucket(connectionId, affected));
                if (args.copiesOrMoves()) {
                    title.add(CardText.text(loss.items().size() == 1 ? " with a copy from " : " with copies from "));
                    title.add(bucket(connectionId, args.sourceBucket()));
                }
                consequences.add(List.of(CardText.text("The current contents " + lost + ".")));
                allowLabel = "Replace";
                denyLabel = "Don't replace";
                allowed = List.of(
                        CardText.text("Allowed: replace "),
                        replaced,
                        CardText.text(" in "),
                        bucket(connectionId, affected),
                        CardText.text("."));
                allowedOnceVersioned = List.of(CardText.text("Allowed: replace "), replaced, CardText.text("."));
                denied = "Not replaced. " + denied;
                footnote = footnote("replacements in", bucket(connectionId, affected));
            }
        }
        title.add(CardText.text("?"));
        List<CardOffer> offers = new ArrayList<>();
        if (state != null && canTurnOnVersioning(access, affected, state)) {
            offers.add(new CardOffer(OfferType.TURN_ON_VERSIONING, connectionId, affected, null, allowedOnceVersioned));
        }
        if (state != null && state.canBeTurnedOn() && versioningRequests.offered(access, affected)) {
            offers.add(new CardOffer(
                    OfferType.ASK_OWNER, connectionId, affected, versioningRequests.ownerName(access), null));
        }
        return new Draft(
                ConfirmChangeArgs.builder()
                        .kind(kind)
                        .tone(CardTone.DANGER)
                        .title(title)
                        .facts(facts.isEmpty() ? null : facts)
                        .list(list)
                        .offers(offers.isEmpty() ? null : offers)
                        .footnote(footnote)
                        .choices(List.of(
                                CardChoice.answeredIn(ALLOW, allowLabel, ChoiceStyle.DANGER, allowed),
                                new CardChoice(DENY, denyLabel, ChoiceStyle.PLAIN, denied))),
                consequences,
                reason);
    }

    /** What folders hold, when the card names folders: "6,400 files · 12.8 GB". Keys are counted in the title. */
    private static Optional<String> contents(CardQuestion.LoseData loss) {
        List<String> parts = new ArrayList<>();
        if (loss.folders() > 0 && loss.objects() != null) {
            parts.add(count(loss.objects(), "file"));
        }
        if (loss.bytes() != null) {
            parts.add(size(loss.bytes()));
        }
        return parts.isEmpty() ? Optional.empty() : Optional.of(String.join(" · ", parts));
    }

    private static Draft storageClassCard(CardQuestion.ChangeStorageClass change) {
        List<String> keys = change.keys();
        boolean one = keys.size() == 1;
        String files = count(keys.size(), "file");
        List<String> targets = change.changes().stream()
                .map(CardQuestion.ClassChange::to)
                .distinct()
                .toList();
        String target = targets.size() == 1 ? CardText.shown(targets.getFirst()) : null;
        return new Draft(
                ConfirmChangeArgs.builder()
                        .kind(CardKind.STORAGE_CLASS)
                        .tone(CardTone.WARN)
                        .title(List.of(
                                CardText.text("Change the storage class of " + files + " in "),
                                bucket(change.connectionId(), change.bucket()),
                                CardText.text("?")))
                        .facts(List.of(classFact(change, targets)))
                        .storageClass(target == null ? null : new StorageClassChange(sameFrom(change), target))
                        .list(list(change.connectionId(), change.bucket(), keys))
                        .footnote(footnote("storage class changes in", bucket(change.connectionId(), change.bucket())))
                        .choices(List.of(
                                new CardChoice(
                                        ALLOW,
                                        "Change storage class",
                                        ChoiceStyle.PRIMARY,
                                        target == null
                                                ? "Allowed: change the storage class of " + files + "."
                                                : "Allowed: change " + files + " to " + target + "."),
                                new CardChoice(
                                        DENY, "Keep current class", ChoiceStyle.PLAIN, "Kept the current class."))),
                List.of(List.of(
                        CardText.text("This can change how fast " + (one ? "this file opens" : "these files open")
                                + " and what your storage provider charges."))),
                List.of(CardText.text("In some storage classes a file must be restored before it opens, which can take"
                        + " hours. Your provider may also charge to read files, or to change or delete them early.")));
    }

    /** The class every file listed is in now; null when they differ or one could not be read. */
    private static String sameFrom(CardQuestion.ChangeStorageClass change) {
        List<String> from = change.changes().stream()
                .map(CardQuestion.ClassChange::from)
                .distinct()
                .toList();
        return from.size() == 1 && from.getFirst() != null ? CardText.shown(from.getFirst()) : null;
    }

    /**
     * "Storage class: STANDARD → GLACIER" from the classes read for the files listed; "several classes"
     * when they differ. Only the new class when any could not be read.
     */
    private static CardFact classFact(CardQuestion.ChangeStorageClass change, List<String> targets) {
        String to = targets.stream().map(CardText::shown).collect(Collectors.joining(", "));
        if (targets.size() > 1) {
            return new CardFact("New storage classes", to);
        }
        List<String> from = change.changes().stream()
                .map(CardQuestion.ClassChange::from)
                .distinct()
                .toList();
        if (from.contains(null)) {
            return new CardFact("New storage class", to);
        }
        return new CardFact(
                "Storage class", (from.size() == 1 ? CardText.shown(from.getFirst()) : "several classes") + " → " + to);
    }

    /** "8 folders", "1 folder and 2 files", "3 files"; "files" when none were named. */
    static String amount(List<String> items) {
        long folders = items.stream().filter(item -> item.endsWith("/")).count();
        long files = items.size() - folders;
        if (folders > 0 && files > 0) {
            return count(folders, "folder") + " and " + count(files, "file");
        }
        if (folders > 0) {
            return count(folders, "folder");
        }
        return files == 0 ? "files" : count(files, "file");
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

    /** Versioning is on in every bucket where {@code classified} loses data. Unfinished uploads are never versioned. */
    boolean undoable(User user, ClassifiedCall classified) {
        if (classified.action() == ChangeAction.ABORT_UPLOADS || classified.connectionId() == null) {
            return false;
        }
        ConnectionAccess access = connectionShareService
                .findAccess(user, classified.connectionId())
                .orElse(null);
        List<String> losing = classified.bucketsLosingData();
        if (access == null || losing.isEmpty()) {
            return false;
        }
        return losing.stream()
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
