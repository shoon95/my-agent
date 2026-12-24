package com.rakazo.homewidget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CalendarWatchTest {
  @Test
  fun `달력 때문에 그린 뒤에는 1분을 쉬고, 다른 까닭으로 그릴 때는 그 1분을 줄이지 않는다`() {
    assertEquals(60_000L, watchDelay(calendarChanged = true, waiting = false))
    assertEquals(60_000L, watchDelay(calendarChanged = true, waiting = true))
    assertNull(watchDelay(calendarChanged = false, waiting = true))
    assertEquals(0L, watchDelay(calendarChanged = false, waiting = false))
  }
}
