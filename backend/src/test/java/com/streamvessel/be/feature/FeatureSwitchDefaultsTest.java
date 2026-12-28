package com.streamvessel.be.feature;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Properties;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.support.PropertiesLoaderUtils;
import org.springframework.mock.env.MockEnvironment;

/**
 * A switch's default in {@link FeatureSwitch} matches application.properties, read from
 * src/main/resources because the test tier's own file shadows it.
 */
class FeatureSwitchDefaultsTest {

    /** {@code ${APP_SOME_SWITCH:true}}: an environment variable, then the default. */
    private static final Pattern WITH_DEFAULT = Pattern.compile("\\$\\{[A-Z_]+:(true|false)}");

    @Test
    void everySwitchHasTheSameDefaultInTheEnumAndTheShippedProperties() throws Exception {
        Properties shipped = PropertiesLoaderUtils.loadProperties(
                new FileSystemResource("src/main/resources/application.properties"));

        for (FeatureSwitch featureSwitch : FeatureSwitch.values()) {
            String value = shipped.getProperty(featureSwitch.property());
            if (value == null) {
                // Not set in the file, so the enum's default is the one that applies.
                continue;
            }
            var matcher = WITH_DEFAULT.matcher(value.trim());
            assertThat(matcher.matches())
                    .as("%s=%s names an environment variable and a default", featureSwitch.property(), value)
                    .isTrue();
            assertThat(Boolean.parseBoolean(matcher.group(1)))
                    .as("default of %s", featureSwitch.property())
                    .isEqualTo(featureSwitch.isOn(new MockEnvironment()));
        }
    }
}
