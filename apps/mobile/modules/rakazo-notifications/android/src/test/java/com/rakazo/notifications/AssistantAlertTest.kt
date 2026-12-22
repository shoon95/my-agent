package com.rakazo.notifications

import org.junit.Test
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull

class AssistantAlertTest {
  @Test fun emitsOnlyCoarseSignals() {
    assertEquals("배송 지연 내일 14:15", AlertFilter.event("shop", "연구소 문서 배송 지연. 내일 14:15 박OO https://example.org"))
    assertEquals("일정 취소", AlertFilter.event("events", "내부 회의 취소"))
    assertEquals("개발 작업 실패", AlertFilter.event("ci", "Build failed for confidential project"))
    assertEquals("마감 변경", AlertFilter.event("tasks","마감 변경"))
    assertNull(AlertFilter.event("chat","내일 친구랑 먹을 저녁"))
    assertNull(AlertFilter.event("chat","회의 좋아요"))
  }
  @Test fun discardsSensitiveNoticesBeforeClassification() {
    for (message in listOf("배송 예정 인증 7312","회의 변경 OTP","이체 마감 변경","123456 build failed","카드 배송 예정","결제 배송 지연","마감 변경 verification code", "입금 일정 변경","로그인 회의 예정","카카오뱅크 마감 연기")) {
      assertNull(AlertFilter.event("example", message))
    }
    for (app in listOf("kr.bank", "stock", "wallet", "pay", "toss","카카오뱅크","토스")) {
      assertNull(AlertFilter.event(app, "배송 지연"))
    }
  }
}
