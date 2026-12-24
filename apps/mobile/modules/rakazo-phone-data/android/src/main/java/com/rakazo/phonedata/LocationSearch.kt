package com.rakazo.phonedata

import android.annotation.SuppressLint
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock

private const val SEARCH_MS = 15_000L

private fun now() = SystemClock.elapsedRealtime()

private fun Location.toPlace() =
  Place(latitude, longitude, if (hasAccuracy()) accuracy else null, elapsedRealtimeNanos / 1_000_000)

internal fun isOn(manager: LocationManager) =
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) manager.isLocationEnabled
  else listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER).any { manager.isProviderEnabled(it) }

/**
 * Listens to every way the phone has to find itself until one is close enough, for 15 seconds at
 * most, then gives [done] the best answer once. Runs on the main thread, where Android delivers.
 */
@SuppressLint("MissingPermission")
internal class LocationSearch(
  private val manager: LocationManager,
  private val precise: Boolean,
  private val done: (Map<String, Any>?) -> Unit,
) : LocationListener {
  private val main = Handler(Looper.getMainLooper())
  private val timeout = Runnable { finish() }
  private val places = mutableListOf<Place>()
  private var finished = false

  fun start() {
    val providers = manager.getProviders(true)
    for (provider in providers) ifAllowed { manager.getLastKnownLocation(provider)?.let { places.add(it.toPlace()) } }
    if (places.any { isEnough(it, now(), precise) }) return finish()
    main.postDelayed(timeout, SEARCH_MS)
    for (provider in providers) ifAllowed {
      manager.requestLocationUpdates(provider, 0L, 0f, this, Looper.getMainLooper())
    }
  }

  override fun onLocationChanged(location: Location) {
    val place = location.toPlace()
    places.add(place)
    if (isEnough(place, now(), precise)) finish()
  }

  // Before Android 11 the system calls these on every listener, and there is no default to fall back on.
  @Deprecated("Deprecated in Java")
  override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit
  override fun onProviderEnabled(provider: String) = Unit
  override fun onProviderDisabled(provider: String) = Unit

  private fun finish() {
    if (finished) return
    finished = true
    main.removeCallbacks(timeout)
    manager.removeUpdates(this)
    done(choosePlace(places, now(), precise)?.toMap(now()))
  }

  /** Before Android 12 satellites need the precise permission, which the owner may not have given. */
  private inline fun ifAllowed(read: () -> Unit) {
    try {
      read()
    } catch (_: SecurityException) {
    }
  }
}
