package com.rakazo.documentscan

import java.io.File
import java.io.IOException
import java.util.UUID

/** How the scanner ended: closed, or finished with the PDF it wrote to its own cache folder. */
internal class ScanOutcome(private val finished: Boolean, private val pdf: File?) {
  /** Moves the PDF into [folder], to be swept with the others. Null when the scanner was closed. */
  fun keepIn(folder: File): File? {
    if (!finished) return null
    if (pdf == null) throw IOException("The scanner returned no PDF")
    folder.mkdirs()
    val kept = File(folder, "${UUID.randomUUID()}.pdf")
    if (!pdf.renameTo(kept)) throw IOException("Could not keep the scan")
    return kept
  }
}
