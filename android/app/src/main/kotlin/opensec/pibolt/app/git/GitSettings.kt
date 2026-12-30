package opensec.pibolt.app.git

/**
 * The settings the app's own git calls run with, whatever the project's configuration says: git's built-in behaviour
 * for everything a repository can hand to another program, so the Changes views do the same in every project. The
 * user's own (global) settings and the ones the engine's environment sets keep their effect.
 */
object GitSettings {
    /** For every call. */
    val FIXED: List<String> = options(
        "core.fsmonitor" to "false",
        "core.hooksPath" to "/dev/null",
        "core.askPass" to "",
        "protocol.ext.allow" to "never",
        "safe.bareRepository" to "explicit",
        "submodule.recurse" to "false",
        "fetch.recurseSubmodules" to "false",
        "push.recurseSubmodules" to "no",
    )

    /** Lists every setting with where it comes from, for [forProject]. */
    val LIST: List<String> = listOf("config", "--list", "-z", "--show-scope", "--includes")

    /** What to add to a call in one project: [options] before the command, [flags] right after it, by command. */
    class ForProject(val options: List<String>, private val flags: Map<String, String>) {
        fun flags(command: String): List<String> = listOfNotNull(flags[command])
    }

    /** From [listing], the output of [LIST]. Throws [GitException] when the project's settings cannot be read whole. */
    fun forProject(listing: String): ForProject {
        if (listing.isEmpty()) return ForProject(emptyList(), emptyMap())
        // The runner cuts output that is too long; half a list would not do.
        if (!listing.endsWith('\u0000') || listing.toByteArray().size >= GitRunners.MAX_OUTPUT) throw unreadable()
        val fields = listing.dropLast(1).split('\u0000')
        val set = LinkedHashMap<String, String>()
        val flags = HashMap<String, String>()
        val helpers = ArrayList<Pair<String, String>>()
        var projectHelper = false
        for (i in 0 until fields.size - 1 step 2) {
            val name = fields[i + 1].substringBefore('\n')
            val section = name.substringBefore('.')
            val key = name.substringAfterLast('.')
            val project = fields[i] == "local" || fields[i] == "worktree"
            if (section == "credential" && key == "helper") {
                if (project) projectHelper = true else helpers += name to fields[i + 1].substringAfter('\n', "")
                continue
            }
            if (!project) continue
            val base = name.substringBeforeLast('.')
            val before = set.size
            when (section) {
                "core" -> when (key) {
                    "sshcommand" -> set[name] = "ssh"
                    "alternaterefscommand" -> set[name] = "true"
                    "gitproxy" -> set["protocol.git.allow"] = "never"
                }
                "filter" -> if (key == "clean" || key == "smudge" || key == "process") {
                    set[name] = ""
                    set["$base.required"] = "false"
                }
                "hook" -> if (key == "command") set["$base.enabled"] = "false"
                "gpg" -> when (key) {
                    "program" -> set[name] = when (base) {
                        "gpg.x509" -> "gpgsm"
                        "gpg.ssh" -> "ssh-keygen"
                        else -> "gpg"
                    }
                    "defaultkeycommand" -> set[name] = ""
                }
                "gc" -> if (key == "recentobjectshook") {
                    set["gc.auto"] = "0"
                    set["maintenance.auto"] = "false"
                }
                // The first of several values counts here, so an option cannot replace it; the command's flag can.
                "remote" -> when (key) {
                    "uploadpack" -> for (c in listOf("fetch", "pull")) flags[c] = "--upload-pack=git-upload-pack"
                    "receivepack" -> flags["push"] = "--receive-pack=git-receive-pack"
                }
            }
            // `-c` ends the name at the first `=`, and a name that is not UTF-8 does not survive the listing.
            if (set.size > before && ('=' in name || '\uFFFD' in name)) throw unreadable()
        }
        val added = ArrayList(options(*set.map { it.key to it.value }.toTypedArray()))
        if (projectHelper) {
            // An empty helper clears the list; the ones that are not the project's go back in, in order.
            added += options("credential.helper" to "", *helpers.filter { '=' !in it.first }.toTypedArray())
        }
        return ForProject(added, flags)
    }

    private fun options(vararg settings: Pair<String, String>): List<String> = settings.flatMap { (k, v) -> listOf("-c", "$k=$v") }

    private fun unreadable() = GitException("This project's git configuration cannot be used here. Check its .git/config")
}
