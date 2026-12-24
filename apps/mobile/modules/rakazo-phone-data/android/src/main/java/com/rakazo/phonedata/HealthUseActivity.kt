package com.rakazo.phonedata

import android.app.Activity
import android.os.Bundle
import android.widget.TextView

/** Android opens this from its health prompt to say what the records are for, and asks for nothing without it. */
class HealthUseActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val space = (24 * resources.displayMetrics.density).toInt()
    setContentView(
      TextView(this).apply {
        setText(R.string.phone_data_health_use)
        textSize = 16f
        setPadding(space, space, space, space)
      }
    )
  }
}
