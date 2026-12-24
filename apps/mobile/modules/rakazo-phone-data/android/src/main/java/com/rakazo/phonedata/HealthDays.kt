package com.rakazo.phonedata

import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

internal data class Span(val start: Instant, val end: Instant)

/** What the phone's health store answers. Null where it has no record. */
internal interface HealthStore {
  val stepsAllowed: Boolean
  val sleepAllowed: Boolean

  fun steps(span: Span): Long?

  /** Every app's own records of sleep that began in this time. */
  fun sleeps(span: Span): List<Span>

  /** Time asleep in all of them together, without the time awake. */
  fun sleptMillis(span: Span): Long?
}

/** The last days of this time zone, today last. What the owner did not allow is left out. */
internal fun readDays(count: Int, now: Instant, zone: ZoneId, store: HealthStore): List<Map<String, Any?>> {
  val today = now.atZone(zone).toLocalDate()
  val days = List(count) { today.minusDays(count - 1L - it) }
  // The first night began the day before. Android itself leaves out what is older than 30 days
  // before the owner first allowed it.
  val firstNight = days.first().minusDays(1).startIn(zone)
  val sleeps = if (store.sleepAllowed) joinOverlaps(store.sleeps(Span(firstNight, now))) else emptyList()
  val byWakeDay = sleeps.groupBy { it.end.atZone(zone).toLocalDate() }
  return days.map { day ->
    buildMap {
      put("date", day.toString())
      if (store.stepsAllowed) put("steps", store.steps(Span(day.startIn(zone), day.plusDays(1).startIn(zone))))
      if (store.sleepAllowed) {
        val slept = byWakeDay[day].orEmpty().mapNotNull(store::sleptMillis)
        put("sleepMinutes", if (slept.isEmpty()) null else Duration.ofMillis(slept.sum()).toMinutes())
      }
    }
  }
}

/** A day is 23 or 25 hours long when the clocks change. */
private fun LocalDate.startIn(zone: ZoneId) = atStartOfDay(zone).toInstant()

/** Joins sleep that overlaps, such as one night saved by a watch and a phone, to count it once. */
internal fun joinOverlaps(sleeps: List<Span>): List<Span> =
  sleeps.sortedBy { it.start }.fold(emptyList()) { joined, next ->
    val last = joined.lastOrNull()
    if (last == null || next.start >= last.end) joined + next
    else joined.dropLast(1) + Span(last.start, maxOf(last.end, next.end))
  }
