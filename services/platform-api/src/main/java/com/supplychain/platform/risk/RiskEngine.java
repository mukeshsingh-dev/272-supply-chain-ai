package com.supplychain.platform.risk;

import java.time.LocalDate;
import java.util.Comparator;
import java.util.List;

/**
 * Pure stockout-risk calculation for one SKU at one warehouse or store.
 *
 * <p>Given on-hand stock, open orders and a daily demand forecast, it projects stock day by day, finds the
 * first day stock runs out, and classifies the risk as HIGH, MEDIUM or LOW. It also computes safety stock,
 * reorder point, days of cover and a case-pack-rounded order quantity. No I/O, so it is unit-tested directly;
 * {@code OptimizationService} calls it for every SKU/location cell in an optimization run.
 */
public final class RiskEngine {
    private RiskEngine() {}

    /** An open order expected to add {@code quantity} units on {@code date}. */
    public record Arrival(LocalDate date, int quantity) {}

    /**
     * Inputs for one cell. Demand and lead-time values are in units per day and days. {@code serviceLevelZ}
     * is the normal z-score for the target service level, and {@code reviewDays} is how often the cell is
     * replenished, which sets how far ahead the order quantity covers.
     */
    public record Input(
            LocalDate asOfDate,
            int onHand,
            List<Arrival> openOrders,
            List<Double> forecastDemand,
            double meanDailyDemand,
            double sdDailyDemand,
            double leadTimeDays,
            double leadTimeSdDays,
            int casePack,
            Integer shelfLifeDays,
            int safetyDays,
            int overstockDays,
            double serviceLevelZ,
            int reviewDays) {}

    /**
     * Result for one cell. {@code daysOfCover} is null when mean demand is zero, and
     * {@code projectedStockoutDate} is null when stock lasts the whole projection horizon.
     */
    public record Assessment(
            String riskLevel,
            int safetyStock,
            int reorderPoint,
            int recommendedQuantity,
            Double daysOfCover,
            LocalDate projectedStockoutDate,
            boolean overstocked) {}

    /**
     * Assesses one cell. Throws {@link IllegalArgumentException} for negative inputs or a case pack or
     * overstock threshold that is not positive.
     */
    public static Assessment assess(Input input) {
        if (input.onHand() < 0 || input.meanDailyDemand() < 0 || input.sdDailyDemand() < 0
                || input.leadTimeDays() < 0 || input.leadTimeSdDays() < 0 || input.casePack() <= 0
                || input.safetyDays() < 0 || input.overstockDays() <= 0 || input.reviewDays() < 0) {
            throw new IllegalArgumentException("risk input values are outside supported ranges");
        }
        double mean = input.meanDailyDemand();
        double lead = input.leadTimeDays();
        // Safety stock covers both demand variability over the lead time and lead-time variability:
        // z * sqrt(L * sd_demand^2 + mean^2 * sd_lead^2).
        double safety = input.serviceLevelZ()
                * Math.sqrt(lead * Math.pow(input.sdDailyDemand(), 2)
                        + Math.pow(mean, 2) * Math.pow(input.leadTimeSdDays(), 2));
        int safetyStock = (int) Math.ceil(safety);
        int reorderPoint = (int) Math.ceil(mean * lead + safety);
        // Project at least the full forecast, and always far enough to see past lead time plus safety days.
        int horizon = Math.max(
                Math.max(1, input.forecastDemand().size()),
                (int) Math.ceil(input.leadTimeDays()) + input.safetyDays() + 1);
        LocalDate stockout = null;
        double projected = input.onHand();
        for (int day = 0; day < horizon; day++) {
            LocalDate date = input.asOfDate().plusDays(day + 1L);
            for (Arrival arrival : input.openOrders()) {
                // An overdue order (date already passed) is assumed to arrive tomorrow.
                LocalDate arrivalDate = arrival.date().isBefore(input.asOfDate().plusDays(1))
                        ? input.asOfDate().plusDays(1)
                        : arrival.date();
                if (arrivalDate.equals(date)) {
                    projected += arrival.quantity();
                }
            }
            // Beyond the forecast horizon, fall back to mean daily demand.
            double demand = day < input.forecastDemand().size() ? input.forecastDemand().get(day) : mean;
            projected -= Math.max(0, demand);
            if (stockout == null && projected <= 0) {
                stockout = date;
            }
        }
        int daysToStockout = stockout == null
                ? Integer.MAX_VALUE
                : Math.toIntExact(java.time.temporal.ChronoUnit.DAYS.between(input.asOfDate(), stockout));
        // HIGH: stock runs out within the lead time, before a supplier order placed today could arrive.
        // MEDIUM: it runs out within lead time plus the safety-day buffer. LOW: later or never.
        String risk = daysToStockout <= Math.ceil(lead)
                ? "HIGH"
                : daysToStockout <= Math.ceil(lead) + input.safetyDays() ? "MEDIUM" : "LOW";
        // Days of cover counts on-hand stock plus orders arriving within the risk window, and is capped at
        // shelf life because perishable stock cannot cover demand past its expiry.
        double supply = input.onHand() + input.openOrders().stream()
                .filter(order -> !order.date().isAfter(input.asOfDate().plusDays(input.safetyDays() + (long) Math.ceil(lead))))
                .mapToInt(Arrival::quantity)
                .sum();
        Double cover = mean == 0 ? null : supply / mean;
        if (cover != null && input.shelfLifeDays() != null) {
            cover = Math.min(cover, input.shelfLifeDays());
        }
        boolean overstocked = cover != null && cover > input.overstockDays();
        // Order enough to cover forecast demand until the next order could arrive (lead time + review
        // period) plus safety stock, net of stock on hand and already on order, rounded up to whole cases.
        int targetDays = Math.max(1, (int) Math.ceil(lead) + input.reviewDays());
        double targetDemand = 0;
        for (int day = 0; day < targetDays; day++) {
            targetDemand += day < input.forecastDemand().size()
                    ? Math.max(0, input.forecastDemand().get(day))
                    : mean;
        }
        int expectedIncoming = input.openOrders().stream()
                .filter(order -> !order.date().isAfter(input.asOfDate().plusDays(targetDays)))
                .mapToInt(Arrival::quantity)
                .sum();
        int needed = Math.max(0, (int) Math.ceil(targetDemand + safetyStock - input.onHand() - expectedIncoming));
        int orderQuantity = needed == 0 ? 0 : (int) Math.ceil(needed / (double) input.casePack()) * input.casePack();
        return new Assessment(risk, safetyStock, reorderPoint, orderQuantity, cover, stockout, overstocked);
    }
}
