package com.rakazo.phonedata

import org.junit.Assert.assertEquals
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
  fun `finds a number however it was written, and an address by a part of it`() {
    for (query in listOf("010-0000-1234", "01000001234", "+82 10 0000 1234"))
      assertEquals(listOf(listOf("+82 10-0000-1234")), phones(query))
    assertEquals(2, phones("1234").size)
    assertEquals(1, phones("minji@").size)
    // Too short to be a number, and nobody has it in their name.
    for (query in listOf("010", "000", "12")) assertEquals(emptyList<Any>(), phones(query))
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
