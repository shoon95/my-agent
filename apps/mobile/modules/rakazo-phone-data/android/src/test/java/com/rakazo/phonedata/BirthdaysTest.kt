package com.rakazo.phonedata

import org.junit.Assert.assertEquals
import org.junit.Test

class BirthdaysTest {
  private fun row(contact: Long, name: String, date: String, named: Boolean = true) =
    BirthdayRow(contact, name, named, date)

  private fun days(vararg dates: String) = dates.map { findBirthdays(listOf(row(1, "가나", it))).singleOrNull()?.day }

  @Test
  fun `reads the month and day however an app wrote them`() {
    val same = arrayOf(
      "--05-03", "--5-3", "--0503", "1990-05-03", "1990-5-3", "19900503", "1990/5/3", "1990.05.03", "1990. 5. 3.",
      " 1990-05-03 ", "1990-05-03T00:00:00.000Z", "--05-03T00:00:00.000Z", "1990-05-03 00:00:00", "19900503T0000Z",
    )
    assertEquals(same.map { "05-03" }, days(*same))
    assertEquals(listOf("02-29", "12-31", "04-30"), days("--02-29", "2001-12-31", "1990-04-30"))
  }

  @Test
  fun `drops a date it cannot be sure of`() {
    val unsure = arrayOf(
      "", "5월 3일", "05-03", "0503", "05/03/1990", "5/3/90", "1990-13-01", "1990-00-10", "1990-02-30", "1990-04-31",
      "1990-05-00", "1990-05", "1990", "1990-05-031", "199005031", "641692800000",
    )
    assertEquals(unsure.map { null }, days(*unsure))
  }

  @Test
  fun `counts a person once, though several accounts have them`() {
    val rows = listOf(
      row(1, "김 서연", "못 읽음"), row(1, "김 서연", "1990-05-03"), row(1, "김 서연", "1990-06-11"),
      row(2, "김서연", "--05-03"), row(3, "김서연", "--07-01"), row(4, "가나", "--05-03"),
    )
    val people = listOf(Birthday("가나", "05-03"), Birthday("김 서연", "05-03"), Birthday("김서연", "07-01"))
    assertEquals(people, findBirthdays(rows))
  }

  @Test
  fun `never takes a number, an address or a company for a name, nor a name too long to send`() {
    val rows = listOf(row(1, "010-0000-0000", "--05-03", named = false), row(2, " ", "--05-03"))
    assertEquals(emptyList<Birthday>(), findBirthdays(rows))
    assertEquals(listOf(100), findBirthdays(listOf(row(1, "가".repeat(600), "--05-03"))).map { it.name.length })
    assertEquals(1000, findBirthdays(List(1001) { row(it.toLong(), "$it", "--05-03") }).size)
  }
}
