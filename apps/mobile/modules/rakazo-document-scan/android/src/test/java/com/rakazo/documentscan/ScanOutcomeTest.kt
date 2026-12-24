package com.rakazo.documentscan

import java.io.File
import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ScanOutcomeTest {
  @get:Rule val cache = TemporaryFolder()
  private val scans by lazy { File(cache.root, "scans") }

  private fun scanned(text: String) = File(cache.root, "scanner.pdf").apply { writeText(text) }

  @Test fun movesEachFinishedScanToItsOwnFile() {
    val first = ScanOutcome(true, scanned("one")).keepIn(scans)!!
    val second = ScanOutcome(true, scanned("two")).keepIn(scans)!!
    assertEquals(listOf("one", "two"), listOf(first.readText(), second.readText()))
    assertEquals(setOf(first, second), scans.listFiles()!!.toSet())
    assertTrue(first.name.endsWith(".pdf"))
    assertFalse(File(cache.root, "scanner.pdf").exists())
  }

  @Test fun aClosedScannerKeepsNothing() {
    assertNull(ScanOutcome(false, null).keepIn(scans))
    assertNull(ScanOutcome(false, scanned("left over")).keepIn(scans))
    assertFalse(scans.exists())
  }

  @Test fun aFinishedScanWithoutItsPdfFailsInsteadOfLookingClosed() {
    assertThrows(IOException::class.java) { ScanOutcome(true, null).keepIn(scans) }
    assertThrows(IOException::class.java) { ScanOutcome(true, File(cache.root, "gone.pdf")).keepIn(scans) }
  }
}
