package com.rakazo.homewidget

import java.util.Calendar
import java.util.GregorianCalendar
import java.util.TimeZone

/** 폰 달력의 일정. 그릴 때마다 읽고 저장하지 않는다. 가릴 때는 제목이 null이다. */
internal data class Event(val title: String?, val begin: Long, val end: Long, val allDay: Boolean)

/** 일정 자리에 보일 것. */
internal sealed interface Schedule {
  data object AskAccess : Schedule
  /** 가릴 때는 오늘 남은 일정의 수만 보인다. */
  data class Remaining(val count: Int) : Schedule
  data class Next(val event: Event) : Schedule
  data object Empty : Schedule
}

/** `events`는 달력을 허락하지 않았거나 읽지 못했으면 null이다. */
internal fun schedule(titles: Boolean, events: List<Event>?, now: Long, zone: TimeZone): Schedule {
  val left = events?.filter { it.end > now } ?: return Schedule.AskAccess
  if (!titles) return Schedule.Remaining(left.count { it.begin < midnight(now, zone, days = 1) })
  // 가장 가까운 날에서 시작할 것, 하고 있는 것, 종일 일정 순서로 고른다.
  val next = left.minWithOrNull(
    compareBy<Event>(
      { midnight(maxOf(it.begin, now), zone) },
      { it.allDay },
      { it.begin <= now },
      { it.begin },
    ),
  )
  return next?.let(Schedule::Next) ?: Schedule.Empty
}

/** 앱이나 달력이 바뀌지 않아도 위젯에 보이는 것이 달라지는 가장 가까운 때. */
internal fun nextChange(events: List<Event>?, workAt: Long?, now: Long, zone: TimeZone): Long =
  (events.orEmpty().flatMap { listOf(it.begin, it.end) } +
    listOfNotNull(workAt?.plus(DAY)) +
    midnight(now, zone, days = 1)).filter { it > now }.min()

/** `at`이 든 날의 자정에서 `days`일 뒤 자정. 서머타임으로 하루가 23시간이나 25시간이어도 맞다. */
internal fun midnight(at: Long, zone: TimeZone, days: Int = 0): Long =
  GregorianCalendar(zone).run {
    timeInMillis = at
    dayStart(zone, days)
  }

/** 안드로이드는 종일 일정을 세계 표준시 자정으로 둔다. 같은 날짜의 이 폰 자정으로 옮긴다. */
internal fun localDay(utcMidnight: Long, zone: TimeZone): Long =
  GregorianCalendar(TimeZone.getTimeZone("UTC")).run {
    timeInMillis = utcMidnight
    dayStart(zone)
  }

private fun Calendar.dayStart(zone: TimeZone, days: Int = 0): Long =
  GregorianCalendar(zone).also {
    it.clear()
    it.set(get(Calendar.YEAR), get(Calendar.MONTH), get(Calendar.DAY_OF_MONTH) + days)
  }.timeInMillis
