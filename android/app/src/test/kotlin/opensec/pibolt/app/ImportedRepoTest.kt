package opensec.pibolt.app

import kotlinx.coroutines.runBlocking
import opensec.pibolt.app.checkpoints.Git
import opensec.pibolt.app.checkpoints.ShadowRepo
import opensec.pibolt.app.git.GitException
import opensec.pibolt.app.git.GitRepo
import opensec.pibolt.app.git.GitSettings
import opensec.pibolt.app.git.ImportedRepo
import opensec.pibolt.app.git.ImportedRepo.Setting
import opensec.pibolt.app.git.ProcessGitRunner
import opensec.pibolt.app.git.github.GitCredentials
import opensec.pibolt.app.ui.projects.transfer.ZipTransfer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.concurrent.TimeUnit

/** Imported projects get a fresh git configuration, and the app's own git calls run with git's built-in behaviour. */
class ImportedRepoTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private val hostGit = listOf("/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git").map(::File).firstOrNull { it.canExecute() }

    private fun env(extra: Map<String, String> = emptyMap()): Map<String, String> = mapOf(
        "PATH" to (System.getenv("PATH") ?: "/usr/bin:/bin"),
        "HOME" to File(tmp.root, "home").apply { mkdirs() }.path,
        "GIT_CONFIG_NOSYSTEM" to "1",
        "GIT_AUTHOR_NAME" to "T",
        "GIT_AUTHOR_EMAIL" to "t@example.com",
        "GIT_COMMITTER_NAME" to "T",
        "GIT_COMMITTER_EMAIL" to "t@example.com",
    ) + extra

    private fun git(dir: File, vararg args: String): String {
        assumeTrue("host git", hostGit != null)
        val p = ProcessBuilder(listOf(hostGit!!.path) + args).directory(dir).redirectErrorStream(true).apply {
            environment().clear()
            environment().putAll(env())
        }.start()
        val out = p.inputStream.bufferedReader().readText()
        assertTrue(p.waitFor(30, TimeUnit.SECONDS))
        assertEquals(out, 0, p.exitValue())
        return out
    }

    private fun appRepo(dir: File, extra: Map<String, String> = emptyMap()) = GitRepo(ProcessGitRunner({ hostGit }, { env(extra) }), dir)

    private fun write(dir: File, name: String, text: String) = File(dir, name).apply { parentFile?.mkdirs() }.writeText(text)

    /** A repository with one commit, in [name]. */
    private fun project(name: String): File = tmp.newFolder(name).also { dir ->
        git(dir, "init", "-q", "-b", "main")
        write(dir, "a.txt", "one\n")
        write(dir, ".gitattributes", "*.txt filter=f diff=d\n")
        git(dir, "add", "-A")
        git(dir, "commit", "-q", "-m", "First")
    }

    /** Settings that make git call another program, each leaving a file named `ran-*` in [marks]. */
    private fun addPrograms(dir: File, marks: File) {
        fun mark(name: String) = "touch '${File(marks, "ran-$name").path}'"
        git(dir, "config", "core.fsmonitor", mark("monitor") + "; false")
        git(dir, "config", "filter.f.clean", mark("clean") + "; cat")
        git(dir, "config", "filter.f.required", "true")
        git(dir, "config", "diff.d.textconv", mark("textconv") + "; cat")
        git(dir, "config", "hook.h.command", mark("hook"))
        git(dir, "config", "--add", "hook.h.event", "post-index-change")
        git(dir, "config", "--add", "hook.h.event", "post-commit")
        git(dir, "config", "remote.origin.uploadpack", mark("upload") + "; git-upload-pack")
    }

    private fun ran(marks: File): List<String> = marks.list()!!.filter { it.startsWith("ran-") }.sorted()

    @Test
    fun plainSettingsStayAndTheRestIsLeftOut() {
        val dir = tmp.newFolder("p")
        write(
            dir, ".git/config",
            """
            [core]
            	repositoryformatversion = 0
            	fileMode = false ; as on Windows
            	bare = false
            	fsmonitor = tool
            	hooksPath = hooks
            	sshCommand = "ssh -v"
            [Remote "origin"]
            	url = https://example.com/a.git
            	fetch = +refs/heads/*:refs/remotes/origin/*
            	uploadpack = tool
            [remote "other"]
            	url = ext::tool
            [branch "feature/\"x\""]
            	remote = origin
            	merge = refs/heads/x
            [include]
            	path = ../more
            [filter "f"]
            	clean = tool
            [user] name = "A # B"
            """.trimIndent(),
        )
        write(dir, ".git/hooks/post-commit", "tool")
        write(dir, ".git/info/exclude", "*.log\n")
        ImportedRepo.refresh(dir)
        assertEquals(
            listOf(
                Setting("core", null, "repositoryformatversion", "0"),
                Setting("core", null, "filemode", "false"),
                Setting("core", null, "bare", "false"),
                Setting("remote", "origin", "url", "https://example.com/a.git"),
                Setting("remote", "origin", "fetch", "+refs/heads/*:refs/remotes/origin/*"),
                Setting("branch", "feature/\"x\"", "remote", "origin"),
                Setting("branch", "feature/\"x\"", "merge", "refs/heads/x"),
                Setting("user", null, "name", "A # B"),
            ),
            ImportedRepo.parse(File(dir, ".git/config").readText()),
        )
        assertFalse(File(dir, ".git/hooks").exists())
        assertEquals("*.log\n", File(dir, ".git/info/exclude").readText())
    }

    @Test
    fun everyRepositoryInTheFolderIsCovered() {
        val dir = tmp.newFolder("p")
        val config = "[core]\n\tbare = false\n\tfsmonitor = tool\n"
        val fresh = "[core]\n\tbare = \"false\"\n"
        fun repo(path: String) {
            for (d in listOf("objects", "refs")) File(dir, "$path/$d").mkdirs()
            write(dir, "$path/HEAD", "ref: refs/heads/main\n")
            write(dir, "$path/config", config)
        }
        val repos = listOf(".git", "nested/.git", "upper/.GIT", ".git/modules/sub", "mirror", ".")
        repos.forEach(::repo)
        write(dir, "sub/.git", "gitdir: ../.git/modules/sub\n")
        // A worktree's folder, with its settings, and the repository it shares (which has no HEAD of its own).
        write(dir, "tree/HEAD", "ref: refs/heads/w\n")
        write(dir, "tree/commondir", "../shared\n")
        write(dir, "tree/config.worktree", config)
        File(dir, "shared/objects").mkdirs()
        write(dir, "shared/config", config)
        // An ordinary folder keeps its files.
        write(dir, "app/config", config)
        write(dir, "app/hooks/use.ts", "x")
        ImportedRepo.refresh(dir)
        for (r in repos + "shared") assertEquals(r, fresh, File(dir, "$r/config").readText())
        assertEquals(fresh, File(dir, "tree/config.worktree").readText())
        assertTrue(File(dir, "sub/.git").exists())
        assertTrue(File(dir, "tree/commondir").exists())
        assertEquals(config, File(dir, "app/config").readText())
        assertTrue(File(dir, "app/hooks/use.ts").exists())
    }

    @Test
    fun linksToRepositoriesThatDidNotComeAlongAreLeftOut() {
        val other = tmp.newFolder("other")
        for (d in listOf("objects", "refs")) File(other, d).mkdirs()
        write(other, "HEAD", "ref: refs/heads/main\n")
        write(other, "config", "[user]\n\tname = O\n")
        val dir = tmp.newFolder("p")
        write(dir, "a/.git", "gitdir: ${other.path}\n")
        write(dir, "b/.git", "gitdir: ../../other\n")
        write(dir, "c/.git", "gitdir: missing\n")
        write(dir, "tree/HEAD", "ref: refs/heads/w\n")
        write(dir, "tree/commondir", other.path)
        ImportedRepo.refresh(dir)
        for (name in listOf("a/.git", "b/.git", "c/.git", "tree/commondir")) assertFalse(name, File(dir, name).exists())
        assertEquals("[user]\n\tname = O\n", File(other, "config").readText())
    }

    @Test
    fun configFilesAreReadAsGitReadsThem() {
        val text = "\uFEFF[a]x=1\n[B.Sub] y\n[c \"S \\\\ t\"]\r\n z = a  b \\\n c \"  d \" ; note\r\n# note\n w = \"\\t\\\"\"\n"
        val settings = listOf(
            Setting("a", null, "x", "1"),
            Setting("b", "sub", "y", null),
            Setting("c", "S \\ t", "z", "a  b  c   d "),
            Setting("c", "S \\ t", "w", "\t\""),
        )
        assertEquals(settings, ImportedRepo.parse(text))
        assertEquals(settings.take(3), ImportedRepo.parse(ImportedRepo.format(settings)))
        assertEquals(listOf(Setting("a", null, "x", "1")), ImportedRepo.parse("[a]\nx = 1\n= broken\ny = 2\n"))
    }

    @Test
    fun anImportedProjectKeepsItsHistory() = runBlocking {
        val source = project("source")
        git(source, "remote", "add", "origin", "https://example.com/a.git")
        val marks = tmp.newFolder("marks")
        addPrograms(source, marks)
        marks.listFiles()!!.forEach { it.delete() }
        val zip = ByteArrayOutputStream()
        ZipTransfer.zip(source, zip, prefix = "source")
        val dir = tmp.newFolder("project")
        ZipTransfer.unzip(ByteArrayInputStream(zip.toByteArray()), dir)
        assertEquals("source", ZipTransfer.hoistSingleFolder(dir))
        ImportedRepo.refresh(dir)

        // Plain git too, not only the app's calls.
        write(dir, "a.txt", "one\ntwo\n")
        git(dir, "status")
        git(dir, "diff")
        val repo = appRepo(dir)
        assertEquals(listOf("First"), repo.log().map { it.subject })
        assertEquals("https://example.com/a.git", repo.remoteUrl())
        repo.stage(listOf("a.txt"))
        repo.commit("Second")
        assertTrue(repo.status().clean)
        assertEquals(2, repo.log().size)
        assertEquals(emptyList<String>(), ran(marks))
    }

    @Test
    fun aZipWithOnlyTheHistoryKeepsItsFolder() {
        val dir = tmp.newFolder("p")
        write(dir, ".git/HEAD", "ref: refs/heads/main\n")
        assertNull(ZipTransfer.hoistSingleFolder(dir))
        assertTrue(File(dir, ".git/HEAD").isFile)
        assertEquals("git", ZipTransfer.fileName(".git"))
        assertEquals(".gitignore", ZipTransfer.fileName(".gitignore"))
        assertEquals("file", ZipTransfer.fileName(null))
    }

    @Test
    fun theAppsGitCallsUseGitsOwnBehaviour() = runBlocking {
        val origin = project("origin")
        val dir = project("work")
        val marks = tmp.newFolder("marks")
        git(dir, "remote", "add", "origin", origin.path)
        addPrograms(dir, marks)
        marks.listFiles()!!.forEach { it.delete() }
        write(dir, "a.txt", "one\ntwo\n")
        val repo = appRepo(dir)
        val entry = repo.status().entries.single()
        assertEquals(1, repo.diff(entry, staged = false)!!.added)
        repo.diffStats()
        repo.stage(listOf("a.txt"))
        val hash = repo.commit("Second")
        assertEquals("Second", repo.show(git(dir, "rev-parse", hash).trim()).first!!.subject)
        repo.createBranch("next")
        repo.fetch {}
        assertTrue(repo.branches().any { it.name == "origin/main" })
        assertEquals(emptyList<String>(), ran(marks))
    }

    @Test
    fun nestedRepositoriesCountByTheirCommit() = runBlocking {
        val dir = project("outer")
        val sub = File(dir, "sub")
        project("inner").copyRecursively(sub)
        val repo = appRepo(dir)
        repo.stage(listOf("sub/"))
        repo.commit("Add sub")
        val marks = tmp.newFolder("marks")
        addPrograms(sub, marks)
        write(sub, "a.txt", "changed\n")
        git(sub, "-c", "core.fsmonitor=false", "commit", "-q", "--allow-empty", "-m", "Next")
        marks.listFiles()!!.forEach { it.delete() }
        assertEquals(listOf("sub"), repo.status().entries.map { it.path })
        repo.stage(listOf("sub"))
        repo.commit("Move sub")
        assertTrue(repo.status().clean)

        // Checkpoints leave a nested repository to itself as well.
        val shadow = ShadowRepo(Git(hostGit!!.path, { env() }, File(tmp.root, "shadow.git"), dir))
        shadow.snapshot("1")
        write(sub, "a.txt", "again\n")
        write(dir, "b.txt", "new\n")
        val tree = shadow.tree(shadow.snapshot("2").commit)
        assertEquals(setOf(".gitattributes", "a.txt", "b.txt"), tree.keys)
        assertEquals(emptyList<String>(), ran(marks))
    }

    @Test
    fun aProjectsSettingsAreReplacedOnlyWhereTheyNameAProgram() {
        fun listing(vararg entries: Pair<String, String>) = entries.joinToString("") { (scope, s) -> "$scope\u0000$s\u0000" }
        val none = GitSettings.forProject(listing("local" to "core.bare\nfalse", "global" to "filter.lfs.clean\ngit-lfs clean", "global" to "credential.helper\nstore"))
        assertEquals(emptyList<String>(), none.options)
        assertEquals(emptyList<String>(), none.flags("fetch"))

        val github = "credential.https://github.com.helper"
        val some = GitSettings.forProject(
            listing(
                "global" to "credential.helper\nstore",
                "local" to "credential.helper\ntool",
                "worktree" to "core.sshcommand\ntool",
                "local" to "remote.origin.receivepack\ntool",
                "command" to "$github\n",
                "command" to "$github\n${GitCredentials.HELPER}",
            ),
        )
        assertEquals(
            listOf("core.sshcommand=ssh", "credential.helper=", "credential.helper=store", "$github=", "$github=${GitCredentials.HELPER}").flatMap { listOf("-c", it) },
            some.options,
        )
        assertEquals(listOf("--receive-pack=git-receive-pack"), some.flags("push"))
        assertThrows(GitException::class.java) { GitSettings.forProject(listing("local" to "filter.a=b.clean\ntool")) }
        assertThrows(GitException::class.java) { GitSettings.forProject("local\u0000core.bare\nfal") }
    }
}
