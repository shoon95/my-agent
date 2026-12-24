package com.rakazo.phonedata

import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Test

private val seoul = ZoneId.of("Asia/Seoul")
private val newYork = ZoneId.of("America/New_York")

private fun at(time: String) = Instant.parse(time)

private fun sleep(start: String, end: String) = Span(at(start), at(end))

/** Answers as Android does: a total counts time that several apps recorded once, and is null without any. */
private class Phone(
  private val sleeps: List<Span> = emptyList(),
  private val awake: Duration = Duration.ZERO,
  private val steps: Map<Instant, Long> = emptyMap(),
  override val stepsAllowed: Boolean = true,
  override val sleepAllowed: Boolean = true,
) : HealthStore {
  val asked = mutableListOf<Span>()

  override fun steps(span: Span): Long? {
    check(stepsAllowed)
    asked += span
    return steps.filterKeys { it >= span.start && it < span.end }.values.takeIf { it.isNotEmpty() }?.sum()
  }

  override fun sleeps(span: Span): List<Span> {
    check(sleepAllowed)
    asked += span
    return sleeps.filter { it.start >= span.start && it.start < span.end }
  }

  override fun sleptMillis(span: Span): Long? {
    val minutes =
      generateSequence(span.start) { it.plusSeconds(60) }
        .takeWhile { it < span.end }
        .count { minute -> sleeps.any { minute >= it.start && minute < it.end } }
    return if (minutes == 0) null else minutes * 60_000L - awake.toMillis()
  }
}

class HealthDaysTest {
  private fun Phone.sleepMinutes(count: Int, now: String, zone: ZoneId = seoul) =
    readDays(count, at(now), zone, this).associate { it["date"] to it["sleepMinutes"] }

  @Test
  fun `counts a night that two apps recorded once, on the day the owner woke up`() {
    // 23:00 to 07:00 on the watch, 23:30 to 07:20 on the phone.
    val watch = sleep("2026-12-22T14:00:00Z", "2026-12-22T22:00:00Z")
    val phone = sleep("2026-12-22T14:30:00Z", "2026-12-22T22:20:00Z")
    val store = Phone(listOf(phone, watch), awake = Duration.ofMinutes(20))
    assertEquals(
      mapOf("2026-12-22" to null, "2026-12-23" to 480L, "2026-12-24" to null),
      store.sleepMinutes(3, "2026-12-24T03:00:00Z"),
    )
  }

  @Test
  fun `joins only sleep that overlaps`() {
    val night = sleep("2026-12-22T14:00:00Z", "2026-12-22T22:00:00Z")
    val within = sleep("2026-12-22T15:00:00Z", "2026-12-22T16:00:00Z")
    val after = sleep("2026-12-22T22:00:00Z", "2026-12-22T23:00:00Z")
    assertEquals(listOf(night, after), joinOverlaps(listOf(after, within, night)))
  }

  @Test
  fun `adds a nap to the night before it, and the last night belongs to today`() {
    val night = sleep("2026-12-23T15:00:00Z", "2026-12-23T21:00:00Z")
    val nap = sleep("2026-12-24T05:00:00Z", "2026-12-24T05:30:00Z")
    assertEquals(
      mapOf("2026-12-24" to 390L),
      Phone(listOf(night, nap)).sleepMinutes(1, "2026-12-24T06:00:00Z"),
    )
  }

  @Test
  fun `tells a day without a record from a day without steps`() {
    val store = Phone(steps = mapOf(at("2026-12-22T03:00:00Z") to 0, at("2026-12-24T03:00:00Z") to 7213))
    assertEquals(
      listOf(
        mapOf("date" to "2026-12-22", "steps" to 0L, "sleepMinutes" to null),
        mapOf("date" to "2026-12-23", "steps" to null, "sleepMinutes" to null),
        mapOf("date" to "2026-12-24", "steps" to 7213L, "sleepMinutes" to null),
      ),
      readDays(3, at("2026-12-24T06:00:00Z"), seoul, store),
    )
  }

  @Test
  fun `leaves out what the owner did not allow, and does not read it`() {
    val now = at("2026-12-24T06:00:00Z")
    val read = { store: Phone -> readDays(1, now, seoul, store).single().keys }
    assertEquals(setOf("date", "steps"), read(Phone(sleepAllowed = false)))
    assertEquals(setOf("date", "sleepMinutes"), read(Phone(stepsAllowed = false)))
  }

  @Test
  fun `follows the phone's own days, also when it travels or the clocks change`() {
    val steps = mapOf(at("2026-12-23T16:00:00Z") to 100L)
    val dayOfSteps = { zone: ZoneId ->
      readDays(2, at("2026-12-24T12:00:00Z"), zone, Phone(steps = steps)).single { it["steps"] != null }["date"]
    }
    assertEquals("2026-12-24", dayOfSteps(seoul))
    assertEquals("2026-12-23", dayOfSteps(newYork))

    val hours = { now: String ->
      val store = Phone(sleepAllowed = false)
      readDays(3, at(now), newYork, store)
      store.asked.map { Duration.between(it.start, it.end).toHours() }
    }
    assertEquals(listOf(24L, 23L, 24L), hours("2026-03-09T12:00:00Z"))
    assertEquals(listOf(24L, 25L, 24L), hours("2026-11-02T12:00:00Z"))
    // 22:00 to 06:00 by the wall clock of the night that lost an hour.
    val shortNight = sleep("2026-03-08T03:00:00Z", "2026-03-08T10:00:00Z")
    assertEquals(420L, Phone(listOf(shortNight)).sleepMinutes(1, "2026-03-08T12:00:00Z", newYork)["2026-03-08"])
  }

  @Test
  fun `looks for the first night from the day before, however many days it reads`() {
    val firstNightFrom = { count: Int ->
      val store = Phone(stepsAllowed = false)
      readDays(count, at("2026-12-24T06:00:00Z"), seoul, store)
      store.asked.single().start
    }
    assertEquals(at("2026-12-22T15:00:00Z"), firstNightFrom(1))
    assertEquals(at("2026-11-23T15:00:00Z"), firstNightFrom(30))
    // Asked late in the evening, the first day still has its night.
    val night = sleep("2026-11-24T14:00:00Z", "2026-11-24T22:00:00Z")
    assertEquals(480L, Phone(listOf(night)).sleepMinutes(30, "2026-12-24T14:45:00Z")["2026-11-25"])
  }
}
