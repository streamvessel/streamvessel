package com.streamvessel.be.service.storage.changes;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import com.streamvessel.be.service.storage.changes.ChangeDetector.Result;
import com.streamvessel.be.service.storage.changes.ChangeDetector.Seen;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

class ChangeDetectorTest {

    private static final Instant T0 = Instant.parse("2026-11-05T12:00:00Z");

    /** Later than every file time below, unless a test passes its own clock. */
    private static final Instant NOW = T0.plus(Duration.ofDays(1));

    private static S3ObjectBrief file(String key, long size, Instant lastModified) {
        return new S3ObjectBrief("bucket", key, size, Date.from(lastModified));
    }

    private static S3ObjectBrief file(String key, Instant lastModified) {
        return file(key, 10, lastModified);
    }

    private static Instant at(long minutes) {
        return T0.plus(Duration.ofMinutes(minutes));
    }

    private static Result baseline(List<S3ObjectBrief> page) {
        ChangeDetector detector = ChangeDetector.baseline(NOW);
        detector.accept(page);
        return detector.result();
    }

    /** A baseline that saw seed.txt at {@link #T0}. */
    private static Result seeded() {
        return baseline(List.of(file("seed.txt", at(0))));
    }

    private static Result check(Result previous, List<S3ObjectBrief> page) {
        ChangeDetector detector = ChangeDetector.start(previous.floor(), previous.seen(), NOW);
        detector.accept(page);
        return detector.result();
    }

    private static List<String> keys(Result result) {
        return result.newFiles().stream().map(S3ObjectBrief::getKey).toList();
    }

    @Test
    void baselineReportsNothingAndRemembersFilesWithinTheOverlapOfTheNewest() {
        Result result = baseline(List.of(
                file("old.txt", at(-60)),
                file("edge.txt", at(-15)),
                file("recent.txt", at(-5)),
                file("new.txt", at(0))));

        assertThat(result.newFiles()).isEmpty();
        assertThat(result.floor()).isEqualTo(at(-15));
        assertThat(result.seen()).extracting(Seen::lastModified).containsExactly(at(0), at(-5), at(-15));
    }

    @Test
    void baselineOfAFolderWithFilesSendsNothingOnTheNextUnchangedCheck() {
        List<S3ObjectBrief> listing = List.of(file("a.txt", at(-5)), file("b.txt", at(0)));
        Result first = baseline(listing);

        Result second = check(first, listing);

        assertThat(second.newFiles()).isEmpty();
        assertThat(second.floor()).isEqualTo(first.floor());
        assertThat(second.seen()).isEqualTo(first.seen());
    }

    @Test
    void emptyFolderBaselineLeavesNoFloorSoTheFirstFileCounts() {
        Result first = baseline(List.of());
        assertThat(first.floor()).isNull();
        assertThat(first.seen()).isEmpty();

        Result second = check(first, List.of(file("first.txt", at(-600))));

        assertThat(keys(second)).containsExactly("first.txt");
        assertThat(second.floor()).isEqualTo(at(-615));
    }

    @Test
    void emptyFolderStaysWithoutAFloorUntilAFileArrives() {
        Result result = check(baseline(List.of()), List.of());

        assertThat(result.newFiles()).isEmpty();
        assertThat(result.floor()).isNull();
        assertThat(result.seen()).isEmpty();
    }

    @Test
    void newFileIsReportedOnce() {
        Result first = baseline(List.of(file("a.txt", at(0))));

        Result second = check(first, List.of(file("a.txt", at(0)), file("b.txt", at(5))));
        assertThat(keys(second)).containsExactly("b.txt");

        Result third = check(second, List.of(file("a.txt", at(0)), file("b.txt", at(5))));
        assertThat(third.newFiles()).isEmpty();
    }

    @Test
    void replacedFileIsReportedAgain() {
        Result first = baseline(List.of(file("a.txt", at(0))));

        Result second = check(first, List.of(file("a.txt", 20, at(3))));

        assertThat(keys(second)).containsExactly("a.txt");
        assertThat(second.newFiles().getFirst().getSize()).isEqualTo(20);
    }

