package com.rakazo.homewidget

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.CalendarContract
import android.text.format.DateUtils
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import java.util.TimeZone
import kotlin.concurrent.thread

/** 이 폭(dp)부터 제목 두 줄, 기준 시각, 단추 글을 보인다. */
private const val WIDE = 250
private const val ALARM_WINDOW = 10 * 60 * 1000L
private const val IMMUTABLE = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE

private val drawing = Any()

/** 그리다 실패해도 `done`으로 폰에 끝났다고 알린다. */
internal fun drawThen(context: Context, calendarChanged: Boolean = false, done: () -> Unit) {
  thread {
    try {
      draw(context, calendarChanged)
    } finally {
      done()
    }
  }
}

/** 놓인 위젯을 모두 그리고 다음에 그릴 때를 잡는다. 한 번에 하나씩 그려 마지막 것이 가장 새롭다. */
private fun draw(context: Context, calendarChanged: Boolean) = synchronized(drawing) {
  val ids = HomeWidget.ids(context)
  if (ids.isEmpty()) HomeWidget.update(context) { it?.copy(work = null) }
  val state = if (ids.isEmpty()) null else HomeWidget.state(context)
  val now = System.currentTimeMillis()
  val zone = TimeZone.getDefault()
  val calendar = state?.let { readCalendar(context, it.titles, now, zone) }
  val manager = AppWidgetManager.getInstance(context)
  for (id in ids) {
    // 폰을 세웠을 때의 크기다.
    val size = manager.getAppWidgetOptions(id)
    val wide = size.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH) >= WIDE
    val height = size.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT)
    val views = if (state == null || calendar == null) signedOut(context) else {
      signedIn(context, state, schedule(state.titles, calendar, now, zone), wide, height, now)
    }
    manager.updateAppWidget(id, views)
  }
  setAlarm(context, calendar?.let { nextChange(it, state.work?.at, now, zone) })
  // 읽지 못했어도 허락이 있으면 달력이 다시 바뀔 때 또 읽는다.
  watchCalendar(context, needed = state != null && calendarAllowed(context), calendarChanged)
}

/** 폰을 깨우지 않는다. 화면을 켤 때 늦지 않게 그리면 된다. */
private fun setAlarm(context: Context, at: Long?) {
  val alarms = context.getSystemService(AlarmManager::class.java)
  val redraw = PendingIntent.getBroadcast(
    context,
    0,
    Intent(context, HomeWidgetProvider::class.java),
    IMMUTABLE,
  )
  if (at == null) alarms.cancel(redraw)
  else alarms.setWindow(AlarmManager.RTC, at, ALARM_WINDOW, redraw)
}

private fun signedOut(context: Context) =
  RemoteViews(context.packageName, R.layout.home_widget_empty).apply {
    setOnClickPendingIntent(android.R.id.background, openApp(context, null, 0))
  }

