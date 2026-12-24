package com.rakazo.phonedata

private const val FRESH_MS = 30_000L
private const val CLOSE_METERS = 100f

/** Android looks for an approximate location only this often, and until then repeats the last one. */
private const val APPROXIMATE_FRESH_MS = 600_000L

/** Where the phone was, and when by the clock that runs from its start and never jumps. */
internal data class Place(
  val latitude: Double,
  val longitude: Double,
  /** Null when Android does not know how far off it may be. */
  val accuracy: Float?,
  val at: Long,
) {
  fun toMap(now: Long): Map<String, Any> = buildMap {
    put("status", "found")
    put("latitude", latitude)
    put("longitude", longitude)
    if (accuracy != null && accuracy > 0) put("accuracyMeters", accuracy.toDouble())
    put("ageMs", (now - at).coerceAtLeast(0).toDouble())
  }
}

private fun Place.isFresh(now: Long, precise: Boolean) =
  now - at <= if (precise) FRESH_MS else APPROXIMATE_FRESH_MS

private val Place.error get() = accuracy ?: Float.MAX_VALUE

/** Whether to stop looking. Without [precise], when the owner shares only an approximate one, none gets closer. */
internal fun isEnough(place: Place, now: Long, precise: Boolean) =
  place.isFresh(now, precise) && (!precise || place.error <= CLOSE_METERS)

/** The closest of the places from now, or else the last one known. Approximate ones are all as far off. */
internal fun choosePlace(places: List<Place>, now: Long, precise: Boolean): Place? {
  val closest = if (precise) places.filter { it.isFresh(now, precise) }.minByOrNull { it.error } else null
  return closest ?: places.maxByOrNull { it.at }
}
