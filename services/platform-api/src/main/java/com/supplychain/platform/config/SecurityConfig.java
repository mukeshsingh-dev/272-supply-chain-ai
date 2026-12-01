package com.supplychain.platform.config;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.supplychain.platform.api.IdempotencyFilter;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.convert.converter.Converter;
import org.springframework.http.HttpStatus;
import org.springframework.security.authentication.AbstractAuthenticationToken;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.method.configuration.EnableMethodSecurity;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.oauth2.core.OAuth2Error;
import org.springframework.security.oauth2.core.OAuth2TokenValidator;
import org.springframework.security.oauth2.core.OAuth2TokenValidatorResult;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtIssuerValidator;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;
import org.springframework.security.web.AuthenticationEntryPoint;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.access.intercept.AuthorizationFilter;
import org.springframework.security.web.access.AccessDeniedHandler;
import org.springframework.security.web.header.writers.ReferrerPolicyHeaderWriter;
import org.springframework.web.cors.CorsConfiguration;

/**
 * Spring Security setup for the Platform API as a stateless OAuth2 resource server.
 *
 * <p>Every request except health, metrics and API docs must carry a Keycloak-issued JWT. Realm roles
 * become {@code ROLE_*} authorities that the {@code @PreAuthorize} checks on controllers rely on,
 * and authentication or authorization failures are returned as RFC 9457 problem+json bodies.
 */
@Configuration
@EnableMethodSecurity
public class SecurityConfig {
    @Bean
    ObjectMapper jackson2ObjectMapper() {
        return new ObjectMapper();
    }

    /**
     * Verifies token signatures against Keycloak's JWKS endpoint, then checks the issuer and requires the
     * {@code platform-api} audience. The JWKS URI is internal while the issuer is the public URL, so they
     * are configured separately.
     */
    @Bean
    JwtDecoder jwtDecoder(
            @Value("${platform.security.jwk-set-uri}") String jwkSetUri,
            @Value("${platform.security.issuer-uri}") String issuerUri) {
        NimbusJwtDecoder decoder = NimbusJwtDecoder.withJwkSetUri(jwkSetUri).build();
        OAuth2TokenValidator<Jwt> issuerValidator = new JwtIssuerValidator(issuerUri);
        OAuth2TokenValidator<Jwt> audienceValidator = jwt -> jwt.getAudience().contains("platform-api")
                ? OAuth2TokenValidatorResult.success()
                : OAuth2TokenValidatorResult.failure(
                        new OAuth2Error("invalid_token", "Required audience platform-api is missing", null));
        // Run the issuer check first and only check the audience if the issuer is valid.
        decoder.setJwtValidator(jwt -> {
            OAuth2TokenValidatorResult issuerResult = issuerValidator.validate(jwt);
            return issuerResult.hasErrors() ? issuerResult : audienceValidator.validate(jwt);
        });
        return decoder;
    }

    /**
     * Maps Keycloak's {@code realm_access.roles} claim to Spring authorities. Only the four platform roles
     * are kept, so other realm roles (such as Keycloak defaults) grant nothing. The principal name is the
     * Keycloak username, falling back to the token subject.
     */
    @Bean
    Converter<Jwt, AbstractAuthenticationToken> realmRoleConverter() {
        return jwt -> {
            Object realmAccess = jwt.getClaims().get("realm_access");
            if (!(realmAccess instanceof java.util.Map<?, ?> realm)
                    || !(realm.get("roles") instanceof Collection<?> roles)) {
                // A token without realm roles still authenticates but has no authorities.
                return new JwtAuthenticationToken(jwt, List.of());
            }
            List<GrantedAuthority> authorities = new ArrayList<>();
            for (Object role : roles) {
                if (role instanceof String name
                        && List.of("VIEWER", "PLANNER", "SUPPLY_MANAGER", "ADMIN").contains(name)) {
                    authorities.add(new SimpleGrantedAuthority("ROLE_" + name));
                }
            }
            String username = jwt.getClaimAsString("preferred_username");
            return new JwtAuthenticationToken(jwt, authorities, username == null ? jwt.getSubject() : username);
        };
    }

