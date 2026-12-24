package com.rakazo.homewidget

import android.Manifest.permission.READ_CALENDAR
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.provider.Settings

/** 위젯을 눌렀을 때 폰의 달력 허락 창만 띄운다. */
class CalendarAccessActivity : Activity() {
  /** 전에 위젯에서 허락을 물어 답을 받은 적이 있는지. 폰의 허락처럼 로그아웃해도 남는다. */
  private val answered by lazy { getSharedPreferences("rakazo.home_widget", MODE_PRIVATE) }
  private var refusedOnce = false

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    refusedOnce = shouldShowRequestPermissionRationale(READ_CALENDAR)
    if (savedInstanceState == null) requestPermissions(arrayOf(READ_CALENDAR), 0)
  }

  override fun onRequestPermissionsResult(code: Int, names: Array<String>, results: IntArray) {
    val refusedNow = shouldShowRequestPermissionRationale(READ_CALENDAR)
    if (results.firstOrNull() == PackageManager.PERMISSION_GRANTED) HomeWidget.redraw(this)
    else if (onlyInSettings(refusedOnce, refusedNow, answered.getBoolean("calendar", false))) {
      val app = Uri.fromParts("package", packageName, null)
      startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, app))
    }
    // 앱에서 먼저 두 번 거절한 사람은 위젯에서 창을 보지 못하므로, 어떤 답이든 남긴다.
    answered.edit().putBoolean("calendar", true).apply()
    finish()
  }
}

/**
 * 두 번 거절하면 폰이 창을 띄우지 않고 바로 거절로 답해, 폰 설정에서만 허락할 수 있다. 창을 그냥 닫아도
 * 답이 똑같아서, 위젯에서 답을 받은 적이 있을 때만 그렇게 본다.
 */
internal fun onlyInSettings(refusedOnce: Boolean, refusedNow: Boolean, answered: Boolean) =
  answered && !refusedOnce && !refusedNow
