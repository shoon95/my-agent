package com.rakazo.homewidget

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CalendarAccessTest {
  @Test
  fun `앱에서 이미 두 번 거절했으면 위젯을 두 번째 누를 때 폰 설정을 열고, 창에서 거절한 그때는 열지 않는다`() {
    assertFalse(onlyInSettings(refusedOnce = false, refusedNow = false, answered = false))
    assertTrue(onlyInSettings(refusedOnce = false, refusedNow = false, answered = true))
    assertFalse(onlyInSettings(refusedOnce = false, refusedNow = true, answered = true))
    assertFalse(onlyInSettings(refusedOnce = true, refusedNow = false, answered = true))
  }
}
