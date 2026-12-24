package com.rakazo.phonedata

import android.content.ContentResolver
import android.provider.ContactsContract.CommonDataKinds.Email
import android.provider.ContactsContract.CommonDataKinds.Organization
import android.provider.ContactsContract.CommonDataKinds.Phone
import android.provider.ContactsContract.CommonDataKinds.StructuredName
import android.provider.ContactsContract.Data

private const val MAX_TEXT = 512
private const val MAX_VALUES = 20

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
  return resolver.query(Data.CONTENT_URI, columns, ofKinds, kinds.keys.toTypedArray(), Data.SORT_KEY_PRIMARY)?.use {
    buildList {
      while (it.moveToNext()) {
        val kind = kinds[it.getString(2)] ?: continue
        add(ContactRow(it.getLong(0), it.getString(1).orEmpty(), kind, it.getString(3).orEmpty()))
      }
    }
  }.orEmpty()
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

/** The same rule as on a Mac: part of an address, part of a number, or else words of a name. */
private fun matcher(query: String): (Contact) -> Boolean {
  if ('@' in query) return { it.has(Kind.EMAIL) { email -> email.contains(query, ignoreCase = true) } }
  // A saved number may start with a country code in place of the zero.
  val number = digits(query).trimStart('0')
  if (number.length >= 3 && query.none { it.isLetter() })
    return { it.has(Kind.PHONE) { phone -> digits(phone).contains(number) } }
  val words = query.split(' ').filter { it.isNotEmpty() }
  return { contact -> words.all { contact.name.contains(it, ignoreCase = true) } }
}

private fun Contact.has(kind: Kind, matches: (String) -> Boolean) = values.getValue(kind).any(matches)

private fun digits(text: String) = text.filter { it.isDigit() }
