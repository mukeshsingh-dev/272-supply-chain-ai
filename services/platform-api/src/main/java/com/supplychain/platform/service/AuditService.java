package com.supplychain.platform.service;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.supplychain.platform.api.Actor;
import com.supplychain.platform.api.RequestIdFilter;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

/**
 * Writes and reads the append-only audit trail in {@code app.audit_log}.
 *
 * <p>Each entry records who acted (username and roles), what they did, which entity changed, JSON snapshots
 * before and after, and the request id. A database trigger rejects UPDATE, DELETE and TRUNCATE on the
 * table (see ADR 0006), so this class only inserts and selects.
 */
@Service
public class AuditService {
    private final JdbcClient jdbc;
    private final ObjectMapper objectMapper;
    private final HttpServletRequest request;

    public AuditService(JdbcClient jdbc, ObjectMapper objectMapper, HttpServletRequest request) {
        this.jdbc = jdbc;
        this.objectMapper = objectMapper;
        this.request = request;
    }

    /** Records an action by the current authenticated user within the current HTTP request. */
    public void record(String action, String entityType, String entityId, Object before, Object after) {
        record(Actor.current(), currentRequestId(), action, entityType, entityId, before, after);
    }

    /** The request id that {@code RequestIdFilter} stored on the current request, or null if none. */
    public String currentRequestId() {
        Object requestId = request.getAttribute(RequestIdFilter.ATTRIBUTE);
        return requestId == null ? null : requestId.toString();
    }

    /**
     * Records an action with an explicit actor and request id. Background work such as an optimization run
     * executes off the request thread, so it passes the values it captured when the run was started.
     */
    public void record(
            Actor actor, String requestId, String action, String entityType, String entityId, Object before, Object after) {
        try {
            jdbc.sql("""
                    INSERT INTO app.audit_log
                        (actor, actor_roles, action, entity_type, entity_id, "before", "after", request_id)
                    VALUES (:actor, CAST(:roles AS jsonb), :action, :entityType, :entityId,
                            CAST(:before AS jsonb), CAST(:after AS jsonb), :requestId)
                    """)
                    .param("actor", actor.username())
                    .param("roles", objectMapper.writeValueAsString(actor.roles()))
                    .param("action", action)
                    .param("entityType", entityType)
                    .param("entityId", entityId)
                    .param("before", serialize(before))
                    .param("after", serialize(after))
                    .param("requestId", requestId)
                    .update();
        } catch (JsonProcessingException exception) {
            throw new IllegalStateException("audit record could not be serialized", exception);
        }
    }

    /**
     * Returns one page of audit entries, newest first, optionally filtered by entity type and/or actor.
     * A null filter matches everything; the CAST lets PostgreSQL type a null parameter.
     */
    public List<java.util.Map<String, Object>> list(String entityType, String actorName, int page, int size) {
        String filter = " WHERE (CAST(:entityType AS text) IS NULL OR entity_type = :entityType)"
                + " AND (CAST(:actorName AS text) IS NULL OR actor = :actorName)";
        long total = jdbc.sql("SELECT count(*) FROM app.audit_log" + filter)
                .param("entityType", entityType)
                .param("actorName", actorName)
                .query(Long.class)
                .single();
        List<java.util.Map<String, Object>> items = jdbc.sql("""
                SELECT audit_id AS "auditId", occurred_at AS "occurredAt", actor, actor_roles AS "actorRoles",
                       action, entity_type AS "entityType", entity_id AS "entityId",
                       "before"::text AS "before", "after"::text AS "after", request_id AS "requestId"
                FROM app.audit_log
                """ + filter + " ORDER BY occurred_at DESC, audit_id DESC OFFSET :offset LIMIT :size")
                .param("entityType", entityType)
                .param("actorName", actorName)
                .param("offset", (long) page * size)
                .param("size", size)
                .query((rs, row) -> {
                    java.util.Map<String, Object> result = new java.util.LinkedHashMap<>();
                    result.put("auditId", rs.getLong("auditId"));
                    result.put("occurredAt", rs.getObject("occurredAt"));
                    result.put("actor", rs.getString("actor"));
                    try {
                        result.put("actorRoles", objectMapper.readValue(rs.getString("actorRoles"), List.class));
                    } catch (JsonProcessingException exception) {
                        throw new IllegalStateException("stored audit roles are not valid JSON", exception);
                    }
                    result.put("action", rs.getString("action"));
                    result.put("entityType", rs.getString("entityType"));
                    result.put("entityId", rs.getString("entityId"));
                    result.put("before", rs.getString("before"));
                    result.put("after", rs.getString("after"));
                    result.put("requestId", rs.getString("requestId"));
                    return result;
                })
                .list();
        return items;
    }

    /** Total entries matching the same filters as {@link #list}, used for pagination. */
    public long count(String entityType, String actorName) {
        String filter = " WHERE (CAST(:entityType AS text) IS NULL OR entity_type = :entityType)"
                + " AND (CAST(:actorName AS text) IS NULL OR actor = :actorName)";
        return jdbc.sql("SELECT count(*) FROM app.audit_log" + filter)
                .param("entityType", entityType)
                .param("actorName", actorName)
                .query(Long.class)
                .single();
    }

    private String serialize(Object value) throws JsonProcessingException {
        return value == null ? null : objectMapper.writeValueAsString(value);
    }
}
