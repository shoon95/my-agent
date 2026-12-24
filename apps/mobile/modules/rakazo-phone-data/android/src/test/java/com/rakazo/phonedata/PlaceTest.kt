package com.rakazo.phonedata

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlaceTest {
  private val now = 1_000_000_000L

  private fun place(accuracy: Float?, secondsAgo: Int) = Place(37.1, 127.9, accuracy, now - secondsAgo * 1000L)

  @Test
  fun `stops looking at a close place from now, or at any from now when only an approximate one is shared`() {
    assertTrue(isEnough(place(100f, 30), now, precise = true))
    assertFalse(isEnough(place(101f, 0), now, precise = true))
    assertFalse(isEnough(place(null, 0), now, precise = true))
    assertTrue(isEnough(place(2000f, 0), now, precise = false))
    assertFalse(isEnough(place(10f, 31), now, precise = false))
  }

  @Test
  fun `takes the closest place from now over a closer old one, and else the last one known`() {
    val rough = place(900f, 5)
    val rougher = place(null, 1)
    val yesterday = place(5f, 86_400)
    val anHourAgo = place(50f, 3_600)
    assertEquals(rough, choosePlace(listOf(yesterday, rougher, rough), now))
    assertEquals(anHourAgo, choosePlace(listOf(yesterday, anHourAgo), now))
    assertNull(choosePlace(emptyList(), now))
  }

  @Test
  fun `leaves out an accuracy the phone does not know`() {
    assertEquals(18.5, place(18.5f, 0).toMap()["accuracyMeters"])
    for (unknown in listOf(null, 0f)) assertFalse("accuracyMeters" in place(unknown, 0).toMap())
  }
}
