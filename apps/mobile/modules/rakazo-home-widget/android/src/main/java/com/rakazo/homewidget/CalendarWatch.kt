package com.rakazo.homewidget

import android.app.job.JobInfo
import android.app.job.JobInfo.TriggerContentUri
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.provider.CalendarContract
import kotlin.concurrent.thread

private const val JOB = 0x686F6D65

/** 폰 달력이 바뀌면 돈다. 한 번 돌면 사라져, 그린 다음 `watchCalendar`로 다시 건다. */
class CalendarWatch : JobService() {
  override fun onStartJob(params: JobParameters): Boolean {
    thread {
      draw(this, calendarChanged = true)
      jobFinished(params, false)
    }
    return true
  }

  override fun onStopJob(params: JobParameters) = false
}

/** 달력이 계속 바뀌어도 1분에 한 번만 그린다. 기다리는 동안 바뀐 것은 기다린 뒤 한 번에 온다. */
internal fun watchDelay(calendarChanged: Boolean, waiting: Boolean): Long? = when {
  calendarChanged -> 60_000L
  waiting -> null
  else -> 0L
}

/** 다 그린 다음에 부른다. 같은 번호로 다시 걸면 돌던 작업이 멈춘다. */
internal fun watchCalendar(context: Context, needed: Boolean, calendarChanged: Boolean) {
  val jobs = context.getSystemService(JobScheduler::class.java)
  if (!needed) return jobs.cancel(JOB)
  val delay = watchDelay(calendarChanged, waiting = jobs.getPendingJob(JOB) != null) ?: return
  jobs.schedule(
    JobInfo.Builder(JOB, ComponentName(context, CalendarWatch::class.java))
      .addTriggerContentUri(
        TriggerContentUri(
          CalendarContract.CONTENT_URI,
          TriggerContentUri.FLAG_NOTIFY_FOR_DESCENDANTS,
        ),
      )
      .setTriggerContentUpdateDelay(1_000)
      .setTriggerContentMaxDelay(10_000)
      .setMinimumLatency(delay)
      .build(),
  )
}
