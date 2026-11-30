package com.supplychain.platform;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import com.jayway.jsonpath.JsonPath;
import com.supplychain.platform.service.ForecastClient;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.dao.DataAccessException;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.testcontainers.containers.PostgreSQLContainer;

@SpringBootTest(properties = "spring.flyway.enabled=false")
@AutoConfigureMockMvc
class PlatformApiIntegrationTest {
    private static final String EXTERNAL_DATABASE_URL = System.getenv("PLATFORM_TEST_DATABASE_URL");
    private static final boolean USE_EXTERNAL_DATABASE = EXTERNAL_DATABASE_URL != null;
    private static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>("postgres:16-alpine")
                    .withDatabaseName("supplychain")
                    .withUsername("supplychain")
                    .withPassword("test-password");

    static {
        if (!USE_EXTERNAL_DATABASE) {
            POSTGRES.start();
        }
        Path migrations = findMigrations();
        String databaseUrl = USE_EXTERNAL_DATABASE ? EXTERNAL_DATABASE_URL : POSTGRES.getJdbcUrl();
        String databaseUsername = USE_EXTERNAL_DATABASE
                ? System.getenv("PLATFORM_TEST_DATABASE_USERNAME")
                : POSTGRES.getUsername();
        String databasePassword = USE_EXTERNAL_DATABASE
                ? System.getenv("PLATFORM_TEST_DATABASE_PASSWORD")
                : POSTGRES.getPassword();
        Flyway.configure()
                .dataSource(databaseUrl, databaseUsername, databasePassword)
                .locations("filesystem:" + migrations)
                .outOfOrder(true)
                .placeholders(Map.of(
                        "forecast_db_password", "forecast-test-password",
                        "grafana_db_password", "grafana-test-password",
                        "api_db_password", "platform-test-password"))
                .load()
                .migrate();
    }

    @Autowired private MockMvc mockMvc;
    @Autowired private JdbcTemplate jdbc;
    // A spy keeps the real client for every other test; feed tests stub only the upload call.
    @MockitoSpyBean private ForecastClient forecastClient;