    @Test
    void sameKeyAndTimeWithANewSizeIsANewFile() {
        Result first = baseline(List.of(file("a.txt", 10, at(0))));

        assertThat(keys(check(first, List.of(file("a.txt", 11, at(0)))))).containsExactly("a.txt");
    }

    @Test
    void newFilesAreSortedOldestFirstThenByKey() {
        Result first = seeded();

        Result second = check(first, List.of(file("z.txt", at(2)), file("b.txt", at(3)), file("a.txt", at(3))));

        assertThat(keys(second)).containsExactly("z.txt", "a.txt", "b.txt");
    }

    @Test
    void uploadStampedBeforeTheNewestSentFileButWithinTheOverlapIsCaught() {
        Result first = seeded();
        Result second = check(first, List.of(file("seed.txt", at(0)), file("quick.txt", at(20))));
        assertThat(keys(second)).containsExactly("quick.txt");
        assertThat(second.floor()).isEqualTo(at(5));

        // A multipart upload started at minute 10 completes after quick.txt was sent.
        Result third = check(
                second, List.of(file("seed.txt", at(0)), file("quick.txt", at(20)), file("multipart.bin", at(10))));

        assertThat(keys(third)).containsExactly("multipart.bin");
    }

    /** Known gap: an upload stamped more than OVERLAP before the newest sent file is missed. */
    @Test
    void uploadStampedMoreThanTheOverlapBeforeTheNewestSentFileIsMissed() {
        Result first = seeded();
        Result second = check(first, List.of(file("quick.txt", at(30))));
        assertThat(second.floor()).isEqualTo(at(15));

        Result third = check(second, List.of(file("quick.txt", at(30)), file("slow.bin", at(14))));

        assertThat(third.newFiles()).isEmpty();
    }

    @Test
    void pagesAreCombinedIntoOneCheck() {
        Result first = seeded();
        ChangeDetector detector = ChangeDetector.start(first.floor(), first.seen(), NOW);

        detector.accept(List.of(file("a.txt", at(4)), file("seed.txt", at(0))));
        detector.accept(List.of());
        detector.accept(List.of(file("b.txt", at(2))));
        Result result = detector.result();

        assertThat(keys(result)).containsExactly("b.txt", "a.txt");
        assertThat(result.floor()).isEqualTo(at(-11));
    }

    @Test
    void sameObjectOnTwoPagesIsReportedOnce() {
        Result first = seeded();
        ChangeDetector detector = ChangeDetector.start(first.floor(), first.seen(), NOW);

        detector.accept(List.of(file("a.txt", at(4))));
        detector.accept(List.of(file("a.txt", at(4))));

        assertThat(keys(detector.result())).containsExactly("a.txt");
    }

    @Test
    void baselineAcrossPagesPrunesFilesTheNewestHasLeftBehind() {
        ChangeDetector detector = ChangeDetector.baseline(NOW);

        detector.accept(List.of(file("a.txt", at(0)), file("b.txt", at(-10))));
        detector.accept(List.of(file("c.txt", at(30))));
        detector.accept(List.of(file("d.txt", at(20)), file("e.txt", at(10))));
        Result result = detector.result();

        assertThat(result.floor()).isEqualTo(at(15));
        assertThat(result.seen()).extracting(Seen::lastModified).containsExactly(at(30), at(20));
    }

    @Test
    void baselineRemembersAnObjectListedOnTwoPagesOnce() {
        ChangeDetector detector = ChangeDetector.baseline(NOW);

        detector.accept(List.of(file("a.txt", at(0))));
        detector.accept(List.of(file("a.txt", at(0))));

        assertThat(detector.result().seen()).hasSize(1);
    }

    @Test
    void folderMarkersAreNeverFiles() {
        Result first = seeded();

        Result second = check(
                first,
                List.of(
                        file("photos/", 0, at(5)),
                        file("photos/a.jpg", at(5)),
                        file("not-a-marker/", 3, at(5)),
                        file("empty.txt", 0, at(5))));

        assertThat(keys(second)).containsExactly("empty.txt", "not-a-marker/", "photos/a.jpg");
    }

