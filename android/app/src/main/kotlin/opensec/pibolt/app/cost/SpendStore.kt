package opensec.pibolt.app.cost

import java.io.File
import java.time.ZoneId
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import opensec.pibolt.app.data.BackgroundFile

/**
 * The daily and monthly totals ([SpendLedger]) in `filesDir/spend.json`, beside settings.json and stored the same way:
 * read once (a few kilobytes), replaced in one step. Its own file, so a charge does not rewrite the app's settings or
 * recompose what reads them.
 */
class SpendStore(dir: File, private val zone: () -> ZoneId = ZoneId::systemDefault, private val clock: () -> Long = System::currentTimeMillis) {
    private val file = File(dir, "spend.json")
    private val _ledger = MutableStateFlow(LedgerCodec.decode(runCatching { if (file.exists()) file.readText() else null }.getOrNull()))
    val ledger: StateFlow<SpendLedger> = _ledger.asStateFlow()

    /** Warnings already shown in this process, by limit and period ("Day 2026-11-07"). */
    private val warned = HashSet<String>()

    fun today(): Cost = _ledger.value.day(clock(), zone())

    fun thisMonth(): Cost = _ledger.value.month(clock(), zone())

    /**
     * Counts [charges]. They are in the file when this returns, so a limit still knows them after Android ended the
     * process; charges that could not be written count until then, and go with the next ones. Blocking: not on the main
     * thread.
     */
    @Synchronized
    fun record(charges: List<Charge>) {
        if (charges.isEmpty()) return
        val next = charges.fold(_ledger.value) { ledger, charge -> ledger.record(charge, zone()) }
        _ledger.value = next
        BackgroundFile.replaceText(file, LedgerCodec.encode(next))
    }

    /** True the first time [kind]'s warning is due in [period] (a session id, a day, a month). */
    @Synchronized
    fun warnOnce(kind: CapKind, period: String): Boolean = warned.add("${kind.name} $period")

    /** The period a limit covers now: the session's id, today's date or this month. */
    fun period(kind: CapKind, sessionId: String?): String = when (kind) {
        CapKind.Session -> sessionId.orEmpty()
        CapKind.Day -> SpendLedger.dayKey(clock(), zone())
        CapKind.Month -> SpendLedger.monthKey(clock(), zone())
    }
}
