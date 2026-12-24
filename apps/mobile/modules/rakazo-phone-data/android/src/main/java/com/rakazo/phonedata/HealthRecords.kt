package com.rakazo.phonedata

import android.annotation.TargetApi
import android.app.ActivityManager
import android.app.ActivityManager.RunningAppProcessInfo
import android.content.Context
import android.content.pm.PackageManager
import android.health.connect.AggregateRecordsRequest
import android.health.connect.AggregateRecordsResponse
import android.health.connect.HealthConnectException
import android.health.connect.HealthConnectManager
import android.health.connect.HealthPermissions.READ_SLEEP
import android.health.connect.HealthPermissions.READ_STEPS
import android.health.connect.ReadRecordsRequestUsingFilters
import android.health.connect.ReadRecordsResponse
import android.health.connect.TimeInstantRangeFilter
import android.health.connect.datatypes.AggregationType
import android.health.connect.datatypes.SleepSessionRecord
import android.health.connect.datatypes.StepsRecord
import android.os.OutcomeReceiver
import java.time.Instant
import java.time.ZoneId
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit

/** Steps and sleep from the store that is part of Android since 14. Reads only. */
@TargetApi(34)
internal class HealthRecords(private val context: Context) : HealthStore {
  private val manager = context.getSystemService(HealthConnectManager::class.java)
  override val stepsAllowed = granted(READ_STEPS)
  override val sleepAllowed = granted(READ_SLEEP)

  fun lastDays(count: Int): List<Map<String, Any?>> {
    val days = readDays(count, Instant.now(), ZoneId.systemDefault(), this)
    // Behind another app Android gives no error but leaves the records out.
    val process = RunningAppProcessInfo().also(ActivityManager::getMyMemoryState)
    check(process.importance == RunningAppProcessInfo.IMPORTANCE_FOREGROUND)
    return days
  }

  override fun steps(span: Span) = total(StepsRecord.STEPS_COUNT_TOTAL, span)

  override fun sleptMillis(span: Span) = total(SleepSessionRecord.SLEEP_DURATION_TOTAL, span)

  override fun sleeps(span: Span): List<Span> {
    val request =
      ReadRecordsRequestUsingFilters.Builder(SleepSessionRecord::class.java)
        .setTimeRangeFilter(filter(span))
        .setPageSize(5000)
        .build()
    return wait<ReadRecordsResponse<SleepSessionRecord>> { manager.readRecords(request, direct, it) }
      .records
      .map { Span(it.startTime, it.endTime) }
  }

  /** Android's own total, which counts what several apps recorded at the same time once. */
  private fun total(type: AggregationType<Long>, span: Span): Long? {
    val request = AggregateRecordsRequest.Builder<Long>(filter(span)).addAggregationType(type).build()
    return wait<AggregateRecordsResponse<Long>> { manager.aggregate(request, direct, it) }.get(type)
  }

  private fun filter(span: Span) =
    TimeInstantRangeFilter.Builder().setStartTime(span.start).setEndTime(span.end).build()

  private fun granted(permission: String) =
    context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED
}

private val direct = Executor { it.run() }

@TargetApi(34)
private fun <T> wait(ask: (OutcomeReceiver<T, HealthConnectException>) -> Unit): T {
  val answer = CompletableFuture<T>()
  ask(
    object : OutcomeReceiver<T, HealthConnectException> {
      override fun onResult(result: T) {
        answer.complete(result)
      }

      override fun onError(error: HealthConnectException) {
        answer.completeExceptionally(error)
      }
    }
  )
  return answer.get(20, TimeUnit.SECONDS)
}
