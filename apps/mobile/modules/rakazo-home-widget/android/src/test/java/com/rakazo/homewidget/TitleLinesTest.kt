package com.rakazo.homewidget

import org.junit.Assert.assertEquals
import org.junit.Test

class TitleLinesTest {
  @Test
  fun `글자가 크거나 위젯이 낮으면 제목을 반쯤 자르지 않고 줄을 줄인다`() {
    fun lines(height: Int, font: Float) = titleLines(height, timed = true, most = 2) { it * font }
    assertEquals(2, lines(height = 234, font = 1.3f))
    assertEquals(1, lines(height = 234, font = 2f))
    assertEquals(1, lines(height = 117, font = 1f))
  }

  @Test
  fun `시각이 없는 안내는 그 자리까지 쓴다`() {
    fun lines(timed: Boolean) = titleLines(170, timed, most = 3) { it * 1.3f }
    assertEquals(1, lines(timed = true))
    assertEquals(2, lines(timed = false))
  }
}
