package com.streamvessel.be.feature;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.stereotype.Component;

/**
 * Switched beans come and go with the same reading of a switch that the install config reports, so
 * no spelling leaves a feature reported on with its controller missing.
 */
class ConditionalOnSwitchTest {

    @Component
    @ConditionalOnSwitch(FeatureSwitch.AUTOMATIONS)
    static class OffWhenUnset {}

    @Component
    @ConditionalOnSwitch(FeatureSwitch.MAINTENANCE)
    static class OnWhenUnset {}

    private final ApplicationContextRunner runner =
            new ApplicationContextRunner().withUserConfiguration(OffWhenUnset.class, OnWhenUnset.class);

    @Test
    void unsetFollowsEachSwitchsDefault() {
        runner.run(context -> {
            assertThat(context).doesNotHaveBean(OffWhenUnset.class);
            assertThat(context).hasSingleBean(OnWhenUnset.class);
        });
    }

    @ParameterizedTest
    @ValueSource(strings = {"true", "on", "yes", "1"})
    void everySpellingOfOnRegistersTheBean(String on) {
        runner.withPropertyValues(
                        FeatureSwitch.AUTOMATIONS.property() + "=" + on,
                        FeatureSwitch.MAINTENANCE.property() + "=" + on)
                .run(context -> {
                    assertThat(context).hasSingleBean(OffWhenUnset.class);
                    assertThat(context).hasSingleBean(OnWhenUnset.class);
                });
    }

    @ParameterizedTest
    @ValueSource(strings = {"false", "off", "no", "0"})
    void everySpellingOfOffLeavesItOut(String off) {
        runner.withPropertyValues(
                        FeatureSwitch.AUTOMATIONS.property() + "=" + off,
                        FeatureSwitch.MAINTENANCE.property() + "=" + off)
                .run(context -> {
                    assertThat(context).doesNotHaveBean(OffWhenUnset.class);
                    assertThat(context).doesNotHaveBean(OnWhenUnset.class);
                });
    }
}
