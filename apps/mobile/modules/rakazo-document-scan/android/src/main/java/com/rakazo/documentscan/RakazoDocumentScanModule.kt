package com.rakazo.documentscan

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.IntentSender
import android.net.Uri
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts.StartIntentSenderForResult
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailabilityLight
import com.google.android.gms.common.moduleinstall.InstallStatusListener
import com.google.android.gms.common.moduleinstall.ModuleInstall
import com.google.android.gms.common.moduleinstall.ModuleInstallRequest
import com.google.android.gms.common.moduleinstall.ModuleInstallStatusUpdate.InstallState
import com.google.android.gms.tasks.Task
import com.google.mlkit.vision.documentscanner.GmsDocumentScannerOptions
import com.google.mlkit.vision.documentscanner.GmsDocumentScanning
import com.google.mlkit.vision.documentscanner.GmsDocumentScanningResult
import expo.modules.kotlin.activityresult.AppContextActivityResultContract
import expo.modules.kotlin.activityresult.AppContextActivityResultLauncher
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.IOException
import java.io.Serializable
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout

/** Offline, Google Play services can wait for a connection instead of failing. */
private const val INSTALL_TIMEOUT_MS = 60_000L

private val NO_SERVICES = setOf(
  ConnectionResult.SERVICE_MISSING,
  ConnectionResult.SERVICE_DISABLED,
  ConnectionResult.SERVICE_INVALID,
)

/** Opens the document scanner in Google Play services, which needs no camera permission of ours. */
class RakazoDocumentScanModule : Module() {
  private lateinit var launcher: AppContextActivityResultLauncher<ScanRequest, ScanOutcome>

  /** Opens the scanner that was prepared last. */
  private var sender: IntentSender? = null

  /** The scan in progress, until its PDF is kept. */
  private var waiting: CompletableDeferred<ScanOutcome>? = null

  private val context: Context
    get() = requireNotNull(appContext.reactContext) { "React context is gone" }
  private val scans: File
    get() = File(appContext.cacheDirectory, "scans")

  /** Where Google's library writes each PDF for us and never deletes it. */
  private val delivered: File
    get() = File(appContext.cacheDirectory, "mlkit_docscan_ui_client")

  override fun definition() = ModuleDefinition {
    Name("RakazoDocumentScan")

    RegisterActivityContracts {
      launcher = registerForActivityResult(ScanContract)
    }

    // Drafts and a scan in progress end with the JavaScript that held them, so a PDF that arrives
    // while Android brings the app back has nobody to receive it either.
    OnCreate {
      scans.deleteRecursively()
      delivered.deleteRecursively()
    }

    // Expo drops the result of a scan whose activity was destroyed, so end it here.
    OnActivityDestroys { waiting?.complete(ScanOutcome(finished = false, pdf = null)) }

    // The PDF of such a scan is written later, but always before the app is in front again.
    OnActivityEntersForeground { if (waiting == null) delivered.deleteRecursively() }

    AsyncFunction("isReady") Coroutine { ->
      // Without the services, areModulesAvailable answers false, like a phone that can download.
      val services = GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(context)
      if (services in NO_SERVICES) throw IOException("No Google Play services: $services")
      ModuleInstall.getClient(context).areModulesAvailable(scanner()).await().areModulesAvailable()
    }

    AsyncFunction("install") Coroutine { -> install() }

    // Apart from opening, so that JavaScript can ask after this wait whether it is still wanted.
    AsyncFunction("prepare").Coroutine { maxPages: Int ->
      sender = scanner(maxPages).getStartScanIntent(appContext.throwingActivity).await()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("open").Coroutine { ->
      val outcome = CompletableDeferred<ScanOutcome>()
      waiting = outcome
      try {
        launcher.launch(ScanRequest(sender)) { outcome.complete(it) }
        outcome.await().keepIn(scans)?.let { Uri.fromFile(it).toString() }
      } catch (lost: IOException) {
        throw CodedException("ERR_SCAN_LOST", lost.message, lost)
      } finally {
        waiting = null
        delivered.deleteRecursively()
      }
    }.runOnQueue(Queues.MAIN)
  }

  private fun scanner(maxPages: Int = 1) = GmsDocumentScanning.getClient(
    GmsDocumentScannerOptions.Builder()
      .setGalleryImportAllowed(false)
      .setPageLimit(maxPages)
      .setResultFormats(GmsDocumentScannerOptions.RESULT_FORMAT_PDF)
      .build(),
  )

  private suspend fun install() {
    val client = ModuleInstall.getClient(context)
    val installed = CompletableDeferred<Unit>()
    val listener = InstallStatusListener { update ->
      when (update.installState) {
        InstallState.STATE_COMPLETED -> installed.complete(Unit)
        InstallState.STATE_FAILED, InstallState.STATE_CANCELED ->
          installed.completeExceptionally(IOException("Scanner download failed: ${update.errorCode}"))
      }
    }
    val request = ModuleInstallRequest.newBuilder().addApi(scanner()).setListener(listener).build()
    try {
      withTimeout(INSTALL_TIMEOUT_MS) {
        if (!client.installModules(request).await().areModulesAlreadyInstalled()) installed.await()
      }
    } finally {
      client.unregisterListener(listener)
    }
  }
}

/** Expo saves the request while another app is open; a restored one only reads its result. */
private class ScanRequest(@Transient val sender: IntentSender?) : Serializable

private object ScanContract : AppContextActivityResultContract<ScanRequest, ScanOutcome> {
  override fun createIntent(context: Context, input: ScanRequest): Intent {
    val request = IntentSenderRequest.Builder(requireNotNull(input.sender)).build()
    return StartIntentSenderForResult().createIntent(context, request)
  }

  override fun parseResult(input: ScanRequest, resultCode: Int, intent: Intent?): ScanOutcome {
    val pdf = GmsDocumentScanningResult.fromActivityResultIntent(intent)?.pdf?.uri?.path
    return ScanOutcome(finished = resultCode == Activity.RESULT_OK, pdf = pdf?.let(::File))
  }
}

private suspend fun <T> Task<T>.await(): T = suspendCancellableCoroutine { waiting ->
  addOnSuccessListener { waiting.resume(it) }
  addOnFailureListener { waiting.resumeWithException(it) }
}
