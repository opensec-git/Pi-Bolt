package opensec.pibolt.app.git

import java.io.File
import java.io.IOException

/**
 * Gives the git repositories in an imported folder a fresh configuration (pure JVM, unit-tested). History, branches,
 * the index and the ignore rules stay as they came; `config` and `config.worktree` are written anew from the settings
 * in [PLAIN] and the ones [keep] names for remotes, branches and submodules, and `hooks` is left out. Covers the
 * folder's own repository, nested ones, submodules, worktrees and folders laid out like a repository.
 */
object ImportedRepo {
    /** One setting: `[section "subsection"] key = value`, section and key in lower case; [value] null for a bare key. */
    data class Setting(val section: String, val subsection: String?, val key: String, val value: String?)

    /** Settings (`section.key`) that describe the repository's format, its files or its author. */
    private val PLAIN = setOf(
        "core.repositoryformatversion", "core.bare", "core.filemode", "core.ignorecase", "core.precomposeunicode",
        "core.symlinks", "core.logallrefupdates", "core.autocrlf", "core.eol", "core.safecrlf",
        "core.sparsecheckout", "core.sparsecheckoutcone",
        "extensions.objectformat", "extensions.compatobjectformat", "extensions.refstorage", "extensions.partialclone",
        "extensions.worktreeconfig", "extensions.relativeworktrees", "extensions.preciousobjects",
        "user.name", "user.email",
    )
    private val REMOTE = setOf("url", "pushurl", "fetch", "push", "tagopt", "prune", "promisor", "partialclonefilter")
    private val BRANCH = setOf("remote", "pushremote", "merge", "rebase")
    private val SUBMODULE = setOf("url", "active", "branch")

    /** `<helper>::<address>`: an address for a remote helper, not a plain URL or path. */
    private val HELPER_ADDRESS = Regex("^[A-Za-z0-9][A-Za-z0-9+.-]*::.*", RegexOption.DOT_MATCHES_ALL)

    /** Rebuilds the configuration of every repository in [root], a folder that was just imported. */
    fun refresh(root: File) {
        val base = root.canonicalFile
        val repos = LinkedHashSet<File>()
        val links = ArrayList<File>()
        for (f in base.walkTopDown()) {
            val dotGit = f.name.equals(".git", ignoreCase = true)
            if (f.isDirectory) {
                if (dotGit || isRepo(f)) repos += f
            } else if (dotGit) {
                links += f
            }
        }
        // A worktree or submodule has a `.git` file naming its repository: kept when that came along.
        for (link in links) {
            val target = target(link, "gitdir:", base)
            if (target == null || !isRepo(target)) delete(link) else repos += target
        }
        for (repo in repos.toList()) {
            val common = File(repo, "commondir")
            if (!common.exists()) continue
            val target = target(common, "", base)
            if (target == null || !File(target, "objects").exists()) delete(common) else repos += target
        }
        for (repo in repos) refreshRepo(repo)
    }

    /** What git takes for a repository: a HEAD with objects and refs, its own or (a worktree's) another's. */
    private fun isRepo(dir: File): Boolean =
        File(dir, "HEAD").exists() && (File(dir, "commondir").exists() || (File(dir, "objects").exists() && File(dir, "refs").exists()))

    /** The folder inside [base] that [file] names after [prefix], or null. */
    private fun target(file: File, prefix: String, base: File): File? {
        if (!file.isFile || file.length() > MAX_LINK) return null
        val text = file.readText()
        if (!text.startsWith(prefix)) return null
        val path = text.removePrefix(prefix).trim()
        if (path.isEmpty() || '\u0000' in path) return null
        val named = File(path).let { if (it.isAbsolute) it else File(file.parentFile, path) }.canonicalFile
        return named.takeIf { it.isDirectory && (it == base || it.path.startsWith(base.path + File.separator)) }
    }

    private fun refreshRepo(repo: File) {
        delete(File(repo, "hooks"))
        for (name in listOf("config", "config.worktree")) {
            val file = File(repo, name)
            if (!file.exists()) continue
            val settings = if (file.isFile && file.length() <= MAX_CONFIG) parse(file.readText()).filter(::keep) else emptyList()
            delete(file)
            file.writeText(format(settings))
        }
    }

    private fun delete(file: File) {
        if (!file.deleteRecursively()) throw IOException("Could not replace ${file.name}")
    }