    @Bean
    SecurityFilterChain securityFilterChain(
            HttpSecurity http,
            Converter<Jwt, AbstractAuthenticationToken> realmRoleConverter,
            IdempotencyFilter idempotencyFilter,
            AuthenticationEntryPoint problemEntryPoint,
            AccessDeniedHandler problemDeniedHandler) throws Exception {
        // CSRF protection is off because the API uses bearer tokens, not cookies, and keeps no session.
        // No CORS origins are allowed: the dashboard reaches the API through the same-origin Caddy proxy.
        http.csrf(AbstractHttpConfigurer::disable)
                .cors(cors -> cors.configurationSource(request -> {
                    CorsConfiguration config = new CorsConfiguration();
                    config.setAllowedOrigins(List.of());
                    config.setAllowedMethods(List.of("GET", "POST", "PUT", "OPTIONS"));
                    config.setAllowedHeaders(List.of("Authorization", "Content-Type", "If-Match", "Idempotency-Key", "X-Request-ID"));
                    config.setExposedHeaders(List.of("ETag", "Location", "X-Request-ID"));
                    return config;
                }))
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .authorizeHttpRequests(authorize -> authorize
                        .requestMatchers("/actuator/health/**", "/actuator/prometheus", "/v3/api-docs/**", "/swagger-ui/**", "/swagger-ui.html")
                        .permitAll()
                        .anyRequest().authenticated())
                .oauth2ResourceServer(resource -> resource
                        .jwt(jwt -> jwt.jwtAuthenticationConverter(realmRoleConverter))
                        .authenticationEntryPoint(problemEntryPoint))
                .exceptionHandling(errors -> errors
                        .authenticationEntryPoint(problemEntryPoint)
                        .accessDeniedHandler(problemDeniedHandler))
                .headers(headers -> headers
                        .contentTypeOptions(Customizer.withDefaults())
                        .frameOptions(frame -> frame.deny())
                        .httpStrictTransportSecurity(hsts -> hsts.includeSubDomains(true).maxAgeInSeconds(31_536_000))
                        .contentSecurityPolicy(csp -> csp.policyDirectives(
                                "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
                                        + "img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; "
                                        + "base-uri 'self'; object-src 'none'"))
                        .referrerPolicy(referrer -> referrer.policy(ReferrerPolicyHeaderWriter.ReferrerPolicy.NO_REFERRER))
                        .cacheControl(Customizer.withDefaults()));
        // Idempotency runs after authorization so stored responses are keyed to an authenticated caller.
        http.addFilterAfter(idempotencyFilter, AuthorizationFilter.class);
        return http.build();
    }

    /**
     * IdempotencyFilter is a {@code @Component}, so Spring Boot would also register it as a plain servlet
     * filter. Disabling that registration keeps it running once, inside the security chain only.
     */
    @Bean
    FilterRegistrationBean<IdempotencyFilter> idempotencyServletRegistration(IdempotencyFilter filter) {
        FilterRegistrationBean<IdempotencyFilter> registration = new FilterRegistrationBean<>(filter);
        registration.setEnabled(false);
        return registration;
    }

    /** Returns 401 as problem+json when a token is missing or invalid. */
    @Bean
    AuthenticationEntryPoint problemEntryPoint() {
        return (request, response, exception) -> writeSecurityProblem(request, response, HttpStatus.UNAUTHORIZED, "Unauthorized");
    }

    /** Returns 403 as problem+json when an authenticated user lacks the required role. */
    @Bean
    AccessDeniedHandler problemDeniedHandler() {
        return (request, response, exception) -> writeSecurityProblem(request, response, HttpStatus.FORBIDDEN, "Forbidden");
    }

    /**
     * Writes a problem+json body directly to the response. Security errors are raised before the request
     * reaches a controller, so {@link com.supplychain.platform.api.ApiExceptionHandler} cannot format them.
     */
    private static void writeSecurityProblem(
            jakarta.servlet.http.HttpServletRequest request,
            jakarta.servlet.http.HttpServletResponse response,
            HttpStatus status,
            String title) throws java.io.IOException {
        response.setStatus(status.value());
        response.setContentType("application/problem+json");
        String requestId = String.valueOf(request.getAttribute(com.supplychain.platform.api.RequestIdFilter.ATTRIBUTE));
        response.getOutputStream().write(new ObjectMapper().writeValueAsBytes(java.util.Map.of(
                "type", "about:blank",
                "title", title,
                "status", status.value(),
                "detail", title.toLowerCase(),
                "instance", request.getRequestURI(),
                "requestId", requestId)));
    }
}
