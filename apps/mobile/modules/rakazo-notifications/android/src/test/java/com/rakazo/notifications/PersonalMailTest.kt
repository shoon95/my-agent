package com.rakazo.notifications

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PersonalMailTest {
  @Test fun receivesOnlyContentFreeIdsOrReset() {
    val id = "600efd42-0210-4afa-b396-e6dac6b0ba97"
    assertEquals(id, MailWire.event("data: $id"))
    assertEquals("clear", MailWire.event("data: clear"))
    for (line in listOf(": ping", "event: mail", "data: subject", "data: $id extra", "data: https://example.invalid/", "data: {\"title\":\"test\"}", "data: $id\n", "data: ")) {
      assertNull(MailWire.event(line))
    }
  }
}
