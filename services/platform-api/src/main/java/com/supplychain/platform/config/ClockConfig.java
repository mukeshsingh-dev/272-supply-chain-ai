package com.supplychain.platform.config;

import java.time.Clock;
import java.time.ZoneId;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/** The business calendar: "today" for delivery dates is the planners' local day, not the server's UTC day. */
@Configuration
public class ClockConfig {
    @Bean
    Clock clock(@Value("${platform.time-zone:America/Los_Angeles}") String zone) {
        return Clock.system(ZoneId.of(zone));
    }
}
