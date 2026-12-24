package com.rakazo.phonedata

import android.content.ContentResolver
import android.provider.ContactsContract.CommonDataKinds.Event
import android.provider.ContactsContract.Data
import android.provider.ContactsContract.DisplayNameSources

private const val MAX_NAME = 100
private const val MAX_PEOPLE = 1000

/** A year, or the dashes that stand for none, then the month and the day: `1990. 5. 3.`, `19900503`, `--05-03`. */
private val DATES = listOf(
  Regex("""(?:\d{4}[-/.]|--) ?(\d{1,2})[-/.] ?(\d{1,2})\.?(?:[T ].*)?"""),
  Regex("""(?:\d{4}|--)(\d{2})(\d{2})(?:T.*)?"""),
)

/** One birthday field. A contact that goes by its number, address or company has no name, so it is not [named]. */
internal data class BirthdayRow(val contact: Long, val name: String, val named: Boolean, val date: String)

/** All that leaves the phone. The day is `05-03`; the year of birth stays here. */
internal data class Birthday(val name: String, val day: String)

/** The birthday fields of the phone's contacts, and nothing else about them. */
internal fun readBirthdays(resolver: ContentResolver): List<BirthdayRow> {
  val columns = arrayOf(Data.CONTACT_ID, Data.DISPLAY_NAME_PRIMARY, Data.DISPLAY_NAME_SOURCE, Event.START_DATE)
  val isBirthday = "${Data.MIMETYPE} = ? AND ${Event.TYPE} = ${Event.TYPE_BIRTHDAY}"
  // No answer is not the same as having nobody.
  val found = resolver.query(Data.CONTENT_URI, columns, isBirthday, arrayOf(Event.CONTENT_ITEM_TYPE), Data._ID)
    ?: error("The phone did not read its contacts.")
  return found.use {
    buildList {
      while (it.moveToNext()) {
        val named = it.getInt(2) >= DisplayNameSources.NICKNAME
        add(BirthdayRow(it.getLong(0), it.getString(1).orEmpty(), named, it.getString(3).orEmpty()))
      }
    }
  }
}

/** One birthday a person, though several accounts have them, in an order that changes only when a birthday does. */
internal fun findBirthdays(rows: List<BirthdayRow>): List<Birthday> =
  rows.filter { it.named && it.name.isNotBlank() }
    .mapNotNull { row ->
      monthAndDay(row.date.trim())?.let { row.contact to Birthday(row.name.trim().take(MAX_NAME), it) }
    }
    .distinctBy { it.first }
    .map { it.second }
    .distinctBy { person -> person.day to person.name.filterNot { it.isWhitespace() } }
    .sortedWith(compareBy({ it.day }, { it.name }))
    .take(MAX_PEOPLE)

private fun monthAndDay(date: String): String? {
  val (month, day) = DATES.firstNotNullOfOrNull { it.matchEntire(date) }?.destructured ?: return null
  val last = when (month.toInt()) {
    2 -> 29
    4, 6, 9, 11 -> 30
    in 1..12 -> 31
    else -> return null
  }
  if (day.toInt() !in 1..last) return null
  return "${month.padStart(2, '0')}-${day.padStart(2, '0')}"
}
