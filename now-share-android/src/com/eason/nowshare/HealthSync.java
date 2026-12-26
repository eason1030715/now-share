package com.eason.nowshare;

import android.annotation.TargetApi;
import android.content.Context;
import android.health.connect.AggregateRecordsRequest;
import android.health.connect.AggregateRecordsResponse;
import android.health.connect.HealthConnectException;
import android.health.connect.HealthConnectManager;
import android.health.connect.ReadRecordsRequestUsingFilters;
import android.health.connect.ReadRecordsResponse;
import android.health.connect.TimeInstantRangeFilter;
import android.health.connect.datatypes.*;
import android.os.OutcomeReceiver;

import org.json.JSONException;
import org.json.JSONObject;

import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

// Reads Health Connect (Android 14+). Weight and everything derived from it (including total calories), reproductive records,
// medical records and exercise routes (location) are never requested or read.
@TargetApi(34)
final class HealthSync {
    static final String[] PERMISSIONS = {
        "HEART_RATE", "RESTING_HEART_RATE", "HEART_RATE_VARIABILITY", "OXYGEN_SATURATION", "RESPIRATORY_RATE",
        "BODY_TEMPERATURE", "SKIN_TEMPERATURE", "BLOOD_PRESSURE", "BLOOD_GLUCOSE", "VO2_MAX", "HEIGHT",
        "STEPS", "DISTANCE", "ACTIVE_CALORIES_BURNED", "FLOORS_CLIMBED",
        "ELEVATION_GAINED", "EXERCISE", "SPEED", "POWER", "WHEELCHAIR_PUSHES", "SLEEP", "HYDRATION", "NUTRITION",
    };

    static String permission(String type) {
        return "android.permission.health.READ_" + type;
    }

    private interface Call<T> {
        void run(OutcomeReceiver<T, HealthConnectException> receiver);
    }

    private interface Reader {
        void read() throws Exception;
    }

    // The first read error of the last run, to show instead of a bare "no data".
    static volatile String lastError = "";

    private final HealthConnectManager manager;
    private final JSONObject out = new JSONObject();
    private final Instant now = Instant.now();
    private final Instant dayStart = LocalDate.now().atStartOfDay(ZoneId.systemDefault()).toInstant();
    private final Instant recent = now.minus(Duration.ofHours(24));
    private final Instant longAgo = now.minus(Duration.ofDays(365));

    private HealthSync(Context context) {
        manager = context.getSystemService(HealthConnectManager.class);
    }

    // Blocking: call from a background thread. Items without permission or data are left out.
    static JSONObject read(Context context) {
        lastError = "";
        HealthSync sync = new HealthSync(context);
        if (sync.manager != null) sync.readAll();
        return sync.out;
    }

