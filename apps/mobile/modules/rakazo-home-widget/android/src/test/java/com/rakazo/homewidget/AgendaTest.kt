package com.rakazo.homewidget

import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.GregorianCalendar
import java.util.TimeZone

class AgendaTest {
  private val seoul = TimeZone.getTimeZone("Asia/Seoul")
  private val losAngeles = TimeZone.getTimeZone("America/Los_Angeles")

  private fun time(day: Int, hour: Int, minute: Int = 0, zone: TimeZone = seoul, month: Int = 12): Long =
    GregorianCalendar(zone).apply {
      clear()
      set(2026, month - 1, day, hour, minute)
    }.timeInMillis

  private fun timed(title: String, begin: Long, hours: Int = 1) =
    Event(title, begin, begin + hours * 60 * 60 * 1000L, allDay = false)

  private fun allDay(title: String, day: Int) = Event(title, time(day, 0), time(day + 1, 0), allDay = true)

  private fun events(vararg events: Event) = Reading.Events(events.toList())

  private fun next(now: Long, vararg events: Event): String? =
    (schedule(true, events(*events), now, seoul) as? Schedule.Next)?.event?.title

  @Test
  fun `그날의 시작할 일정, 하고 있는 일정, 종일 일정 순서로 고르고 끝난 것은 뺀다`() {
    val events = arrayOf(
      allDay("연휴", 24),
      timed("회의", time(24, 14), hours = 2),
      timed("치과", time(24, 15)),
      allDay("성탄절", 25),
      timed("저녁", time(25, 18)),
    )
    assertEquals("회의", next(time(24, 9), *events))
    assertEquals("치과", next(time(24, 14), *events))
    assertEquals("회의", next(time(24, 15), *events))
    assertEquals("연휴", next(time(24, 16), *events))
    assertEquals("저녁", next(time(25, 0), *events))
    assertEquals("성탄절", next(time(25, 19), *events))
    assertEquals(Schedule.Empty, schedule(true, events(*events), time(26, 0), seoul))
  }

  @Test
  fun `허락이 없으면 묻지 않고 허락을 청하고, 허락했는데 읽지 못하면 읽지 못했다고 한다`() {
    fun shown(allowed: Boolean, query: () -> List<Event>?) =
      listOf(true, false).map { schedule(it, reading(allowed, query), time(24, 9), seoul) }.distinct()
    assertEquals(listOf(Schedule.AskAccess), shown(false) { error("허락 없이 물었다") })
    assertEquals(listOf(Schedule.Unread), shown(true) { null })
    assertEquals(listOf(Schedule.Unread), shown(true) { throw SecurityException() })
    assertEquals(listOf(Schedule.Empty, Schedule.Remaining(0)), shown(true) { emptyList() })
  }

  @Test
  fun `가릴 때는 오늘 남은 일정의 수만 보인다`() {
    val events = events(
      timed("끝남", time(24, 8)),
      timed("회의", time(24, 14)),
      allDay("연휴", 24),
      timed("내일", time(25, 9)),
    )
    assertEquals(Schedule.Remaining(2), schedule(false, events, time(24, 12), seoul))
    assertEquals(Schedule.Remaining(0), schedule(false, events(), time(24, 12), seoul))
  }

  @Test
  fun `종일 일정은 시간대가 앞이든 뒤든 같은 날짜의 자정에 시작한다`() {
    val utc = time(24, 0, zone = TimeZone.getTimeZone("UTC"))
    for (zone in listOf(seoul, losAngeles)) assertEquals(time(24, 0, zone = zone), localDay(utc, zone))
  }

  @Test
  fun `다음에 바뀌는 때는 시작, 끝, 자정, 확인할 일이 하루 지나는 때 가운데 가장 가깝다`() {
    val meeting = events(timed("회의", time(24, 14)))
    val stale = time(24, 14, 30)
    assertEquals(time(24, 14), nextChange(meeting, stale - DAY, time(24, 9), seoul))
    assertEquals(stale, nextChange(meeting, stale - DAY, time(24, 14), seoul))
    assertEquals(time(24, 15), nextChange(meeting, stale - DAY, stale, seoul))
    assertEquals(time(25, 0), nextChange(meeting, stale - DAY, time(24, 15), seoul))
    assertEquals(time(25, 0), nextChange(Reading.Failed, null, time(24, 15), seoul))
  }

  @Test
  fun `서머타임이 끝나 25시간인 날도 자정을 맞게 찾는다`() {
    val now = time(1, 12, zone = losAngeles, month = 11)
    assertEquals(time(1, 0, zone = losAngeles, month = 11), midnight(now, losAngeles))
    assertEquals(time(2, 0, zone = losAngeles, month = 11), midnight(now, losAngeles, days = 1))
    assertEquals(25L, (midnight(now, losAngeles, days = 1) - midnight(now, losAngeles)) / 3_600_000)
  }
}
