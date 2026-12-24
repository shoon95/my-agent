package com.rakazo.phonedata

import android.content.ContentResolver
import android.provider.ContactsContract.CommonDataKinds.Email
import android.provider.ContactsContract.CommonDataKinds.Organization
import android.provider.ContactsContract.CommonDataKinds.Phone
import android.provider.ContactsContract.CommonDataKinds.StructuredName
import android.provider.ContactsContract.Data

private const val MAX_TEXT = 512
private const val MAX_VALUES = 20

/** Digits in the shortest whole number, zero and area code included. Fewer are part of one. */
private const val WHOLE_NUMBER = 9

/** Every country code. None is the start of another, so the digits after one belong to the number. */
private const val COUNTRY =
  "[17]|2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58]|" +
    "2[1-689][0-9]|3[578][0-9]|42[0-9]|5[09][0-9]|6[7-9][0-9]|8[035789][0-9]|9[679][0-9]"

private val WITH_COUNTRY = Regex("($COUNTRY)0?(.*)")

/** What may stand between a number and its extension. */
private val EXTENSION_WORDS = setOf("ext", "x", "내선")

/** One line of a contact: a phone number, an email address, an organization or its name again. */
internal data class ContactRow(val contact: Long, val name: String, val kind: Kind, val value: String)

internal enum class Kind(val type: String) {
  NAME(StructuredName.CONTENT_ITEM_TYPE),
  PHONE(Phone.CONTENT_ITEM_TYPE),
  EMAIL(Email.CONTENT_ITEM_TYPE),
  ORGANIZATION(Organization.CONTENT_ITEM_TYPE),
}

internal class Contact(val name: String) {
  val values = Kind.entries.associateWith { LinkedHashSet<String>() }

  /** Cut to what the server accepts, so that one long field does not lose the whole answer. */
  fun toMap(): Map<String, Any> = buildMap {
    fun texts(kind: Kind) = this@Contact.values.getValue(kind).take(MAX_VALUES).map { it.take(MAX_TEXT) }
    put("name", name.take(MAX_TEXT))
    texts(Kind.ORGANIZATION).firstOrNull()?.let { put("organization", it) }
    put("emails", texts(Kind.EMAIL))
    put("phones", texts(Kind.PHONE))
  }
}

/**
 * Every contact on the phone, in the order its own app lists them. Android's search for contacts
 * also looks in notes and street addresses, which would bring people nobody asked about.
 */
internal fun readContacts(resolver: ContentResolver): List<ContactRow> {
  val kinds = Kind.entries.associateBy { it.type }
  val columns = arrayOf(Data.CONTACT_ID, Data.DISPLAY_NAME_PRIMARY, Data.MIMETYPE, Data.DATA1)
  val ofKinds = "${Data.MIMETYPE} IN (${kinds.keys.joinToString { "?" }})"
  // No answer is not the same as having nobody.
  val found = resolver.query(Data.CONTENT_URI, columns, ofKinds, kinds.keys.toTypedArray(), Data.SORT_KEY_PRIMARY)
    ?: error("The phone did not read its contacts.")
  return found.use {
    buildList {
      while (it.moveToNext()) {
        val kind = kinds[it.getString(2)] ?: continue
        add(ContactRow(it.getLong(0), it.getString(1).orEmpty(), kind, it.getString(3).orEmpty()))
      }
    }
  }
}

/** The first [limit] contacts whose name, phone number or email address has [query] in it. */
internal fun findContacts(rows: List<ContactRow>, query: String, limit: Int): List<Contact> {
  val contacts = LinkedHashMap<Long, Contact>()
  for ((id, name, kind, value) in rows) {
    val contact = contacts.getOrPut(id) { Contact(name) }
    if (value.isNotBlank()) contact.values.getValue(kind).add(value)
  }
  return contacts.values.filter(matcher(query.trim())).take(limit)
}

/** Part of an address, a number or some of its digits, or else words of a name. */
private fun matcher(query: String): (Contact) -> Boolean {
  if ('@' in query) return { it.has(Kind.EMAIL) { email -> email.contains(query, ignoreCase = true) } }
  val asked = Dialed(query)
  // Three digits like 010 start almost every number.
  val enough = if (asked.number.startsWith('0')) 4 else 3
  val word = query.filter { it.isLetter() }.lowercase()
  if (asked.number.length >= enough && (word.isEmpty() || asked.extension.isNotEmpty() && word in EXTENSION_WORDS))
    return { it.has(Kind.PHONE) { phone -> Dialed(phone).answers(asked) } }
  val words = query.split(' ').filter { it.isNotEmpty() }
  return { contact ->
    val name = contact.name.filterNot { it.isWhitespace() }
    words.all { name.contains(it, ignoreCase = true) }
  }
}

private fun Contact.has(kind: Kind, matches: (String) -> Boolean) = values.getValue(kind).any(matches)

private fun digits(text: String) = text.filter { it.isDigit() }

private class Dialed(text: String) {
  private val all = digits(text)
  private val main = text.dropWhile { !it.isDigit() }.takeWhile { it != ',' && it != ';' && !it.isLetter() }

  /** The digits before the extension, and its own: 12 in `02-000-1234,12` and `02-000-1234 ext. 12`. */
  val number = digits(main)
  val extension = all.drop(number.length)

  /** The country code, when a plus or 00 says there is one, and the number without its first zero. */
  private val place: Pair<String?, String> = run {
    val abroad = '+' in text.takeWhile { !it.isDigit() } || number.startsWith("00")
    val (country, rest) = WITH_COUNTRY.matchEntire(number.removePrefix("00"))?.destructured
      ?.takeIf { abroad } ?: return@run null to number.removePrefix("0")
    country to rest
  }

  /** Whether this is the number asked for, or has its few digits. No extension asked for means any. */
  fun answers(asked: Dialed): Boolean {
    if (asked.extension.isNotEmpty() && asked.extension != extension) return false
    if (asked.number.length < WHOLE_NUMBER) return asked.number in all
    // The plus may be left out.
    if (asked.number == number) return true
    val (country, rest) = place
    val (askedCountry, askedRest) = asked.place
    return rest == askedRest && (country == null || askedCountry == null || country == askedCountry)
  }
}
