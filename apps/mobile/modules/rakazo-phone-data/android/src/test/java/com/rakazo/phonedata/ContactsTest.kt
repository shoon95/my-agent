package com.rakazo.phonedata

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ContactsTest {
  private val rows = listOf(
    ContactRow(1, "김민지", Kind.NAME, "김민지"),
    ContactRow(1, "김민지", Kind.PHONE, "+82 10-0000-1234"),
    ContactRow(1, "김민지", Kind.PHONE, "+82 10-0000-1234"),
    ContactRow(1, "김민지", Kind.EMAIL, "Minji@example.test"),
    ContactRow(1, "김민지", Kind.ORGANIZATION, "Example"),
    ContactRow(2, "Lee Seoyeon", Kind.PHONE, "010-0000-1111"),
    ContactRow(3, "Lee Seoyeon", Kind.PHONE, "010-0000-2222"),
    ContactRow(4, "", Kind.PHONE, "02-000-1234"),
  )

  private fun phones(query: String, limit: Int = 9) =
    findContacts(rows, query, limit).map { it.toMap()["phones"] }

  @Test
  fun `finds a person by part of a name, whatever its case or the order of its words`() {
    assertEquals(listOf(listOf("+82 10-0000-1234")), phones("민지"))
    assertEquals(listOf(listOf("010-0000-1111"), listOf("010-0000-2222")), phones(" seoyeon  LEE "))
    assertEquals(1, phones("lee", limit = 1).size)
    assertEquals(emptyList<Any>(), phones("Example"))
  }

  @Test
  fun `finds a name whether or not it is written with spaces`() {
    val spaced = listOf(ContactRow(1, "김 서연", Kind.PHONE, "1"), ContactRow(2, "김서연", Kind.PHONE, "2"))
    for (query in listOf("김서연", "김 서연")) assertEquals(2, findContacts(spaced, query, 9).size)
  }

  @Test
  fun `finds a number however it was written, and an address by a part of it`() {
    for (query in listOf("010-0000-1234", "01000001234", "+82 10 0000 1234"))
      assertEquals(listOf(listOf("+82 10-0000-1234")), phones(query))
    assertEquals(2, phones("1234").size)
    assertEquals(1, phones("minji@").size)
    // With a letter in it, it is a name.
    assertEquals(emptyList<Any>(), phones("1234 동창회"))
    // Too short to be a number, and nobody has it in their name.
    for (query in listOf("010", "000", "12")) assertEquals(emptyList<Any>(), phones(query))
  }

  @Test
  fun `takes a whole number for the same one with or without its country code, and for no other`() {
    fun found(saved: String, query: String) =
      findContacts(listOf(ContactRow(1, "", Kind.PHONE, saved)), query, 1).isNotEmpty()
    val same = listOf(
      "010-0000-1234" to "+82 10-0000-1234",
      "010-0000-1234" to "+82 (0)10-0000-1234",
      "010-0000-1234" to "0082 10 0000 1234",
      "02-000-1234" to "+82 2-000-1234",
      "(202) 555-0100" to "+1 202-555-0100",
      "050-000-1234" to "+971 50-000-1234",
      "+82 (0)10-0000-1234" to "+82 10-0000-1234",
      "+82 10-0000-1234" to "82 10-0000-1234",
    )
    for ((a, b) in same) assertTrue("$a $b", found(a, b) && found(b, a))
    for (saved in listOf("02-000-1234,12", "02-000-1234;12", "02-000-1234 ext. 12", "+82 2-000-1234 (내선 12)")) {
      assertTrue(saved, found(saved, "02-000-1234"))
      assertFalse(saved, found(saved, "02-000-1235"))
    }
    for (query in listOf("02-000-1234,12", "02-000-1234 ext. 12", "02-000-1234 내선 12")) {
      assertTrue(query, found("+82 2-000-1234 ext. 12", query))
      assertFalse(query, found("02-000-1234,34", query))
    }
    // The last digits are the same, but not the number.
    val others = listOf(
      "010-2000-1234" to "02-000-1234",
      "+82 10-2000-1234" to "02-000-1234",
      "1500-1234" to "010-1500-1234",
      "02-0001-2345" to "02-000-1234",
      "+82 31-0001-2345" to "031-000-1234",
      "+82 32-000-1234" to "02-000-1234",
      "1500-1234" to "+82 31-500-1234",
      "+1 202-000-1234" to "02-000-1234",
      "+82 10-0000-1234" to "+81 10-0000-1234",
      "(202) 000-1234" to "02-000-1234",
      "+1 659-555-0100" to "+65 9555-0100",
    )
    for ((a, b) in others) assertFalse("$a $b", found(a, b))
  }

  @Test
  fun `finds the last digits of a number as they were typed, even zeros`() {
    val ends = listOf(ContactRow(1, "", Kind.PHONE, "010-2111-0012"), ContactRow(2, "", Kind.PHONE, "010-2111-1200"))
    assertEquals(listOf("010-2111-0012"), findContacts(ends, "0012", 9).single().toMap()["phones"])
  }

  @Test
  fun `cuts what the server would turn down`() {
    val long = List(21) { ContactRow(5, "가".repeat(600), Kind.EMAIL, "$it@example.test") }
    val contact = findContacts(long, "가", 1).single().toMap()
    assertEquals(512, (contact["name"] as String).length)
    assertEquals(20, (contact["emails"] as List<*>).size)
    assertEquals(setOf("name", "emails", "phones"), contact.keys)
  }
}
