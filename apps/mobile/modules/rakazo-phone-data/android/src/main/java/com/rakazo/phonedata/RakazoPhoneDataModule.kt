package com.rakazo.phonedata

import android.Manifest.permission.ACCESS_COARSE_LOCATION
import android.Manifest.permission.ACCESS_FINE_LOCATION
import android.Manifest.permission.READ_CONTACTS
import android.content.Context
import android.content.pm.PackageManager
import android.health.connect.HealthPermissions.READ_SLEEP
import android.health.connect.HealthPermissions.READ_STEPS
import android.location.LocationManager
import android.os.Build
import expo.modules.interfaces.permissions.PermissionsStatus
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Reads the phone's own location, contacts, steps and sleep. Nothing is kept or logged here. */
class RakazoPhoneDataModule : Module() {
  private val context get() = requireNotNull(appContext.reactContext)

  override fun definition() = ModuleDefinition {
    Name("RakazoPhoneData")

    // Android keeps health records itself since 14. Only a personal build asks to read them.
    Constant("readsHealth") {
      Build.VERSION.SDK_INT >= 34 && appContext.permissions?.isPermissionPresentInManifest(READ_STEPS) == true
    }

    AsyncFunction("allowed") { data: String, ask: Boolean, promise: Promise ->
      // The owner may share only an approximate location, or only steps or sleep, which is enough.
      val wanted =
        when (data) {
          "contacts" -> arrayOf(READ_CONTACTS)
          "health" -> arrayOf(READ_STEPS, READ_SLEEP)
          else -> arrayOf(ACCESS_FINE_LOCATION, ACCESS_COARSE_LOCATION)
        }
      val permissions = appContext.permissions
      val activity = appContext.currentActivity
      // Android would show its prompt once more after a refusal, but the owner has answered.
      val refused = activity == null || wanted.any { activity.shouldShowRequestPermissionRationale(it) }
      if (wanted.any { granted(it) }) promise.resolve(true)
      else if (!ask || refused || permissions == null) promise.resolve(false)
      else permissions.askForPermissions(
        { answers -> promise.resolve(answers.values.any { it.status == PermissionsStatus.GRANTED }) },
        *wanted,
      )
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("location") { promise: Promise ->
      val manager = context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
      if (!isOn(manager)) promise.resolve(mapOf("status" to "off"))
      else LocationSearch(manager, precise = granted(ACCESS_FINE_LOCATION)) { place ->
        promise.resolve(place ?: mapOf("status" to "unknown"))
      }.start()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("contacts") { query: String, limit: Int ->
      findContacts(readContacts(context.contentResolver), query, limit).map { it.toMap() }
    }

    AsyncFunction("healthDays") { days: Int -> HealthRecords(context).lastDays(days) }

    AsyncFunction("birthdays") {
      findBirthdays(readBirthdays(context.contentResolver)).map { mapOf("name" to it.name, "day" to it.day) }
    }
  }

  private fun granted(permission: String) =
    context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED
}
