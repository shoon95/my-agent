package com.rakazo.notifications

import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.selects.select

/**
 * 예약이나 다른 기기로 봇의 일이 시작되거나 끝났다는 서버의 신호. 번호만 와서, 무엇이 바뀌었는지는 폰이
 * 목록을 다시 확인해 안다. 번호는 서비스가 사는 동안만 기억한다. 서비스는 켜질 때 스스로 한 번 확인한다.
 */
internal class RunNews {
  private var last: String? = null
  private val changed = Channel<Unit>(Channel.CONFLATED)

  /** 서버는 다시 이을 때마다 지금 번호를 보낸다. 새 번호만 확인할 거리다. */
  @Synchronized
  fun hear(id: String) {
    if (id == last) return
    last = id
    changed.trySend(Unit)
  }

  /** 목록을 읽기 전에 부른다. 그때까지 온 신호는 이번 확인이 함께 본다. */
  fun checking() {
    changed.tryReceive()
  }

  /** 쉬는 동안 새 번호가 오면 true. 듣기가 끝났거나 [standby] 표시를 남길 수 없으면 false다. */
  suspend fun await(stream: Job?, standby: () -> Boolean): Boolean {
    if (stream?.isActive != true || !standby()) return false
    return select {
      changed.onReceive { true }
      stream.onJoin { false }
    }
  }

  companion object {
    private val line = Regex("data: runs:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})")

    fun id(value: String): String? = line.matchEntire(value)?.groupValues?.get(1)
  }
}