    @Test
    void folderMarkerAloneLeavesABaselineEmpty() {
        Result result = baseline(List.of(file("photos/", 0, at(0))));

        assertThat(result.floor()).isNull();
        assertThat(result.seen()).isEmpty();
    }

    @Test
    void objectsWithoutALastModifiedTimeAreSkipped() {
        S3ObjectBrief undated = new S3ObjectBrief("bucket", "undated.txt", 10L, null);

        assertThat(baseline(List.of(undated)).floor()).isNull();

        Result first = seeded();
        Result second = check(first, List.of(undated, file("dated.txt", at(1))));
        assertThat(keys(second)).containsExactly("dated.txt");
    }

    @Test
    void rememberedEntriesBelowTheNextFloorAreForgotten() {
        Result first = seeded();

        Result second = check(first, List.of(file("later.txt", at(60))));

        assertThat(second.floor()).isEqualTo(at(45));
        assertThat(second.seen()).extracting(Seen::lastModified).containsExactly(at(60));
    }

    @Test
    void floorNeverGoesDown() {
        Result first = baseline(List.of(file("seed.txt", at(60))));
        assertThat(first.floor()).isEqualTo(at(45));

        // Older than the newest seen, so its own floor would be lower.
        Result second = check(first, List.of(file("seed.txt", at(60)), file("late.bin", at(50))));

        assertThat(keys(second)).containsExactly("late.bin");
        assertThat(second.floor()).isEqualTo(at(45));
    }

    @Test
    void floorStaysWhenNothingIsNew() {
        Result first = seeded();

        assertThat(check(first, List.of()).floor()).isEqualTo(first.floor());
    }

    @Test
    void capKeepsTheNewestAndRaisesTheFloor() {
        List<S3ObjectBrief> page = new ArrayList<>();
        // 600 files a second apart, all within the overlap.
        IntStream.range(0, 600).forEach(i -> page.add(file("f" + i, T0.plusSeconds(i))));

        Result result = baseline(page);

        assertThat(result.seen()).hasSize(ChangeDetector.MAX_SEEN);
        assertThat(result.floor()).isEqualTo(T0.plusSeconds(100));
        assertThat(result.seen().getLast().lastModified()).isEqualTo(T0.plusSeconds(100));
    }

    @Test
    void capKeepsEveryTieAtTheCutoff() {
        List<S3ObjectBrief> page = new ArrayList<>();
        IntStream.range(0, 450).forEach(i -> page.add(file("new" + i, T0.plusSeconds(60 + i))));
        IntStream.range(0, 100).forEach(i -> page.add(file("tie" + i, T0.plusSeconds(30))));
        IntStream.range(0, 10).forEach(i -> page.add(file("old" + i, T0.plusSeconds(i))));

        Result result = baseline(page);

        assertThat(result.seen()).hasSize(550);
        assertThat(result.floor()).isEqualTo(T0.plusSeconds(30));
    }

    @Test
    void capOnALaterCheckStillPreventsRepeats() {
        Result first = seeded();
        List<S3ObjectBrief> listing = new ArrayList<>();
        IntStream.range(0, 700).forEach(i -> listing.add(file("f" + i, at(1).plusSeconds(i))));

        Result second = check(first, listing);
        assertThat(second.newFiles()).hasSize(700);
        assertThat(second.seen()).hasSize(ChangeDetector.MAX_SEEN);

        Result third = check(second, listing);
        assertThat(third.newFiles()).isEmpty();
    }

    @Test
    void futureStampedFileIsReportedOnceButCannotLiftTheFloorPastTheClock() {
        Instant now = at(10);
        ChangeDetector baseline = ChangeDetector.baseline(now);
        baseline.accept(List.of(file("seed.txt", at(0))));
        Result first = baseline.result();

        // Stamped by a provider clock running a day fast.
        S3ObjectBrief skewed = file("skewed.txt", at(1440));
        ChangeDetector second = ChangeDetector.start(first.floor(), first.seen(), now);
        second.accept(List.of(file("seed.txt", at(0)), skewed));
        Result afterSkew = second.result();
        assertThat(keys(afterSkew)).containsExactly("skewed.txt");
        assertThat(afterSkew.floor()).isEqualTo(at(-5));

        // A real upload is still above the floor; the skewed file is not reported again.
        ChangeDetector third = ChangeDetector.start(afterSkew.floor(), afterSkew.seen(), at(20));
        third.accept(List.of(file("seed.txt", at(0)), skewed, file("real.txt", at(15))));
        assertThat(keys(third.result())).containsExactly("real.txt");
    }

