package com.streamvessel.be.ingest;

import static org.assertj.core.api.Assertions.assertThat;

import com.streamvessel.be.service.storage.ProviderCapabilities;
import com.streamvessel.be.service.storage.ProviderCapabilities.Provider;
import org.junit.jupiter.api.Test;

class ProviderCapabilitiesTest {

    @Test
    void awsHonoursBothConditions() {
        ProviderCapabilities aws = ProviderCapabilities.of(Provider.of(true));

        assertThat(aws.honoursIfNoneMatch()).isTrue();
        assertThat(aws.honoursIfMatch()).isTrue();
    }

    /** Off by default: a condition a provider ignores would read as protection that is not there. */
    @Test
    void everyOtherProviderIsTrustedWithNeither() {
        ProviderCapabilities other = ProviderCapabilities.of(Provider.of(false));

        assertThat(other.honoursIfNoneMatch()).isFalse();
        assertThat(other.honoursIfMatch()).isFalse();
    }
}
