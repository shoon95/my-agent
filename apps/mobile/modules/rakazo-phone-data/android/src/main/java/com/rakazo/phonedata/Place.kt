package com.rakazo.phonedata

private const val FRESH_MS = 30_000L
private const val CLOSE_METERS = 100f

/** Where the phone was, and when by its own clock. */
internal data class Place(
  val latitude: Double,
  val longitude: Double,
  /** Null when Android does not know how far off it may be. */
  val accuracy: Float?,
  val at: Long,
) {
  fun toMap(): Map<String, Any> = buildMap {
    put("status", "found")
    put("latitude", latitude)
    put("longitude", longitude)
    if (accuracy != null && accuracy > 0) put("accuracyMeters", accuracy.toDouble())
    put("at", at.toDouble())
  }
}

private fun Place.isFresh(now: Long) = now - at <= FRESH_MS

private val Place.error get() = accuracy ?: Float.MAX_VALUE

/** Whether to stop looking. An approximate location (not [precise]) never gets closer than its first one. */
internal fun isEnough(place: Place, now: Long, precise: Boolean) =
  place.isFresh(now) && (!precise || place.error <= CLOSE_METERS)

/** The closest of the places from now, or else the last one known. */
internal fun choosePlace(places: List<Place>, now: Long): Place? =
  places.filter { it.isFresh(now) }.minByOrNull { it.error } ?: places.maxByOrNull { it.at }
