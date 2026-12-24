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
  fun `stops looking at a close place from now`() {
    assertTrue(isEnough(place(100f, 30), now, precise = true))
    assertFalse(isEnough(place(101f, 0), now, precise = true))
    assertFalse(isEnough(place(null, 0), now, precise = true))
    assertFalse(isEnough(place(10f, 31), now, precise = true))
  }

  @Test
  fun `takes any place from the last ten minutes, the newest first, when only an approximate one is shared`() {
    val newest = place(3000f, 240)
    assertTrue(isEnough(place(2000f, 600), now, precise = false))
    assertFalse(isEnough(place(2000f, 601), now, precise = false))
    assertEquals(newest, choosePlace(listOf(place(2000f, 540), newest), now, precise = false))
  }

  @Test
  fun `takes the closest place from now over a closer old one, and else the last one known`() {
    val rough = place(900f, 5)
    val rougher = place(null, 1)
    val yesterday = place(5f, 86_400)
    val anHourAgo = place(50f, 3_600)
    assertEquals(rough, choosePlace(listOf(yesterday, rougher, rough), now, precise = true))
    assertEquals(anHourAgo, choosePlace(listOf(yesterday, anHourAgo), now, precise = true))
    assertNull(choosePlace(emptyList(), now, precise = true))
  }

  @Test
  fun `says how old it is, and how far off only when the phone knows`() {
    assertEquals(47_000.0, place(null, 47).toMap(now)["ageMs"])
    assertEquals(18.5, place(18.5f, 0).toMap(now)["accuracyMeters"])
    for (unknown in listOf(null, 0f)) assertFalse("accuracyMeters" in place(unknown, 0).toMap(now))
  }
}
