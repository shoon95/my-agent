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
  /** 전에 허락 창에 답한 적이 있는지. 폰의 허락처럼 로그아웃해도 남는다. */
  private val answered by lazy { getSharedPreferences("rakazo.home_widget", MODE_PRIVATE) }
  private var refusedOnce = false

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    refusedOnce = shouldShowRequestPermissionRationale(READ_CALENDAR)
    if (savedInstanceState == null) requestPermissions(arrayOf(READ_CALENDAR), 0)
  }

  override fun onRequestPermissionsResult(code: Int, names: Array<String>, results: IntArray) {
    val granted = results.firstOrNull() == PackageManager.PERMISSION_GRANTED
    val refusedNow = shouldShowRequestPermissionRationale(READ_CALENDAR)
    if (granted) HomeWidget.redraw(this)
    // 두 번 거절하면 폰이 창을 띄우지 않고 바로 거절로 답한다. 이때만 폰 설정을 연다.
    else if (!refusedOnce && !refusedNow && answered.getBoolean("calendar", false)) {
      startActivity(
        Intent(
          Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
          Uri.fromParts("package", packageName, null),
        ),
      )
    }
    if (granted || refusedNow) answered.edit().putBoolean("calendar", true).apply()
    finish()
  }
}