    private fun keep(s: Setting): Boolean {
        val address = s.key == "url" || s.key == "pushurl" || s.key == "remote" || s.key == "pushremote"
        if (address && s.value != null && HELPER_ADDRESS.matches(s.value)) return false
        if (s.subsection == null) return "${s.section}.${s.key}" in PLAIN
        return when (s.section) {
            "remote" -> s.key in REMOTE
            "branch" -> s.key in BRANCH
            "submodule" -> s.key in SUBMODULE
            else -> false
        }
    }

    /** The settings of a git config file, in order. A line git would not read ends the list. */
    fun parse(text: String): List<Setting> {
        val out = ArrayList<Setting>()
        val s = text.removePrefix("\uFEFF").replace("\r\n", "\n")
        var i = 0
        var section = ""
        var subsection: String? = null
        while (i < s.length) {
            val c = s[i]
            when {
                c.isWhitespace() -> i++
                c == '#' || c == ';' -> while (i < s.length && s[i] != '\n') i++
                c == '[' -> {
                    val start = ++i
                    while (i < s.length && (s[i].isLetterOrDigit() || s[i] == '-' || s[i] == '.')) i++
                    section = s.substring(start, i).lowercase()
                    subsection = null
                    while (i < s.length && (s[i] == ' ' || s[i] == '\t')) i++
                    if (i < s.length && s[i] == '"') {
                        i++
                        val name = StringBuilder()
                        while (i < s.length && s[i] != '"') {
                            if (s[i] == '\\') i++
                            if (i >= s.length || s[i] == '\n') return out
                            name.append(s[i++])
                        }
                        i++
                        subsection = name.toString()
                    } else if ('.' in section) {
                        // The old form, [branch.main].
                        subsection = section.substringAfter('.')
                        section = section.substringBefore('.')
                    }
                    if (i >= s.length || s[i] != ']') return out
                    i++
                }
                c.isLetter() -> {
                    val start = i
                    while (i < s.length && (s[i].isLetterOrDigit() || s[i] == '-')) i++
                    val key = s.substring(start, i).lowercase()
                    while (i < s.length && (s[i] == ' ' || s[i] == '\t')) i++
                    if (i >= s.length || s[i] == '\n') {
                        out += Setting(section, subsection, key, null)
                        continue
                    }
                    if (s[i] != '=') return out
                    i++
                    val value = StringBuilder()
                    // The value's length without the spaces after it, which count only inside quotes.
                    var length = 0
                    var quoted = false
                    while (i < s.length && s[i] != '\n') {
                        val v = s[i++]
                        when {
                            v == '"' -> {
                                quoted = !quoted
                                length = value.length
                            }
                            v == '\\' -> {
                                if (i >= s.length) return out
                                when (val e = s[i++]) {
                                    '\n' -> continue
                                    'n' -> value.append('\n')
                                    't' -> value.append('\t')
                                    'b' -> value.append('\b')
                                    '\\', '"' -> value.append(e)
                                    else -> return out
                                }
                                length = value.length
                            }
                            !quoted && (v == '#' || v == ';') -> while (i < s.length && s[i] != '\n') i++
                            !quoted && (v == ' ' || v == '\t') -> if (value.isNotEmpty()) value.append(v)
                            else -> {
                                value.append(v)
                                length = value.length
                            }
                        }
                    }
                    if (quoted) return out
                    out += Setting(section, subsection, key, value.substring(0, length))
                }
                else -> return out
            }
        }
        return out
    }

    /** [settings] as a git config file. */
    fun format(settings: List<Setting>): String = buildString {
        var last: Pair<String, String?>? = null
        for (s in settings) {
            // Not writable in a config file, and in no real name or address.
            if (listOfNotNull(s.subsection, s.value).any { v -> v.any { it.isISOControl() } }) continue
            val header = s.section to s.subsection
            if (header != last) {
                append('[').append(s.section)
                if (s.subsection != null) append(" \"").append(escape(s.subsection)).append('"')
                append("]\n")
                last = header
            }
            append('\t').append(s.key)
            if (s.value != null) append(" = \"").append(escape(s.value)).append('"')
            append('\n')
        }
    }

    private fun escape(text: String): String = text.replace("\\", "\\\\").replace("\"", "\\\"")

    private const val MAX_LINK = 8L * 1024
    private const val MAX_CONFIG = 4L * 1024 * 1024
}