    private static <T> T await(Call<T> call) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<T> result = new AtomicReference<>();
        call.run(new OutcomeReceiver<T, HealthConnectException>() {
            @Override
            public void onResult(T value) {
                result.set(value);
                done.countDown();
            }

            @Override
            public void onError(HealthConnectException error) {
                if (error.getErrorCode() != HealthConnectException.ERROR_SECURITY && lastError.isEmpty()) lastError = "錯誤 " + error.getErrorCode() + "：" + error.getMessage();
                done.countDown();
            }
        });
        done.await(10, TimeUnit.SECONDS);
        return result.get();
    }

    private <T extends android.health.connect.datatypes.Record> List<T> records(Class<T> type, Instant from, int count) throws Exception {
        ReadRecordsRequestUsingFilters<T> request = new ReadRecordsRequestUsingFilters.Builder<>(type)
            .setTimeRangeFilter(new TimeInstantRangeFilter.Builder().setStartTime(from).setEndTime(now).build())
            .setAscending(false)
            .setPageSize(count)
            .build();
        ReadRecordsResponse<T> response = await(receiver -> manager.readRecords(request, Runnable::run, receiver));
        return response == null ? new ArrayList<>() : response.getRecords();
    }

    private <T extends android.health.connect.datatypes.Record> T latest(Class<T> type, Instant from) throws Exception {
        List<T> found = records(type, from, 1);
        return found.isEmpty() ? null : found.get(0);
    }

    // Today's total. Health Connect removes duplicates between apps when it aggregates.
    private <T> T total(AggregationType<T> type) throws Exception {
        AggregateRecordsRequest<T> request = new AggregateRecordsRequest.Builder<T>(
            new TimeInstantRangeFilter.Builder().setStartTime(dayStart).setEndTime(now).build())
            .addAggregationType(type)
            .build();
        AggregateRecordsResponse<T> response = await(receiver -> manager.aggregate(request, Runnable::run, receiver));
        return response == null ? null : response.get(type);
    }

    private void put(String name, double value, Instant at) throws JSONException {
        out.put(name, new JSONObject().put("value", value).put("at", at.toEpochMilli()));
    }

    private void total(String name, Number value, double scale) throws JSONException {
        if (value != null && value.doubleValue() > 0) put(name, value.doubleValue() * scale, now);
    }

    // One failing item (no permission, or a type this phone does not have) must not stop the rest.
    private static void attempt(Reader reader) {
        try {
            reader.read();
        } catch (Throwable ignored) {
            // Left out of this upload.
        }
    }

    private void readAll() {
        attempt(() -> {
            HeartRateRecord r = latest(HeartRateRecord.class, recent);
            if (r == null) return;
            HeartRateRecord.HeartRateSample last = null;
            for (HeartRateRecord.HeartRateSample s : r.getSamples()) {
                if (last == null || s.getTime().isAfter(last.getTime())) last = s;
            }
            if (last != null) put("heartRate", last.getBeatsPerMinute(), last.getTime());
        });
        attempt(() -> {
            RestingHeartRateRecord r = latest(RestingHeartRateRecord.class, recent);
            if (r != null) put("restingHeartRate", r.getBeatsPerMinute(), r.getTime());
        });
        attempt(() -> {
            HeartRateVariabilityRmssdRecord r = latest(HeartRateVariabilityRmssdRecord.class, recent);
            if (r != null) put("hrv", r.getHeartRateVariabilityMillis(), r.getTime());
        });
        attempt(() -> {
            OxygenSaturationRecord r = latest(OxygenSaturationRecord.class, recent);
            if (r != null) put("spo2", r.getPercentage().getValue(), r.getTime());
        });
        attempt(() -> {
            RespiratoryRateRecord r = latest(RespiratoryRateRecord.class, recent);
            if (r != null) put("respiratoryRate", r.getRate(), r.getTime());
        });
        attempt(() -> {
            BodyTemperatureRecord r = latest(BodyTemperatureRecord.class, recent);
            if (r != null) put("bodyTemp", r.getTemperature().getInCelsius(), r.getTime());
        });
        attempt(() -> {
            SkinTemperatureRecord r = latest(SkinTemperatureRecord.class, recent);
            if (r == null || r.getDeltas().isEmpty()) return;
            SkinTemperatureRecord.Delta d = Collections.max(r.getDeltas(), Comparator.comparing(x -> x.getTime()));
            put("skinTempDelta", d.getDelta().getInCelsius(), d.getTime());
        });
        attempt(() -> {
            BloodPressureRecord r = latest(BloodPressureRecord.class, recent);
            if (r == null) return;
            put("systolic", r.getSystolic().getInMillimetersOfMercury(), r.getTime());
            put("diastolic", r.getDiastolic().getInMillimetersOfMercury(), r.getTime());
        });
        attempt(() -> {
            BloodGlucoseRecord r = latest(BloodGlucoseRecord.class, recent);
            if (r != null) put("bloodGlucose", r.getLevel().getInMillimolesPerLiter(), r.getTime());
        });
        attempt(() -> {
            Vo2MaxRecord r = latest(Vo2MaxRecord.class, longAgo);
            if (r != null) put("vo2max", r.getVo2MillilitersPerMinuteKilogram(), r.getTime());
        });
        attempt(() -> {
            HeightRecord r = latest(HeightRecord.class, longAgo);
            if (r != null) put("heightCm", r.getHeight().getInMeters() * 100, r.getTime());
        });
        attempt(() -> total("steps", total(StepsRecord.STEPS_COUNT_TOTAL), 1));
        attempt(() -> {
            android.health.connect.datatypes.units.Length v = total(DistanceRecord.DISTANCE_TOTAL);
            if (v != null) total("distanceKm", v.getInMeters(), 0.001);
        });
        attempt(() -> {
            // Health Connect counts energy in small calories.
            android.health.connect.datatypes.units.Energy v = total(ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL);
            if (v != null) total("calories", v.getInCalories(), 0.001);
        });
        attempt(() -> total("floors", total(FloorsClimbedRecord.FLOORS_CLIMBED_TOTAL), 1));
        attempt(() -> {
            android.health.connect.datatypes.units.Length v = total(ElevationGainedRecord.ELEVATION_GAINED_TOTAL);
            if (v != null) total("elevationM", v.getInMeters(), 1);
        });
        attempt(() -> total("exerciseMinutes", total(ExerciseSessionRecord.EXERCISE_DURATION_TOTAL), 1.0 / 60000));
        attempt(() -> total("wheelchairPushes", total(WheelchairPushesRecord.WHEEL_CHAIR_PUSHES_COUNT_TOTAL), 1));
        attempt(() -> {
            android.health.connect.datatypes.units.Volume v = total(HydrationRecord.VOLUME_TOTAL);
            if (v != null) total("hydrationMl", v.getInLiters(), 1000);
        });
        attempt(() -> {
            android.health.connect.datatypes.units.Energy v = total(NutritionRecord.ENERGY_TOTAL);
            if (v != null) total("nutritionKcal", v.getInCalories(), 0.001);
        });
        attempt(() -> {
            SpeedRecord r = latest(SpeedRecord.class, recent);
            if (r == null || r.getSamples().isEmpty()) return;
            SpeedRecord.SpeedRecordSample s = Collections.max(r.getSamples(), Comparator.comparing(x -> x.getTime()));
            put("speedKmh", s.getSpeed().getInMetersPerSecond() * 3.6, s.getTime());
        });
        attempt(() -> {
            PowerRecord r = latest(PowerRecord.class, recent);
            if (r == null || r.getSamples().isEmpty()) return;
            PowerRecord.PowerRecordSample s = Collections.max(r.getSamples(), Comparator.comparing(x -> x.getTime()));
            put("powerW", s.getPower().getInWatts(), s.getTime());
        });
        attempt(() -> {
            StepsCadenceRecord r = latest(StepsCadenceRecord.class, recent);
            if (r == null || r.getSamples().isEmpty()) return;
            StepsCadenceRecord.StepsCadenceRecordSample s = Collections.max(r.getSamples(), Comparator.comparing(x -> x.getTime()));
            put("cadenceSpm", s.getRate(), s.getTime());
        });
        attempt(this::readSleep);
    }

    // The most recent night: total and each stage.
    private void readSleep() throws Exception {
        List<SleepSessionRecord> sessions = records(SleepSessionRecord.class, now.minus(Duration.ofHours(36)), 10);
        Instant latestEnd = null;
        for (SleepSessionRecord r : sessions) {
            if (latestEnd == null || r.getEndTime().isAfter(latestEnd)) latestEnd = r.getEndTime();
        }
        // The longest session among those that ended around the latest one, so a nap does not replace the night.
        SleepSessionRecord night = null;
        for (SleepSessionRecord r : sessions) {
            if (r.getEndTime().isBefore(latestEnd.minus(Duration.ofHours(12)))) continue;
            if (night == null || Duration.between(r.getStartTime(), r.getEndTime())
                    .compareTo(Duration.between(night.getStartTime(), night.getEndTime())) > 0) night = r;
        }
        if (night == null) return;
        long deep = 0, light = 0, rem = 0, awake = 0;
        for (SleepSessionRecord.Stage s : night.getStages()) {
            long seconds = Duration.between(s.getStartTime(), s.getEndTime()).getSeconds();
            switch (s.getType()) {
                case SleepSessionRecord.StageType.STAGE_TYPE_SLEEPING_DEEP: deep += seconds; break;
                case SleepSessionRecord.StageType.STAGE_TYPE_SLEEPING_LIGHT: light += seconds; break;
                case SleepSessionRecord.StageType.STAGE_TYPE_SLEEPING_REM: rem += seconds; break;
                case SleepSessionRecord.StageType.STAGE_TYPE_AWAKE:
                case SleepSessionRecord.StageType.STAGE_TYPE_AWAKE_IN_BED:
                case SleepSessionRecord.StageType.STAGE_TYPE_AWAKE_OUT_OF_BED: awake += seconds; break;
                default: break;
            }
        }
        Instant end = night.getEndTime();
        put("sleepMinutes", (Duration.between(night.getStartTime(), end).getSeconds() - awake) / 60.0, end);
        if (deep > 0) put("deepSleepMinutes", deep / 60.0, end);
        if (light > 0) put("lightSleepMinutes", light / 60.0, end);
        if (rem > 0) put("remSleepMinutes", rem / 60.0, end);
        if (awake > 0) put("awakeMinutes", awake / 60.0, end);
    }
}