private fun signedIn(
  context: Context,
  state: WidgetState,
  schedule: Schedule,
  wide: Boolean,
  height: Int,
  now: Long,
) = RemoteViews(context.packageName, R.layout.home_widget).apply {
  val (time, title) = when (schedule) {
    Schedule.AskAccess -> null to context.getString(R.string.home_widget_ask_calendar)
    Schedule.Unread -> null to context.getString(R.string.home_widget_calendar_unread)
    Schedule.Empty -> null to context.getString(R.string.home_widget_no_events)
    is Schedule.Remaining ->
      context.getString(R.string.home_widget_left_today) to "%d".format(schedule.count)
    is Schedule.Next -> timeOf(context, schedule.event, now) to
      schedule.event.title.orEmpty().ifBlank { context.getString(android.R.string.untitled) }
  }
  show(R.id.time, time)
  show(R.id.title, title)
  // 시각이 없는 줄은 달력을 허락해 달라는 말처럼 긴 안내다.
  val lines = if (time == null) 3 else if (wide) 2 else 1
  setInt(R.id.title, "setMaxLines", titleLines(height, time != null, lines) { spToDp(context, it) })
  val calendar = when (schedule) {
    // 비우지 않으면 전에 연 폰 설정이 남아 있다가 허락 창 대신 앞에 나온다.
    Schedule.AskAccess -> Intent(context, CalendarAccessActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK)
    is Schedule.Next -> calendarAt(maxOf(schedule.event.begin, now))
    else -> calendarAt(now)
  }.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
  setOnClickPendingIntent(R.id.schedule, PendingIntent.getActivity(context, 0, calendar, IMMUTABLE))

  val count = state.waitingCount(now)?.let { "%d".format(it) }
  val waiting = context.getString(R.string.home_widget_waiting)
  val note = when {
    count == null -> context.getString(R.string.home_widget_open_app)
    wide -> state.work?.let {
      val asked = DateUtils.formatDateTime(context, it.at, DateUtils.FORMAT_SHOW_TIME)
      context.getString(R.string.home_widget_as_of, asked)
    }
    else -> null
  }
  show(R.id.count, count)
  show(R.id.work_label, listOfNotNull(waiting, note).joinToString(" · "))
  setContentDescription(R.id.work, listOfNotNull(waiting, count, note).joinToString())
  setOnClickPendingIntent(R.id.work, openApp(context, state.work?.open, 1))

  setViewVisibility(R.id.chat_label, if (wide) View.VISIBLE else View.GONE)
  setOnClickPendingIntent(R.id.chat, openApp(context, state.work?.talk, 2))
}

/**
 * 제목이 반쯤 잘려 보이지 않게 높이(dp)에 들어가는 줄만 쓴다. 위젯은 줄 수를 스스로 줄이지 못한다.
 * 한 줄은 글자 크기의 1.5배로 보고, 아래쪽에는 확인할 일의 수 한 줄과 이름 두 줄을 남긴다.
 */
internal fun titleLines(height: Int, timed: Boolean, most: Int, dp: (Float) -> Float): Int {
  fun line(size: Float) = dp(size) * 1.5f
  val work = maxOf(48f, line(18f) + 2 * line(12f))
  val left = height - 2 * 12 - work - if (timed) line(12f) else 0f
  return (left / line(16f)).toInt().coerceIn(1, most)
}

private fun spToDp(context: Context, size: Float): Float {
  val metrics = context.resources.displayMetrics
  return TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, size, metrics) / metrics.density
}

private fun RemoteViews.show(id: Int, text: CharSequence?) {
  setTextViewText(id, text)
  setViewVisibility(id, if (text == null) View.GONE else View.VISIBLE)
}

/** "내일, 오후 3:00"이나 "오늘 · 종일". */
private fun timeOf(context: Context, event: Event, now: Long): CharSequence {
  if (!event.allDay) {
    return DateUtils.getRelativeDateTimeString(context, event.begin, DAY, 7 * DAY, 0)
  }
  val day = DateUtils.getRelativeTimeSpanString(maxOf(event.begin, now), now, DAY)
  return "$day · ${context.getString(R.string.home_widget_all_day)}"
}

/** 폰의 달력 앱을 그날로 연다. */
private fun calendarAt(time: Long) = Intent(
  Intent.ACTION_VIEW,
  CalendarContract.CONTENT_URI.buildUpon().appendPath("time").appendPath("$time").build(),
)

/** `link`가 없으면 앱 첫 화면을 연다. 앱 잠금이 켜져 있으면 앱이 잠금부터 보인다. */
private fun openApp(context: Context, link: String?, button: Int): PendingIntent {
  val app = requireNotNull(context.packageManager.getLaunchIntentForPackage(context.packageName))
  // 빌드마다 앱이 받는 주소가 달라, 주소로 찾지 않고 앱을 바로 정해 연다.
  if (link != null) app.setAction(Intent.ACTION_VIEW).setData(Uri.parse("rakazo://$link"))
  return PendingIntent.getActivity(context, button, app, IMMUTABLE)
}
