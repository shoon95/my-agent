package com.rakazo.notifications

import java.io.File
import java.time.Instant
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class QuietHoursTest {
  @Test
  fun `서버와 같은 사례 표에서 같은 끝을 낸다`() {
    val table = JSONObject(cases().readText())
    var checked = 0
    for (timezone in table.keys()) {
      val rows = table.getJSONArray(timezone)
      for (index in 0 until rows.length()) {
        val row: JSONArray = rows.getJSONArray(index)
        val hours = QuietHours(minutes(row.getString(1)), minutes(row.getString(2)), timezone)
        val until = quietHoursEnd(hours, Instant.parse(row.getString(3)).toEpochMilli())
        val expected = if (row.isNull(4)) null else Instant.parse(row.getString(4))
        assertEquals("$timezone ${row.getString(0)}", expected, until?.let(Instant::ofEpochMilli))
        checked++
      }
    }
    assertTrue("사례가 $checked 개뿐이다", checked >= 20)
  }

  @Test
  fun `정하지 않았거나 옛 서버면 방해 금지가 없고, 모르는 시간대는 UTC로 읽는다`() {
    assertNull(quietHours(JSONObject("""{"runs":[]}""")))
    assertNull(quietHours(JSONObject("""{"runs":[],"quietHours":null}""")))
    assertNull(quietHoursEnd(null, 0))
    val read = quietHours(JSONObject("""{"quietHours":{"start":1380,"end":420,"timezone":"Nowhere/Else"}}"""))
    assertEquals(QuietHours(1380, 420, "Nowhere/Else"), read)
    val night = Instant.parse("2026-12-22T23:30:00Z").toEpochMilli()
    assertEquals(Instant.parse("2026-12-23T07:00:00Z").toEpochMilli(), quietHoursEnd(read, night))
  }

  /** 복사본이 아니라 서버 시험이 읽는 그 파일이다. */
  private fun cases(): File = generateSequence(File("").absoluteFile) { it.parentFile }
    .map { File(it, "packages/core/src/primitives/quiet-hours.cases.json") }
    .first { it.exists() }

  private fun minutes(clock: String) = clock.take(2).toInt() * 60 + clock.drop(3).toInt()
}
