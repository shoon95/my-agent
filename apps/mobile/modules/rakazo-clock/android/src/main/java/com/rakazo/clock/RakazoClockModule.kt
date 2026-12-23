package com.rakazo.clock

import android.content.ActivityNotFoundException
import android.content.Intent
import android.provider.AlarmClock
import android.view.View
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Hands alarms and timers to the phone's clock app. Each call resolves "sent", "missing" when no
 * clock app takes it, or "hidden". Android returns nothing for these intents, so "sent" does not
 * mean the clock saved it.
 */
class RakazoClockModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("RakazoClock")

    AsyncFunction("setAlarm") { hour: Int, minutes: Int, days: List<Int>, label: String? ->
      val intent = Intent(AlarmClock.ACTION_SET_ALARM)
        .putExtra(AlarmClock.EXTRA_HOUR, hour)
        .putExtra(AlarmClock.EXTRA_MINUTES, minutes)
        .putExtra(AlarmClock.EXTRA_SKIP_UI, true)
      if (days.isNotEmpty()) intent.putIntegerArrayListExtra(AlarmClock.EXTRA_DAYS, ArrayList(days))
      if (label != null) intent.putExtra(AlarmClock.EXTRA_MESSAGE, label)
      start(intent)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("startTimer") { seconds: Int, label: String? ->
      val intent = Intent(AlarmClock.ACTION_SET_TIMER)
        .putExtra(AlarmClock.EXTRA_LENGTH, seconds)
        .putExtra(AlarmClock.EXTRA_SKIP_UI, true)
      if (label != null) intent.putExtra(AlarmClock.EXTRA_MESSAGE, label)
      start(intent)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("show") { tab: String ->
      start(Intent(if (tab == "timers") AlarmClock.ACTION_SHOW_TIMERS else AlarmClock.ACTION_SHOW_ALARMS))
    }.runOnQueue(Queues.MAIN)
  }

  private fun start(intent: Intent): String {
    // Android drops a start from an app with no visible window without any error.
    val activity = appContext.currentActivity
      ?.takeIf { it.window.decorView.windowVisibility == View.VISIBLE }
      ?: return "hidden"
    return try {
      activity.startActivity(intent)
      "sent"
    } catch (_: ActivityNotFoundException) {
      "missing"
    } catch (_: SecurityException) {
      "missing"
    }
  }
}
