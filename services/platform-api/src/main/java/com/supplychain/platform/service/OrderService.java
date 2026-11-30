package com.supplychain.platform.service;

import com.supplychain.platform.api.ApiException;
import com.supplychain.platform.api.PageResponse;
import java.time.Clock;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Draft orders and where each truck is. A truck spends its first day loading at the hub (not started),
 * leaves the next day (on the way) and arrives on its expected arrival date. Someone can mark it on the way
 * or arrived sooner; the date moves it forward on its own if nobody does. Status never moves back.
 */
@Service
public class OrderService {
    static final List<String> STATUSES = List.of("NOT_STARTED", "IN_TRANSIT", "ARRIVED");

    /** The day the truck leaves: the arrival day minus the days on the road (lead days less the loading day). */
    private static final String LEAVES = "(o.expected_arrival - GREATEST(r.lead_days - 1, 0))";

    private static final String STATUS = """
            CASE WHEN o.status = 'ARRIVED' OR CAST(:today AS date) >= o.expected_arrival THEN 'ARRIVED'
                 WHEN o.status = 'IN_TRANSIT' OR CAST(:today AS date) >= %s THEN 'IN_TRANSIT'
                 ELSE 'NOT_STARTED' END""".formatted(LEAVES);

    private final JdbcClient jdbc;
    private final AuditService audit;
    private final Clock clock;

    public OrderService(JdbcClient jdbc, AuditService audit, Clock clock) {
        this.jdbc = jdbc;
        this.audit = audit;
        this.clock = clock;
    }

    private LocalDate today() {
        return LocalDate.now(clock);
    }

    public PageResponse<Map<String, Object>> list(String kind, String status, int page, int size) {
        if (page < 0 || page > 1_000_000 || size < 1 || size > 500) {
            throw ApiException.badRequest("page must be non-negative and size must be between 1 and 500");
        }
        if (kind != null && !kind.isBlank() && !List.of("PURCHASE", "TRANSFER").contains(kind)) {
            throw ApiException.badRequest("kind must be PURCHASE or TRANSFER");
        }
        if (status != null && !status.isBlank() && !STATUSES.contains(status)) {
            throw ApiException.badRequest("status must be NOT_STARTED, IN_TRANSIT or ARRIVED");
        }
        String from = """
                FROM app.draft_order o
                JOIN app.recommendation r ON r.recommendation_id = o.recommendation_id
                JOIN core.dim_product p ON p.sku = o.sku
                WHERE (CAST(:kind AS text) IS NULL OR o.kind = :kind)
                  AND (CAST(:status AS text) IS NULL OR (%s) = :status)
                """.formatted(STATUS);
        long total = jdbc.sql("SELECT count(*) " + from)
                .param("kind", blank(kind))
                .param("status", blank(status))
                .param("today", today())
                .query(Long.class)
                .single();
        List<String> columns = List.of("orderId", "lineNo", "kind", "recommendationId", "sku", "productName",
                "warehouseId", "sourceWarehouseId", "supplierId", "quantity", "totalValue", "freightCost",
                "shipmentId", "distanceMiles", "leadDays", "leavesOn", "expectedArrival", "status", "startedAt", "arrivedAt", "createdBy", "createdAt");
        List<Map<String, Object>> items = jdbc.sql("""
                SELECT o.order_id AS "orderId", o.line_no AS "lineNo", o.kind, o.recommendation_id AS "recommendationId",
                    o.sku, p.product_name AS "productName", o.warehouse_id AS "warehouseId",
                    o.source_warehouse_id AS "sourceWarehouseId", o.supplier_id AS "supplierId",
                    o.quantity, o.total_value AS "totalValue", o.freight_cost AS "freightCost",
                    r.shipment_id AS "shipmentId", r.distance_miles AS "distanceMiles", r.lead_days AS "leadDays",
                    %s AS "leavesOn", o.expected_arrival AS "expectedArrival", %s AS status,
                    o.started_at AS "startedAt", o.arrived_at AS "arrivedAt",
                    o.created_by AS "createdBy", o.created_at AS "createdAt"
                """.formatted(LEAVES, STATUS) + from
                + " ORDER BY o.created_at DESC, o.order_id DESC, o.line_no OFFSET :offset LIMIT :size")
                .param("kind", blank(kind))
                .param("status", blank(status))
                .param("today", today())
                .param("offset", page * size)
                .param("size", size)
                .query((rs, row) -> {
                    Map<String, Object> item = new java.util.LinkedHashMap<>();
                    for (String column : columns) {
                        item.put(column, rs.getObject(column));
                    }
                    return item;
                })
                .list();
        return PageResponse.of(items, page, size, total);
    }

    /** Moves every line of one order to IN_TRANSIT or ARRIVED. Arriving also counts as having started. */
    @Transactional
    public Map<String, Object> advance(String orderId, String to) {
        if (!List.of("IN_TRANSIT", "ARRIVED").contains(to)) {
            throw ApiException.badRequest("status must be IN_TRANSIT or ARRIVED");
        }
        String current = jdbc.sql("""
                SELECT %s FROM app.draft_order o
                JOIN app.recommendation r ON r.recommendation_id = o.recommendation_id
                WHERE o.order_id = :orderId
                ORDER BY o.line_no LIMIT 1
                """.formatted(STATUS))
                .param("orderId", orderId)
                .param("today", today())
                .query(String.class)
                .optional()
                .orElse(null);
        if (current == null) {
            throw ApiException.notFound("order " + orderId + " not found");
        }
        if (STATUSES.indexOf(to) <= STATUSES.indexOf(current)) {
            throw ApiException.conflict("order " + orderId + " is already " + label(current));
        }
        jdbc.sql("""
                UPDATE app.draft_order
                SET status = :to,
                    started_at = COALESCE(started_at, now()),
                    arrived_at = CASE WHEN :to = 'ARRIVED' THEN now() ELSE arrived_at END
                WHERE order_id = :orderId
                """)
                .param("to", to)
                .param("orderId", orderId)
                .update();
        audit.record("ARRIVED".equals(to) ? "ORDER_ARRIVED" : "ORDER_STARTED", "draft_order", orderId,
                Map.of("status", current), Map.of("status", to));
        return Map.of("orderId", orderId, "status", to);
    }

    private static String label(String status) {
        return switch (status) {
            case "IN_TRANSIT" -> "on the way";
            case "ARRIVED" -> "arrived";
            default -> "not started";
        };
    }

    private static String blank(String value) {
        return value == null || value.isBlank() ? null : value;
    }
}