    @DynamicPropertySource
    static void datasource(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", () -> USE_EXTERNAL_DATABASE
                ? EXTERNAL_DATABASE_URL
                : POSTGRES.getJdbcUrl());
        registry.add("spring.datasource.username", () -> USE_EXTERNAL_DATABASE
                ? System.getenv("PLATFORM_TEST_DATABASE_USERNAME")
                : POSTGRES.getUsername());
        registry.add("spring.datasource.password", () -> USE_EXTERNAL_DATABASE
                ? System.getenv("PLATFORM_TEST_DATABASE_PASSWORD")
                : POSTGRES.getPassword());
        registry.add("platform.security.issuer-uri", () -> "http://localhost/auth/realms/supplychain");
        registry.add("platform.security.jwk-set-uri",
                () -> "http://localhost/auth/realms/supplychain/protocol/openid-connect/certs");
        registry.add("platform.forecast.service-token", () -> "test-forecast-service-token");
    }

    @AfterAll
    static void stopPostgres() {
        if (!USE_EXTERNAL_DATABASE) {
            POSTGRES.stop();
        }
    }

    @BeforeEach
    void seedRecommendationDimensions() {
        jdbc.update("""
                INSERT INTO core.dim_supplier
                    (supplier_id, supplier_name, region, lead_time_mean, lead_time_sd)
                VALUES ('SUP-TEST', 'Test Supplier', 'US-EAST', 4, 1)
                ON CONFLICT (supplier_id) DO NOTHING
                """);
        jdbc.update("""
                INSERT INTO core.dim_product
                    (sku, category, product_name, supplier_id, case_pack, unit_cost, unit_price)
                VALUES ('TEST-0001', 'BEV', 'Test Product', 'SUP-TEST', 6, 10, 15)
                ON CONFLICT (sku) DO NOTHING
                """);
        jdbc.update("""
                INSERT INTO core.dim_warehouse
                    (warehouse_id, warehouse_name, city, latitude, longitude, climate_scale)
                VALUES ('WH-TEST', 'Test Warehouse', 'Test City', 40, -74, 1)
                ON CONFLICT (warehouse_id) DO NOTHING
                """);
    }

    @Test
    void returnsRfc9457UnauthorizedWithRequestId() throws Exception {
        mockMvc.perform(get("/api/v1/me").header("X-Request-ID", "integration-request"))
                .andExpect(status().isUnauthorized())
                .andExpect(content().contentTypeCompatibleWith("application/problem+json"))
                .andExpect(header().string("X-Request-ID", "integration-request"))
                .andExpect(content().json("""
                        {"title":"Unauthorized","status":401,"requestId":"integration-request"}
                        """));
    }

    @Test
    void auditTrailIsRestrictedToManagersAndAdmins() throws Exception {
        mockMvc.perform(get("/api/v1/audit").with(jwt().authorities(
                        new SimpleGrantedAuthority("ROLE_VIEWER"))))
                .andExpect(status().isForbidden())
                .andExpect(content().contentTypeCompatibleWith("application/problem+json"));

        mockMvc.perform(get("/api/v1/audit").with(jwt().authorities(
                        new SimpleGrantedAuthority("ROLE_SUPPLY_MANAGER"))))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.items").isArray())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.page").value(0))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.size").value(50))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.total").value(jdbc.queryForObject("SELECT count(*) FROM app.audit_log", Integer.class)));
    }

    @Test
    void disruptionEvaluationSerializesDatesAndWritesAuditRecord() throws Exception {
        String disruptionId = "TEST-" + UUID.randomUUID();
        jdbc.update("""
                INSERT INTO eval.disruption_truth
                    (disruption_id, disruption_type, start_date, end_date, description)
                VALUES (?, 'TEST', DATE '2099-01-01', DATE '2099-01-02', 'serialization test')
                """, disruptionId);

        mockMvc.perform(post("/api/v1/evaluation/risk-flags")
                        .with(jwt().authorities(new SimpleGrantedAuthority("ROLE_ADMIN")))
                        .header("Idempotency-Key", "evaluation-" + UUID.randomUUID()))
                .andExpect(status().isOk())
                .andExpect(content().string(org.hamcrest.Matchers.containsString(
                        "\"startDate\":\"2099-01-01\"")));
    }

    @Test
    void staleIfMatchReturnsPreconditionFailed() throws Exception {
        UUID recommendationId = createRecommendation(12, "PENDING_REVIEW", null);
        jdbc.update("UPDATE app.recommendation SET version = 2 WHERE recommendation_id = ?", recommendationId);

        mockMvc.perform(post("/api/v1/recommendations/{id}/approve", recommendationId)
                        .with(jwt().jwt(jwt -> jwt.claim("preferred_username", "pat.planner"))
                                .authorities(new SimpleGrantedAuthority("ROLE_PLANNER")))
                        .header("If-Match", "\"1\"")
                        .header("Idempotency-Key", "stale-" + UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isPreconditionFailed())
                .andExpect(content().contentTypeCompatibleWith("application/problem+json"));
    }

    @Test
    void plannerApprovesUnderLimitAndCreatesDraftOrder() throws Exception {
        UUID recommendationId = createRecommendation(12, "PENDING_REVIEW", null);

        mockMvc.perform(approveAs(recommendationId, "pat.planner", "PLANNER", "\"1\"", "{}"))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.recommendation.status").value("APPROVED"))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.draftOrderId").value(org.hamcrest.Matchers.startsWith("DPO-")));

        org.junit.jupiter.api.Assertions.assertEquals(1, jdbc.queryForObject(
                "SELECT count(*) FROM app.draft_order WHERE recommendation_id = ?",
                Integer.class,
                recommendationId));
        org.junit.jupiter.api.Assertions.assertEquals(1, jdbc.queryForObject(
                "SELECT count(*) FROM app.audit_log WHERE entity_id = ? AND action = 'RECOMMENDATION_APPROVED'",
                Integer.class,
                recommendationId.toString()));
    }

    @Test
    void approvalCountsTheArrivalFromTheDayItIsApproved() throws Exception {
        // The run's data ends 2025-12-31, long before today: the supplier's 4 days start today.
        UUID late = createRecommendation(12, "PENDING_REVIEW", null);
        LocalDate expected = LocalDate.now(java.time.ZoneId.of("America/Los_Angeles")).plusDays(4);
        mockMvc.perform(get("/api/v1/recommendations/{id}", late)
                        .with(jwt().authorities(new SimpleGrantedAuthority("ROLE_PLANNER"))))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.recommendation.expectedArrival").value(org.hamcrest.Matchers.startsWith(expected.toString())));
        mockMvc.perform(approveAs(late, "pat.planner", "PLANNER", "\"1\"", "{}")).andExpect(status().isOk());
        assertEquals(expected, jdbc.queryForObject(
                "SELECT expected_arrival FROM app.draft_order WHERE recommendation_id = ?", LocalDate.class, late));
        assertEquals(expected, jdbc.queryForObject(
                "SELECT expected_arrival FROM app.recommendation WHERE recommendation_id = ?", LocalDate.class, late));

        // A run whose data date is ahead of today (feeds loaded early) counts from that date instead.
        UUID early = createRecommendation(12, "PENDING_REVIEW", null);
        jdbc.update("UPDATE app.optimization_run SET as_of_date = '2099-01-01' "
                + "WHERE run_id = (SELECT run_id FROM app.recommendation WHERE recommendation_id = ?)", early);
        mockMvc.perform(approveAs(early, "pat.planner", "PLANNER", "\"1\"", "{}")).andExpect(status().isOk());
        assertEquals(LocalDate.of(2099, 1, 5), jdbc.queryForObject(
                "SELECT expected_arrival FROM app.draft_order WHERE recommendation_id = ?", LocalDate.class, early));
    }

    @Test
    void plannerEndorsesOverLimitForSupplyManager() throws Exception {
        UUID recommendationId = createRecommendation(1200, "PENDING_REVIEW", null);

        mockMvc.perform(approveAs(recommendationId, "pat.planner", "PLANNER", "\"1\"", "{}"))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.recommendation.status").value("PENDING_MANAGER"))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.recommendation.endorsedBy").value("pat.planner"));
        org.junit.jupiter.api.Assertions.assertEquals(0, jdbc.queryForObject(
                "SELECT count(*) FROM app.draft_order WHERE recommendation_id = ?",
                Integer.class,
                recommendationId));
    }

    @Test
    void differentSupplyManagerApprovesEndorsedRecommendation() throws Exception {
        UUID recommendationId = createRecommendation(1200, "PENDING_MANAGER", "pat.planner");

        mockMvc.perform(approveAs(recommendationId, "max.manager", "SUPPLY_MANAGER", "\"1\"", "{}"))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.recommendation.status").value("APPROVED"))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.draftOrderId").value(org.hamcrest.Matchers.startsWith("DPO-")));
    }

    @Test
    void plannerCannotOverrideRecommendationQuantity() throws Exception {
        UUID recommendationId = createRecommendation(12, "PENDING_REVIEW", null);

        mockMvc.perform(approveAs(
                        recommendationId, "pat.planner", "PLANNER", "\"1\"", "{\"quantity\":24}"))
                .andExpect(status().isForbidden())
                .andExpect(content().contentTypeCompatibleWith("application/problem+json"));
        org.junit.jupiter.api.Assertions.assertEquals(12, jdbc.queryForObject(
                "SELECT quantity FROM app.recommendation WHERE recommendation_id = ?",
                Integer.class,
                recommendationId));
    }

    @Test
    void adminCannotApproveRecommendation() throws Exception {
        UUID recommendationId = createRecommendation(12, "PENDING_REVIEW", null);

        mockMvc.perform(approveAs(recommendationId, "ada.admin", "ADMIN", "\"1\"", "{}"))
                .andExpect(status().isForbidden())
                .andExpect(content().contentTypeCompatibleWith("application/problem+json"));
        org.junit.jupiter.api.Assertions.assertEquals("PENDING_REVIEW", jdbc.queryForObject(
                "SELECT status FROM app.recommendation WHERE recommendation_id = ?",
                String.class,
                recommendationId));
    }

    @Test
    void endorserCannotGiveFinalApproval() throws Exception {
        UUID recommendationId = createRecommendation(1200, "PENDING_MANAGER", "pat.planner");

        mockMvc.perform(post("/api/v1/recommendations/{id}/approve", recommendationId)
                        .with(jwt().jwt(jwt -> jwt.claim("preferred_username", "pat.planner"))
                                .authorities(
                                        new SimpleGrantedAuthority("ROLE_PLANNER"),
                                        new SimpleGrantedAuthority("ROLE_SUPPLY_MANAGER")))
                        .header("If-Match", "\"1\"")
                        .header("Idempotency-Key", "endorser-" + UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isForbidden())
                .andExpect(content().contentTypeCompatibleWith("application/problem+json"));
        org.junit.jupiter.api.Assertions.assertEquals("PENDING_MANAGER", jdbc.queryForObject(
                "SELECT status FROM app.recommendation WHERE recommendation_id = ?",
                String.class,
                recommendationId));
    }

    @Test
    void supplyManagerCanOverrideQuantityWhenApproving() throws Exception {
        UUID recommendationId = createRecommendation(12, "PENDING_REVIEW", null);

        mockMvc.perform(approveAs(
                        recommendationId, "max.manager", "SUPPLY_MANAGER", "\"1\"", "{\"quantity\":24}"))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.recommendation.quantity").value(24))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.recommendation.status").value("APPROVED"));
    }

    @Test
    void idempotencyReplaysSameResponseAndRejectsChangedBody() throws Exception {
        String key = "optimization-" + UUID.randomUUID();
        var planner = jwt().jwt(jwt -> jwt.claim("preferred_username", "pat.planner"))
                .authorities(new SimpleGrantedAuthority("ROLE_PLANNER"));
        String first = mockMvc.perform(post("/api/v1/optimization-runs")
                        .with(planner)
                        .header("Idempotency-Key", key))
                .andExpect(status().isConflict())
                .andReturn()
                .getResponse()
                .getContentAsString();
        String replay = mockMvc.perform(post("/api/v1/optimization-runs")
                        .with(planner)
                        .header("Idempotency-Key", key))
                .andExpect(status().isConflict())
                .andReturn()
                .getResponse()
                .getContentAsString();
        org.junit.jupiter.api.Assertions.assertEquals(first, replay);

        mockMvc.perform(post("/api/v1/optimization-runs")
                        .with(planner)
                        .header("Idempotency-Key", key)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(content().contentTypeCompatibleWith("application/problem+json"));
    }

    @Test
    void auditRowsCannotBeDeleted() {
        jdbc.update("""
                INSERT INTO app.audit_log (actor, action, entity_type, entity_id)
                VALUES ('test', 'TEST', 'test', ?)
                """, UUID.randomUUID().toString());
        assertThrows(DataAccessException.class, () -> jdbc.update("DELETE FROM app.audit_log"));
    }

    @Test
    void warehousesReturnsOneRowPerWarehouseWithTransferCounts() throws Exception {
        String suffix = UUID.randomUUID().toString().substring(0, 8);
        String hub = "WH-HUB-" + suffix;
        String east = "WH-EAST-" + suffix;
        String west = "WH-WEST-" + suffix;
        jdbc.update("""
                INSERT INTO core.dim_warehouse
                    (warehouse_id, warehouse_name, city, latitude, longitude, climate_scale, location_type, region)
                VALUES (?, 'Test Hub', 'Test City', 40, -74, 1, 'HUB', 'EAST')
                """, hub);
        for (String id : new String[] {east, west}) {
            jdbc.update("""
                    INSERT INTO core.dim_warehouse
                        (warehouse_id, warehouse_name, city, latitude, longitude, climate_scale, location_type, region, hub_id)
                    VALUES (?, 'Test Store', 'Test City', 40, -74, 1, 'STORE', 'EAST', ?)
                    """, id, hub);
        }
        UUID runId = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO app.optimization_run
                    (run_id, as_of_date, model_version, status, requested_by)
                VALUES (?, '2025-12-31', 'model-test', 'SUCCEEDED', 'test')
                """, runId);
        createTransfer(runId, east, hub);
        createTransfer(runId, west, hub);
        createTransfer(runId, hub, east);

        String body = mockMvc.perform(get("/api/v1/warehouses")
                        .with(jwt().authorities(new SimpleGrantedAuthority("ROLE_VIEWER"))))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        var rows = com.jayway.jsonpath.JsonPath.<java.util.List<Map<String, Object>>>read(
                body, "$[?(@.warehouseId == '" + hub + "')]");

        org.junit.jupiter.api.Assertions.assertEquals(1, rows.size());
        org.junit.jupiter.api.Assertions.assertEquals(2, ((Number) rows.get(0).get("pendingInbound")).intValue());
        org.junit.jupiter.api.Assertions.assertEquals(1, ((Number) rows.get(0).get("pendingOutbound")).intValue());
        org.junit.jupiter.api.Assertions.assertEquals("HUB", rows.get(0).get("locationType"));
        var store = com.jayway.jsonpath.JsonPath.<java.util.List<Map<String, Object>>>read(
                body, "$[?(@.warehouseId == '" + east + "')]");
        org.junit.jupiter.api.Assertions.assertEquals("STORE", store.get(0).get("locationType"));
        org.junit.jupiter.api.Assertions.assertEquals(hub, store.get(0).get("hubId"));
    }

    @Test
    void approvingOneLineApprovesTheWholeShipmentAsOneOrder() throws Exception {
        UUID[] lines = createShipment(300, 200);

        mockMvc.perform(approveAs(lines[0], "pat.planner", "PLANNER", "\"1\"", "{\"comment\":\"one truck\"}"))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.draftOrderId").value(org.hamcrest.Matchers.startsWith("DTO-")))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.shipmentLines").value(2));

        for (UUID line : lines) {
            org.junit.jupiter.api.Assertions.assertEquals("APPROVED", jdbc.queryForObject(
                    "SELECT status FROM app.recommendation WHERE recommendation_id = ?", String.class, line));
        }
        org.junit.jupiter.api.Assertions.assertEquals(1, jdbc.queryForObject(
                "SELECT count(DISTINCT order_id) FROM app.draft_order WHERE recommendation_id IN (?, ?)",
                Integer.class, lines[0], lines[1]));
        org.junit.jupiter.api.Assertions.assertEquals(2, jdbc.queryForObject(
                "SELECT count(*) FROM app.draft_order WHERE recommendation_id IN (?, ?)",
                Integer.class, lines[0], lines[1]));
    }

    @Test
    void anApprovedTruckIsTrackedFromNotStartedToArrived() throws Exception {
        UUID[] lines = createShipment(300, 200);
        mockMvc.perform(approveAs(lines[0], "pat.planner", "PLANNER", "\"1\"", "{}")).andExpect(status().isOk());
        String orderId = jdbc.queryForObject(
                "SELECT order_id FROM app.draft_order WHERE recommendation_id = ?", String.class, lines[0]);

        mockMvc.perform(get("/api/v1/orders").param("kind", "TRANSFER").param("status", "NOT_STARTED")
                        .with(jwt().authorities(new SimpleGrantedAuthority("ROLE_VIEWER"))))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.items[?(@.orderId == '" + orderId + "')].status").value(
                        org.hamcrest.Matchers.everyItem(org.hamcrest.Matchers.is("NOT_STARTED"))));

        mockMvc.perform(orderStatusAs(orderId, "VIEWER", "IN_TRANSIT")).andExpect(status().isForbidden());
        mockMvc.perform(orderStatusAs(orderId, "PLANNER", "IN_TRANSIT")).andExpect(status().isOk());
        mockMvc.perform(orderStatusAs(orderId, "PLANNER", "IN_TRANSIT")).andExpect(status().isConflict());
        mockMvc.perform(orderStatusAs(orderId, "PLANNER", "NOT_STARTED")).andExpect(status().isBadRequest());
        mockMvc.perform(orderStatusAs(orderId, "SUPPLY_MANAGER", "ARRIVED")).andExpect(status().isOk());

        org.junit.jupiter.api.Assertions.assertEquals(2, jdbc.queryForObject(
                "SELECT count(*) FROM app.draft_order WHERE order_id = ? AND status = 'ARRIVED'"
                        + " AND started_at IS NOT NULL AND arrived_at IS NOT NULL",
                Integer.class, orderId));
        org.junit.jupiter.api.Assertions.assertEquals(2, jdbc.queryForObject(
                "SELECT count(*) FROM app.audit_log WHERE entity_type = 'draft_order' AND entity_id = ?"
                        + " AND action IN ('ORDER_STARTED', 'ORDER_ARRIVED')",
                Integer.class, orderId));
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder orderStatusAs(
            String orderId, String role, String to) {
        return post("/api/v1/orders/{orderId}/status", orderId)
                .with(jwt().jwt(jwt -> jwt.claim("preferred_username", "pat.planner"))
                        .authorities(new SimpleGrantedAuthority("ROLE_" + role)))
                .header("Idempotency-Key", "order-" + UUID.randomUUID())
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"status\":\"" + to + "\"}");
    }

    @Test
    void shipmentTotalDecidesWhetherAManagerIsNeeded() throws Exception {
        UUID[] lines = createShipment(600, 600);

        mockMvc.perform(approveAs(lines[1], "pat.planner", "PLANNER", "\"1\"", "{}"))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.recommendation.status").value("PENDING_MANAGER"));
        org.junit.jupiter.api.Assertions.assertEquals(2, jdbc.queryForObject(
                "SELECT count(*) FROM app.recommendation WHERE recommendation_id IN (?, ?) AND status = 'PENDING_MANAGER'",
                Integer.class, lines[0], lines[1]));

        mockMvc.perform(approveAs(lines[0], "max.manager", "SUPPLY_MANAGER", "\"2\"", "{}"))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.recommendation.status").value("APPROVED"));
        org.junit.jupiter.api.Assertions.assertEquals(2, jdbc.queryForObject(
                "SELECT count(*) FROM app.draft_order WHERE recommendation_id IN (?, ?)",
                Integer.class, lines[0], lines[1]));
    }

    @Test
    void rejectingOneLineRejectsTheWholeShipment() throws Exception {
        UUID[] lines = createShipment(10, 10);

        mockMvc.perform(post("/api/v1/recommendations/{id}/reject", lines[0])
                        .with(jwt().jwt(jwt -> jwt.claim("preferred_username", "pat.planner"))
                                .authorities(new SimpleGrantedAuthority("ROLE_PLANNER")))
                        .header("If-Match", "\"1\"")
                        .header("Idempotency-Key", "reject-" + UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"comment\":\"no truck this week\"}"))
                .andExpect(status().isOk());

        org.junit.jupiter.api.Assertions.assertEquals(2, jdbc.queryForObject(
                "SELECT count(*) FROM app.recommendation WHERE recommendation_id IN (?, ?) AND status = 'REJECTED'",
                Integer.class, lines[0], lines[1]));
    }

    @Test
    void approvingTickedLinesLeavesTheRestWaitingOnTheirOwnTruck() throws Exception {
        UUID[] lines = createShipment(300, 100);

        mockMvc.perform(approveAs(lines[0], "pat.planner", "PLANNER", "\"1\"",
                        "{\"lineIds\":[\"" + lines[0] + "\"]}"))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.recommendation.status").value("APPROVED"))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.shipmentLines").value(1))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.deferredLines").value(1));

        Map<String, Object> approved = jdbc.queryForMap(
                "SELECT status, freight_cost, shipment_id FROM app.recommendation WHERE recommendation_id = ?", lines[0]);
        Map<String, Object> waiting = jdbc.queryForMap(
                "SELECT status, freight_cost, shipment_id, version FROM app.recommendation WHERE recommendation_id = ?",
                lines[1]);
        org.junit.jupiter.api.Assertions.assertEquals("PENDING_REVIEW", waiting.get("status"));
        org.junit.jupiter.api.Assertions.assertEquals(2L, ((Number) waiting.get("version")).longValue());
        org.junit.jupiter.api.Assertions.assertNotEquals(approved.get("shipment_id"), waiting.get("shipment_id"));
        // Each part now needs its own truck, so each pays the whole 50.00 freight.
        org.junit.jupiter.api.Assertions.assertEquals(0, new java.math.BigDecimal("50.00")
                .compareTo((java.math.BigDecimal) approved.get("freight_cost")));
        org.junit.jupiter.api.Assertions.assertEquals(0, new java.math.BigDecimal("50.00")
                .compareTo((java.math.BigDecimal) waiting.get("freight_cost")));
        org.junit.jupiter.api.Assertions.assertEquals(1, jdbc.queryForObject(
                "SELECT count(*) FROM app.draft_order WHERE recommendation_id IN (?, ?)",
                Integer.class, lines[0], lines[1]));

        mockMvc.perform(approveAs(lines[1], "pat.planner", "PLANNER", "\"2\"", "{}"))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.recommendation.status").value("APPROVED"));
    }

    @Test
    void rejectingTickedLinesLeavesTheRestWaiting() throws Exception {
        UUID[] lines = createShipment(10, 10);

        mockMvc.perform(post("/api/v1/recommendations/{id}/reject", lines[0])
                        .with(jwt().jwt(jwt -> jwt.claim("preferred_username", "pat.planner"))
                                .authorities(new SimpleGrantedAuthority("ROLE_PLANNER")))
                        .header("If-Match", "\"1\"")
                        .header("Idempotency-Key", "reject-" + UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"comment\":\"not needed\",\"lineIds\":[\"" + lines[1] + "\"]}"))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.recommendation.status").value("REJECTED"));

        org.junit.jupiter.api.Assertions.assertEquals("PENDING_REVIEW", jdbc.queryForObject(
                "SELECT status FROM app.recommendation WHERE recommendation_id = ?", String.class, lines[0]));
        org.junit.jupiter.api.Assertions.assertEquals("REJECTED", jdbc.queryForObject(
                "SELECT status FROM app.recommendation WHERE recommendation_id = ?", String.class, lines[1]));
    }

    @Test
    void pagesHoldWholeTrucks() throws Exception {
        UUID[] lines = createShipment(10, 10);
        var mapper = new com.fasterxml.jackson.databind.ObjectMapper();
        java.util.function.IntFunction<com.fasterxml.jackson.databind.JsonNode> page = number -> {
            try {
                String body = mockMvc.perform(get("/api/v1/recommendations")
                                .param("page", String.valueOf(number))
                                .param("size", "1")
                                .with(jwt().jwt(jwt -> jwt.claim("preferred_username", "pat.planner"))
                                        .authorities(new SimpleGrantedAuthority("ROLE_PLANNER"))))
                        .andExpect(status().isOk())
                        .andReturn().getResponse().getContentAsString();
                return mapper.readTree(body);
            } catch (Exception exception) {
                throw new IllegalStateException(exception);
            }
        };

        long total = page.apply(0).get("total").asLong();
        var cards = new java.util.HashSet<String>();
        boolean sawShipment = false;
        for (int number = 0; number < total; number++) {
            var items = page.apply(number).get("items");
            var keys = new java.util.HashSet<String>();
            for (var item : items) {
                keys.add(item.get("shipmentId").isNull() ? item.get("recommendationId").asText() : item.get("shipmentId").asText());
                if (item.get("recommendationId").asText().equals(lines[0].toString())) {
                    org.junit.jupiter.api.Assertions.assertEquals(2, items.size(), "both products of the truck share a page");
                    sawShipment = true;
                }
            }
            org.junit.jupiter.api.Assertions.assertEquals(1, keys.size(), "a page of size 1 holds exactly one card");
            cards.addAll(keys);
        }
        org.junit.jupiter.api.Assertions.assertEquals(total, cards.size());
        org.junit.jupiter.api.Assertions.assertTrue(sawShipment);
    }

    @Test
    void inboxSortsCardsByValueAndFiltersBySku() throws Exception {
        createShipment(10, 10);
        createShipment(500, 400);
        var mapper = new com.fasterxml.jackson.databind.ObjectMapper();
        String body = mockMvc.perform(get("/api/v1/recommendations")
                        .param("sort", "value")
                        .param("sku", "TEST-0001")
                        .param("size", "500")
                        .with(jwt().jwt(jwt -> jwt.claim("preferred_username", "pat.planner"))
                                .authorities(new SimpleGrantedAuthority("ROLE_PLANNER"))))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        var items = mapper.readTree(body).get("items");
        org.junit.jupiter.api.Assertions.assertTrue(items.size() >= 4);
        var cardValues = new java.util.LinkedHashMap<String, Double>();
        for (var item : items) {
            org.junit.jupiter.api.Assertions.assertEquals("TEST-0001", item.get("sku").asText());
            org.junit.jupiter.api.Assertions.assertTrue(item.has("stockoutDate"));
            org.junit.jupiter.api.Assertions.assertEquals("2025-12-31", item.get("asOfDate").asText().substring(0, 10));
            String card = item.get("shipmentId").isNull() ? item.get("recommendationId").asText() : item.get("shipmentId").asText();
            cardValues.merge(card, item.get("totalValue").asDouble(), Double::sum);
        }
        double previous = Double.MAX_VALUE;
        for (double value : cardValues.values()) {
            org.junit.jupiter.api.Assertions.assertTrue(value <= previous + 0.001, "cards come highest value first");
            previous = value;
        }

        mockMvc.perform(get("/api/v1/recommendations").param("sort", "cheapest")
                        .with(jwt().authorities(new SimpleGrantedAuthority("ROLE_PLANNER"))))
                .andExpect(status().isBadRequest());
        mockMvc.perform(get("/api/v1/risks").param("sort", "cover")
                        .with(jwt().authorities(new SimpleGrantedAuthority("ROLE_PLANNER"))))
                .andExpect(status().isOk());
        mockMvc.perform(get("/api/v1/risks").param("sort", "bogus")
                        .with(jwt().authorities(new SimpleGrantedAuthority("ROLE_PLANNER"))))
                .andExpect(status().isBadRequest());
    }

    @Test
    void lineIdsMustBelongToTheShipment() throws Exception {
        UUID[] lines = createShipment(10, 10);

        mockMvc.perform(approveAs(lines[0], "pat.planner", "PLANNER", "\"1\"",
                        "{\"lineIds\":[\"" + UUID.randomUUID() + "\"]}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void quantityCannotBeChangedOnAShipmentWithSeveralProducts() throws Exception {
        UUID[] lines = createShipment(10, 10);

        mockMvc.perform(approveAs(lines[0], "max.manager", "SUPPLY_MANAGER", "\"1\"", "{\"quantity\":5}"))
                .andExpect(status().isBadRequest());
    }

    private UUID[] createShipment(int firstQuantity, int secondQuantity) {
        UUID runId = UUID.randomUUID();
        UUID shipmentId = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO app.optimization_run
                    (run_id, as_of_date, model_version, status, requested_by)
                VALUES (?, '2025-12-31', 'model-test', 'SUCCEEDED', 'test')
                """, runId);
        UUID[] lines = {UUID.randomUUID(), UUID.randomUUID()};
        int[] quantities = {firstQuantity, secondQuantity};
        for (int i = 0; i < lines.length; i++) {
            jdbc.update("""
                    INSERT INTO app.recommendation
                        (recommendation_id, run_id, kind, sku, warehouse_id, source_warehouse_id,
                         quantity, unit_cost, freight_cost, distance_miles, lead_days,
                         expected_arrival, risk_level, reason, status, version, shipment_id)
                    VALUES (?, ?, 'TRANSFER', 'TEST-0001', 'WH-TEST', 'WH-TEST',
                            ?, 10, 25, 100, 2, '2026-01-02', 'HIGH', 'Test shipment', 'PENDING_REVIEW', 1, ?)
                    """, lines[i], runId, quantities[i], shipmentId);
        }
        return lines;
    }

    private void createTransfer(UUID runId, String source, String destination) {
        jdbc.update("""
                INSERT INTO app.recommendation
                    (recommendation_id, run_id, kind, sku, warehouse_id, source_warehouse_id,
                     quantity, unit_cost, freight_cost, distance_miles, lead_days,
                     expected_arrival, risk_level, reason, status, version)
                VALUES (?, ?, 'TRANSFER', 'TEST-0001', ?, ?,
                        5, 10, 50, 100, 2, '2026-01-02', 'HIGH', 'Test transfer', 'PENDING_REVIEW', 1)
                """, UUID.randomUUID(), runId, destination, source);
    }

    private UUID createRecommendation(int quantity, String status, String endorsedBy) {
        UUID runId = UUID.randomUUID();
        UUID recommendationId = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO app.optimization_run
                    (run_id, as_of_date, model_version, status, requested_by)
                VALUES (?, '2025-12-31', 'model-test', 'SUCCEEDED', 'test')
                """, runId);
        jdbc.update("""
                INSERT INTO app.recommendation
                    (recommendation_id, run_id, kind, sku, warehouse_id, supplier_id,
                     quantity, unit_cost, freight_cost, distance_miles, lead_days,
                     expected_arrival, risk_level, reason, status, endorsed_by, version)
                VALUES (?, ?, 'REORDER', 'TEST-0001', 'WH-TEST', 'SUP-TEST',
                        ?, 10, 0, 0, 4, '2026-01-04', 'HIGH', 'Test risk', ?, ?, 1)
                """, recommendationId, runId, quantity, status, endorsedBy);
        return recommendationId;
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder approveAs(
            UUID recommendationId, String username, String role, String ifMatch, String body) {
        return post("/api/v1/recommendations/{id}/approve", recommendationId)
                .with(jwt().jwt(jwt -> jwt.claim("preferred_username", username))
                        .authorities(new SimpleGrantedAuthority("ROLE_" + role)))
                .header("If-Match", ifMatch)
                .header("Idempotency-Key", "approve-" + UUID.randomUUID())
                .contentType(MediaType.APPLICATION_JSON)
                .content(body);
    }

    private org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder uploadAs(
            String role, String kind, String feedDate, String csv) {
        return post("/api/v1/feeds")
                .param("kind", kind)
                .param("feedDate", feedDate)
                .with(jwt().jwt(jwt -> jwt.claim("preferred_username", "ada.admin"))
                        .authorities(new SimpleGrantedAuthority("ROLE_" + role)))
                .header("Idempotency-Key", "feed-" + UUID.randomUUID())
                .contentType("text/csv")
                .content(csv);
    }

    @Test
    void onlyAdminsCanUploadFeeds() throws Exception {
        mockMvc.perform(uploadAs("PLANNER", "sales", "2026-11-30", "feed_date\n"))
                .andExpect(status().isForbidden());
        verify(forecastClient, never()).uploadFeed(any(), any(), any(), any(), any());
    }

    @Test
    void feedUploadRejectsUnknownKindsBadDatesAndEmptyFiles() throws Exception {
        mockMvc.perform(uploadAs("ADMIN", "receipts", "2026-11-30", "x"))
                .andExpect(status().isUnprocessableContent());
        mockMvc.perform(uploadAs("ADMIN", "sales", "30/11/2026", "x"))
                .andExpect(status().isUnprocessableContent());
        mockMvc.perform(uploadAs("ADMIN", "sales", "2026-11-30", ""))
                .andExpect(status().isUnprocessableContent());
        mockMvc.perform(uploadAs("ADMIN", "sales", "2026-11-30", "x").contentType(MediaType.APPLICATION_JSON))
                .andExpect(status().isUnsupportedMediaType());
        verify(forecastClient, never()).uploadFeed(any(), any(), any(), any(), any());
    }

    @Test
    void feedUploadReturnsTheResultAndAuditsCountsButNotRows() throws Exception {
        String fileKey = "upload/sales/2026-11-30-" + UUID.randomUUID().toString().substring(0, 8) + ".csv";
        Map<String, Object> result = Map.of(
                "file_key", fileKey,
                "kind", "sales",
                "status", "QUARANTINED",
                "row_count", 60,
                "quarantined_rows", 1,
                "reasons", List.of(Map.of("reason_code", "DUPLICATE_KEY", "count", 1)),
                "bad_rows", List.of(Map.of("line_number", 7, "reason_code", "DUPLICATE_KEY",
                        "row", Map.of("sale_id", "S-SECRET"))));
        doReturn(result).when(forecastClient).uploadFeed(
                eq("sales"), eq(LocalDate.of(2026, 11, 30)), any(), eq("ada.admin"), any());

        mockMvc.perform(uploadAs("ADMIN", "sales", "2026-11-30", "feed_date,sale_id\n"))
                .andExpect(status().isOk())
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.status").value("QUARANTINED"))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath(
                        "$.bad_rows[0].line_number").value(7));

        Map<String, Object> audit = jdbc.queryForMap(
                "SELECT actor, \"after\"::text AS after FROM app.audit_log WHERE action = 'FEED_UPLOADED' AND entity_id = ?",
                fileKey);
        assertEquals("ada.admin", audit.get("actor"));
        String after = String.valueOf(audit.get("after"));
        assertFalse(after.contains("S-SECRET"), after);
        assertFalse(after.contains("bad_rows"), after);
    }

    @Test
    void optimizationRunsInTheBackgroundAndReportsItsOutcome() throws Exception {
        UUID forecastRun = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO ml.forecast_run (run_id, status, requested_by, finished_at)
                VALUES (?, 'SUCCEEDED', 'test', now())
                """, forecastRun);
        var planner = jwt().jwt(jwt -> jwt.claim("preferred_username", "pat.planner"))
                .authorities(new SimpleGrantedAuthority("ROLE_PLANNER"));
        try {
            String started = mockMvc.perform(post("/api/v1/optimization-runs")
                            .with(planner)
                            .header("Idempotency-Key", "optimization-" + UUID.randomUUID()))
                    .andExpect(status().isAccepted())
                    .andExpect(header().exists("Location"))
                    .andReturn()
                    .getResponse()
                    .getContentAsString();
            String runId = JsonPath.read(started, "$.runId");
            assertEquals("pat.planner", JsonPath.read(started, "$.requestedBy"));

            String state = JsonPath.read(started, "$.status");
            String run = started;
            for (int attempt = 0; attempt < 100 && "RUNNING".equals(state); attempt++) {
                Thread.sleep(100);
                run = mockMvc.perform(get("/api/v1/optimization-runs/" + runId).with(planner))
                        .andExpect(status().isOk())
                        .andReturn()
                        .getResponse()
                        .getContentAsString();
                state = JsonPath.read(run, "$.status");
            }
            assertEquals("FAILED", state);
            assertEquals("no inventory and demand cells are available for optimization", JsonPath.read(run, "$.error"));
            assertNotNull(JsonPath.read(run, "$.finishedAt"));
        } finally {
            jdbc.update("DELETE FROM ml.forecast_run WHERE run_id = ?", forecastRun);
        }
    }

    @Test
    void onlyOneOptimizationRunsAtATime() throws Exception {
        UUID forecastRun = UUID.randomUUID();
        UUID running = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO ml.forecast_run (run_id, status, requested_by, finished_at)
                VALUES (?, 'SUCCEEDED', 'test', now())
                """, forecastRun);
        jdbc.update("""
                INSERT INTO app.optimization_run (run_id, status, requested_by, finished_at)
                VALUES (?, 'RUNNING', 'test', NULL)
                """, running);
        try {
            mockMvc.perform(post("/api/v1/optimization-runs")
                            .with(jwt().authorities(new SimpleGrantedAuthority("ROLE_ADMIN")))
                            .header("Idempotency-Key", "optimization-" + UUID.randomUUID()))
                    .andExpect(status().isConflict());
        } finally {
            jdbc.update("DELETE FROM app.optimization_run WHERE run_id = ?", running);
            jdbc.update("DELETE FROM ml.forecast_run WHERE run_id = ?", forecastRun);
        }
    }

    @Test
    void optimizationRunLookupRejectsUnknownAndMalformedIds() throws Exception {
        var viewer = jwt().authorities(new SimpleGrantedAuthority("ROLE_VIEWER"));
        mockMvc.perform(get("/api/v1/optimization-runs/" + UUID.randomUUID()).with(viewer))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/v1/optimization-runs/not-a-uuid").with(viewer))
                .andExpect(status().isBadRequest());
    }

    private static Path findMigrations() {
        Path current = Path.of("").toAbsolutePath();
        while (current != null) {
            Path migrations = current.resolve("db/migrations");
            if (Files.isDirectory(migrations)) {
                return migrations;
            }
            current = current.getParent();
        }
        throw new IllegalStateException("db/migrations could not be located for integration tests");
    }
}
