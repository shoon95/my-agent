package com.rakazo.homewidget

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** 부른 차례대로 한 줄로 돈다. 로그아웃의 `clear` 뒤에 앞서 부른 쓰기가 끼어들지 않는다. */
class RakazoHomeWidgetModule : Module() {
  private val context get() = requireNotNull(appContext.reactContext)

  override fun definition() = ModuleDefinition {
    Name("RakazoHomeWidget")

    AsyncFunction("placed") { HomeWidget.placed(context) }

    AsyncFunction("show") { titles: Boolean ->
      HomeWidget.update(context) { it?.copy(titles = titles) ?: WidgetState(titles) }
    }

    // `clear`한 뒤에는 `show`할 때까지 쓰지 않는다.
    AsyncFunction("setWork") { work: String ->
      val next = parseWork(work)
      HomeWidget.update(context) { it?.copy(work = next) }
    }

    AsyncFunction("clear") { HomeWidget.clear(context) }
  }
}
