package com.rakazo.notifications

import java.util.TimeZone
import org.json.JSONObject

private const val MINUTE_MS = 60_000L
private const val DAY_MS = 86_400_000L

/** 계정의 방해 금지 시간. 시작과 끝은 [timezone]에서 자정부터 센 분이다. */
internal data class QuietHours(val start: Int, val end: Int, val timezone: String)

/** `runs/list`의 답에서 읽는다. 정하지 않았거나 옛 서버면 null이다. */
internal fun quietHours(root: JSONObject): QuietHours? = root.optJSONObject("quietHours")?.let {
  QuietHours(it.optInt("start"), it.optInt("end"), it.optString("timezone"))
}

/**
 * [now]에 방해 금지 시간이면 끝나는 순간, 아니면 null. 서버의 `quietHoursEnd`를 옮긴 것이라 둘은
 * packages/core의 quiet-hours.cases.json을 함께 지킨다. 안드로이드 7에는 java.time이 없다.
 */
internal fun quietHoursEnd(hours: QuietHours?, now: Long): Long? {
  if (hours == null) return null
  // 모르는 시간대는 서버처럼 UTC로 읽힌다.
  val zone = TimeZone.getTimeZone(hours.timezone)
  val today = (now + zone.getOffset(now)).floorDiv(DAY_MS) * DAY_MS
  // 어제 시작한 구간이 자정을 넘어 아직 이어질 수 있다.
  for (day in listOf(today - DAY_MS, today)) {
    val start = instantOfWallTime(day + hours.start * MINUTE_MS, zone)
    val endDay = if (hours.end > hours.start) day else day + DAY_MS
    val end = instantOfWallTime(endDay + hours.end * MINUTE_MS, zone)
    if (now in start until end) return end
  }
  return null
}

/** 가을에 두 번 오는 시각은 첫 번째이고, 봄에 없는 시각은 시계가 막 바뀐 순간이다(02:30은 03:00). */
private fun instantOfWallTime(wall: Long, zone: TimeZone): Long {
  val candidates = listOf(wall - DAY_MS, wall + DAY_MS).map { wall - zone.getOffset(it) }.sorted()
  candidates.firstOrNull { it + zone.getOffset(it) == wall }?.let { return it }
  var (earlier, later) = candidates
  val offsetBeforeGap = zone.getOffset(earlier)
  while (later - earlier > 1) {
    val middle = (earlier + later) / 2
    if (zone.getOffset(middle) == offsetBeforeGap) earlier = middle else later = middle
  }
  return later
}
