package com.rakazo.homewidget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class WidgetStateTest {
  @get:Rule
  val folder = TemporaryFolder()

  private val file by lazy { folder.root.resolve("home-widget.json") }

  /** 앱이 보내는 모양. 앱 시험(home-widget.test.ts)이 같은 파일을 쓴다. */
  private val work = sent("work")

  /** 그룹에서만 물은 때 앱이 보내는 것. */
  private val group = sent("group")
  private val at = work.at

  private fun sent(name: String) = parseWork(javaClass.getResource("/$name.json")!!.readText())

  @Test
  fun `앱이 보낸 확인할 일을 읽고, 저장했다 읽어도 같다`() {
    val talk = "thread?spaceId=space-1&botId=planner&widget=1"
    assertEquals(
      Work("space-1", setOf("run-1", "bot:planner"), 2, 1766534400000, "pending-approvals", talk),
      work,
    )
    for (state in listOf(WidgetState(true), WidgetState(false, work.copy(open = null)))) {
      writeState(file, state)
      assertEquals(state, readState(file))
    }
  }

  @Test
  fun `파일이 없거나 깨지면 아무것도 보이지 않고, 허락이 적혀 있지 않으면 제목을 가린다`() {
    assertNull(readState(file))
    file.writeText("""{"titles":true,"work":{"spaceId"""")
    assertNull(readState(file))
    file.writeText("{}")
    assertEquals(WidgetState(titles = false), readState(file))
  }

  @Test
  fun `제목을 가리라는 말을 쓰지 못하면 보여도 된다던 예전 파일을 지운다`() {
    writeState(file, WidgetState(titles = true))
    file.setReadOnly()
    writeState(file, WidgetState(titles = false))
    assertFalse(file.exists())
  }

  @Test
  fun `확인할 일은 하루가 지나거나 폰 시계가 뒤로 가면 세지 않는다`() {
    val state = WidgetState(true, work)
    assertEquals(4, state.waitingCount(at))
    assertEquals(4, state.waitingCount(at + DAY - 1))
    assertNull(state.waitingCount(at + DAY))
    assertNull(state.waitingCount(at - 1))
    assertNull(WidgetState(true).waitingCount(at))
  }

  @Test
  fun `알림 통로가 본 작업은 한 번만 세고, 이미 센 봇과 다른 공간의 것은 더하지 않는다`() {
    val state = WidgetState(true, work)
    val edits = Edits()
    val runs = mapOf("run-1" to "bot:coder", "run-2" to "bot:coder", "run-3" to "bot:planner", "group-run" to "group:team", "side-run" to "bot:planner:side")
    val seen = edits.addWaiting(state, "space-1", runs)
    assertEquals(setOf("run-1", "bot:planner", "run-2", "group-run", "side-run"), seen?.work?.waiting)
    assertEquals(seen, edits.addWaiting(seen, "space-1", mapOf("run-2" to "bot:coder")))
    assertEquals(state, edits.addWaiting(state, "space-2", mapOf("run-4" to "bot:coder")))
    assertEquals(WidgetState(true), edits.addWaiting(WidgetState(true), "space-1", mapOf("run-4" to "bot:coder")))
  }

  @Test
  fun `앱을 나간 뒤 처음 물은 대화를 누를 때 열고, 이미 정한 곳은 바꾸지 않는다`() {
    val quiet = group.copy(waiting = emptySet(), open = null)
    fun asked(work: Work, chat: String) =
      Edits().addWaiting(WidgetState(true, work), "space-1", mapOf("group-run" to chat))?.work
    assertEquals(group, asked(quiet, "group:team"))
    assertEquals(group.talk, asked(quiet, "bot:planner")?.open)
    assertEquals("${group.talk}&sideThreadId=side", asked(quiet, "bot:planner:side")?.open)
    assertEquals("pending-approvals", asked(work, "group:team")?.open)
  }

  @Test
  fun `앱이 서버에 묻는 사이 알림 통로가 본 작업을 앱의 늦은 목록이 지우지 않는다`() {
    val edits = Edits()
    val asking = edits.show(null, true)
    edits.addWaiting(asking, "space-1", mapOf("run-2" to "bot:coder", "run-3" to "bot:planner"))
    assertEquals(setOf("run-1", "bot:planner", "run-2"), edits.setWork(asking, work, placed = true)?.work?.waiting)
    assertEquals(work, edits.setWork(edits.show(asking, true), work, placed = true)?.work)
    assertNull(edits.setWork(null, work, placed = true))
  }

  @Test
  fun `앱이 서버에 묻는 사이 위젯을 떼면 지운 확인할 일을 다시 적지 않는다`() {
    assertNull(Edits().setWork(WidgetState(true), work, placed = false))
  }
}
