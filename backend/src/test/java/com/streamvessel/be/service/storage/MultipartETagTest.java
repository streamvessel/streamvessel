package com.streamvessel.be.service.storage;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.junit.jupiter.api.Test;

/** Whether the object at a key is the one a known set of parts assembles into. */
class MultipartETagTest {

    private static final String PART_ONE = "5d41402abc4b2a76b9719d911017c592";
    private static final String PART_TWO = "7d793037a0760186574b0282f2f435e7";

    @Test
    void theEtagIsTheDigestOfThePartDigestsAndTheirCount() {
        assertThat(MultipartETag.of(List.of(new MultipartPart(1, PART_ONE))))
                .contains("62109206880d38a4010a98e11243924a-1");
        assertThat(MultipartETag.of(List.of(new MultipartPart(1, PART_ONE), new MultipartPart(2, PART_TWO))))
                .contains("065947336a2f2a95ba8899f3675c3be6-2");
    }

    /** S3 quotes an ETag in the header and the SDK keeps the quotes, so both forms have to work. */
    @Test
    void quotesAndCaseDoNotChangeTheAnswer() {
        assertThat(MultipartETag.matches(
                        "\"62109206880D38A4010A98E11243924A-1\"",
                        List.of(new MultipartPart(1, "\"" + PART_ONE.toUpperCase() + "\""))))
                .isTrue();
    }

    @Test
    void aDifferentFileWithTheSamePartCountDoesNotMatch() {
        assertThat(MultipartETag.matches("9ba1aed56ed8d47ef759822fb2b31ba8-1", List.of(new MultipartPart(1, PART_ONE))))
                .isFalse();
    }

    @Test
    void thePartsOrderChangesTheEtag() {
        assertThat(MultipartETag.of(List.of(new MultipartPart(2, PART_TWO), new MultipartPart(1, PART_ONE))))
                .isNotEqualTo(
                        MultipartETag.of(List.of(new MultipartPart(1, PART_ONE), new MultipartPart(2, PART_TWO))));
    }

    /** An SSE-KMS object, or a provider computing ETags its own way. */
    @Test
    void anEtagThatIsNotAnMd5CannotBeCheckedAndSoDoesNotMatch() {
        assertThat(MultipartETag.of(List.of(new MultipartPart(1, "not-an-md5"))))
                .isEmpty();
        assertThat(MultipartETag.of(List.of(new MultipartPart(1, "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"))))
                .isEmpty();
        assertThat(MultipartETag.matches("anything", List.of(new MultipartPart(1, "not-an-md5"))))
                .isFalse();
    }

    /** {@code S3Service.normaliseETag} strips W/ on the way in; this side has to agree. */
    @Test
    void aWeakEtagIsTheSameEtag() {
        assertThat(MultipartETag.matches(
                        "W/\"62109206880d38a4010a98e11243924a-1\"", List.of(new MultipartPart(1, PART_ONE))))
                .isTrue();
    }

    @Test
    void noPartsIsNotAnEtag() {
        assertThat(MultipartETag.of(List.of())).isEmpty();
        assertThat(MultipartETag.of(null)).isEmpty();
        assertThat(MultipartETag.matches(null, List.of(new MultipartPart(1, PART_ONE))))
                .isFalse();
    }
}
