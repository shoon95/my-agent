package com.rakazo.notifications

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PersonalNoticesTest {
  private val id = "600efd42-0210-4afa-b396-e6dac6b0ba97"

  @Test fun readsTheKindAndIdOrReset() {
    assertEquals(NoticeSignal(NoticeKind.CONNECTION, id), NoticeSignal.parse("data: connection:$id"))
    assertEquals(NoticeSignal(NoticeKind.CONNECTION, null), NoticeSignal.parse("data: connection:clear"))
    assertEquals(NoticeSignal(NoticeKind.MORNING, id), NoticeSignal.parse("data: morning:$id"))
    assertEquals(NoticeSignal(NoticeKind.SUGGESTION, id), NoticeSignal.parse("data: suggestion:$id"))
    assertEquals(NoticeSignal(NoticeKind.MEETING, id), NoticeSignal.parse("data: meeting:$id"))
    assertEquals(NoticeSignal(NoticeKind.ATTEND, id), NoticeSignal.parse("data: attend:$id"))
  }

  @Test fun ignoresMailUnknownKindsAndContent() {
    for (line in listOf(
      "data: $id", "data: clear", "data: key:$id", "data: later:$id", "data: connection:",
      "data: connection:$id extra", "data: connection:https://example.invalid/", "connection:$id",
    )) assertNull(line, NoticeSignal.parse(line))
  }

  // 옛 앱도 MailWire로 읽는다. 종류가 붙은 줄을 중요 메일로 잘못 알리면 안 된다.
  @Test fun mailReaderIgnoresNoticesWithAKind() {
    for (kind in NoticeKind.entries) {
      assertNull(MailWire.event("data: ${kind.wire}:$id"))
      assertNull(MailWire.event("data: ${kind.wire}:clear"))
    }
  }
}