    @Test
    void baselineWithAFutureStampedFileSetsTheFloorFromTheClock() {
        ChangeDetector baseline = ChangeDetector.baseline(at(0));
        baseline.accept(List.of(file("skewed.txt", at(1440)), file("recent.txt", at(-5))));
        Result first = baseline.result();

        assertThat(first.floor()).isEqualTo(at(-15));
        assertThat(first.seen()).extracting(Seen::lastModified).containsExactly(at(1440), at(-5));

        Result second =
                check(first, List.of(file("skewed.txt", at(1440)), file("recent.txt", at(-5)), file("new.txt", at(1))));
        assertThat(keys(second)).containsExactly("new.txt");
    }

    @Test
    void storedFloorAheadOfTheClockIsPulledBackToIt() {
        S3ObjectBrief skewed = file("skewed.txt", at(1440));
        Seen known = new Seen(ChangeDetector.fingerprint("skewed.txt", at(1440).toEpochMilli(), 10), at(1440));
        ChangeDetector detector = ChangeDetector.start(at(1425), List.of(known), at(0));
        detector.accept(List.of(skewed, file("real.txt", at(0))));

        Result result = detector.result();
        assertThat(keys(result)).containsExactly("real.txt");
        assertThat(result.floor()).isEqualTo(at(0));
    }

    @Test
    void providerRunningADayFastHasEveryUploadReportedOnce() {
        Duration skew = Duration.ofDays(1);
        ChangeDetector baseline = ChangeDetector.baseline(at(0));
        baseline.accept(List.of(file("a.txt", at(0).plus(skew))));
        Result state = baseline.result();

        List<S3ObjectBrief> listing = new ArrayList<>(List.of(file("a.txt", at(0).plus(skew))));
        for (int minute = 5; minute <= 15; minute += 5) {
            S3ObjectBrief upload = file("f" + minute + ".txt", at(minute).plus(skew));
            listing.add(upload);
            ChangeDetector check = ChangeDetector.start(state.floor(), state.seen(), at(minute));
            check.accept(listing);
            state = check.result();

            assertThat(keys(state)).containsExactly(upload.getKey());
            assertThat(state.floor()).isEqualTo(at(minute).minus(ChangeDetector.OVERLAP));
        }
    }

    @Test
    void capNeverLiftsTheFloorPastTheClock() {
        Instant now = at(0);
        ChangeDetector baseline = ChangeDetector.baseline(now);
        baseline.accept(IntStream.range(0, 600)
                .mapToObj(i -> file("f" + i, at(60).plusSeconds(i)))
                .toList());
        Result result = baseline.result();

        // All files are past the clock, so they tie at it and are all kept.
        assertThat(result.seen()).hasSize(600);
        assertThat(result.floor()).isEqualTo(now);
    }

    @Test
    void fingerprintIsTheFirstEightBytesOfTheDigest() {
        // From Python's hashlib.
        long expected = -6327409562054041465L;

        assertThat(ChangeDetector.fingerprint("a.txt", 1000, 10)).isEqualTo(expected);
        assertThat(ChangeDetector.fingerprint("a.txt", 1001, 10)).isNotEqualTo(expected);
        assertThat(ChangeDetector.fingerprint("a.txt", 1000, 11)).isNotEqualTo(expected);
        assertThat(ChangeDetector.fingerprint("a.txt1", 1000, 10)).isNotEqualTo(expected);
    }

    @Test
    void stateResumedFromPackedBytesSendsNothingTwice() {
        Result first = baseline(List.of(file("a.txt", at(0))));
        List<Seen> stored = SeenCodec.unpack(SeenCodec.pack(first.seen()));

        ChangeDetector detector = ChangeDetector.start(first.floor(), stored, NOW);
        detector.accept(List.of(file("a.txt", at(0))));

        assertThat(detector.result().newFiles()).isEmpty();
    }
}
