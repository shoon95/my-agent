package com.rakazo.homewidget

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.database.Cursor
import android.provider.CalendarContract.Attendees
import android.provider.CalendarContract.Instances
import java.util.TimeZone

/** 숨긴 달력, 거절한 초대, 취소된 일정은 뺀다. 초대가 아니면 뒤의 두 값이 비어 있어 `IS NOT`으로 견준다. */
private const val SHOWN =
  "${Instances.VISIBLE} = 1" +
    " AND ${Instances.SELF_ATTENDEE_STATUS} IS NOT ${Attendees.ATTENDEE_STATUS_DECLINED}" +
    " AND ${Instances.STATUS} IS NOT ${Instances.STATUS_CANCELED}"

internal fun calendarAllowed(context: Context) =
  context.checkSelfPermission(Manifest.permission.READ_CALENDAR) == PackageManager.PERMISSION_GRANTED

/** 앞으로 이레의 일정. 달력을 허락하지 않았거나 읽지 못했으면 null이다. */
internal fun readEvents(context: Context, titles: Boolean, now: Long, zone: TimeZone): List<Event>? {
  if (!calendarAllowed(context)) return null
  // 종일 일정은 세계 표준시로 끝나, 시간대가 뒤인 곳에서는 오늘 것이 벌써 끝난 것으로 나온다.
  val range = Instances.CONTENT_URI.buildUpon()
    .appendPath("${now - DAY}")
    .appendPath("${now + 7 * DAY}")
    .build()
  val columns = listOfNotNull(
    Instances.BEGIN,
    Instances.END,
    Instances.ALL_DAY,
    Instances.TITLE.takeIf { titles },
  )
  return try {
    context.contentResolver.query(range, columns.toTypedArray(), SHOWN, null, null)?.use {
      buildList { while (it.moveToNext()) add(it.event(titles, zone)) }
    }
  } catch (_: RuntimeException) {
    null
  }
}

private fun Cursor.event(titles: Boolean, zone: TimeZone): Event {
  val allDay = getInt(2) == 1
  fun time(column: Int) = getLong(column).let { if (allDay) localDay(it, zone) else it }
  return Event(if (titles) getString(3) else null, time(0), time(1), allDay)
}
