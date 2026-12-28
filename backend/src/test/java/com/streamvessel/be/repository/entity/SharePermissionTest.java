package com.streamvessel.be.repository.entity;

import static com.streamvessel.be.repository.entity.SharePermission.FULL;
import static com.streamvessel.be.repository.entity.SharePermission.READ;
import static com.streamvessel.be.repository.entity.SharePermission.WRITE;
import static com.streamvessel.be.repository.entity.SharePermission.WRITE_ONLY;
import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

class SharePermissionTest {

    @Test
    void writeOnlySitsBesideReadNotAboveOrBelowIt() {
        assertThat(WRITE_ONLY.covers(READ)).isFalse();
        assertThat(READ.covers(WRITE_ONLY)).isFalse();
        assertThat(WRITE.covers(WRITE_ONLY)).isTrue();
        assertThat(FULL.covers(WRITE_ONLY)).isTrue();
        assertThat(WRITE_ONLY.covers(WRITE)).isFalse();
    }

    @Test
    void theLowerOfTwoIsWhatBothAllow() {
        assertThat(SharePermission.lower(FULL, READ)).isEqualTo(READ);
        assertThat(SharePermission.lower(WRITE, WRITE_ONLY)).isEqualTo(WRITE_ONLY);
        assertThat(SharePermission.lower(READ, WRITE_ONLY)).isNull();
        assertThat(SharePermission.lower(null, FULL)).isNull();
    }

    @Test
    void theHigherOfTwoIsTheLeastLevelAllowingEither() {
        assertThat(SharePermission.higher(READ, FULL)).isEqualTo(FULL);
        assertThat(SharePermission.higher(WRITE_ONLY, null)).isEqualTo(WRITE_ONLY);
        assertThat(SharePermission.higher(READ, WRITE_ONLY)).isEqualTo(WRITE);
    }

    @Test
    void holdingTreatsNullAsNoAccess() {
        assertThat(SharePermission.holds(READ, null)).isTrue();
        assertThat(SharePermission.holds(null, READ)).isFalse();
        assertThat(SharePermission.holds(WRITE, WRITE_ONLY)).isTrue();
        assertThat(SharePermission.holds(WRITE_ONLY, READ)).isFalse();
    }
}
