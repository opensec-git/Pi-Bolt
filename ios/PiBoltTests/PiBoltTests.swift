import Foundation
@testable import PiBolt
import PiBoltProtocol
import Security
import Testing

@MainActor
struct HostStoreTests {
    private func tempFile() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("hosts-\(UUID().uuidString).json")
    }

    @Test func keepsHostsAcrossLaunchesMostRecentFirst() {
        let file = tempFile()
        let store = HostStore(file: file)
        store.upsert(PairedHost(id: "a", name: "studio", endpoints: ["ws://192.168.1.2:48123/rc"]))
        store.upsert(PairedHost(id: "b", name: "laptop", endpoints: ["wss://x.trycloudflare.com/rc"]))
        store.update("a") { $0.service = true }
        store.upsert(store.get("a")!)
        let reopened = HostStore(file: file)
        #expect(reopened.hosts.map(\.id) == ["a", "b"])
        #expect(reopened.get("a")?.service == true)
        reopened.remove("a")
        #expect(HostStore(file: file).hosts.map(\.id) == ["b"])
    }

    /// A list the phone cannot write: its folder takes no new files.
    @Test func aChangeThatIsNotSavedIsNotMade() throws {
        let identity = DeviceIdentity(service: "test", keychain: FakeKeychain().calls)
        let app = testModel(identity: identity)
        let host = PairedHost(id: "a", name: "studio", endpoints: ["ws://192.168.1.2:48123/rc"])
        #expect(app.hosts.upsert(host))
        let key = try identity.keyPair()
        let folder = app.hosts.file.deletingLastPathComponent().path
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: folder)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: folder) }

        app.forget(host)
        #expect(app.hosts.hosts == [host])
        #expect(app.toast?.kind == .error)
        app.toast = nil
        app.resetDeviceKey()
        #expect(app.hosts.hosts == [host])
        #expect(app.toast?.kind == .error)
        #expect(try identity.keyPair() == key)
        #expect(!app.hosts.upsert(PairedHost(id: "b", name: "laptop", endpoints: [])))
        #expect(!app.hosts.update("a") { $0.service = true })
        #expect(app.hosts.hosts == [host])

        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: folder)
        app.forget(host)
        #expect(app.hosts.hosts.isEmpty)
        #expect(HostStore(file: app.hosts.file).hosts.isEmpty)
    }

    @Test func connectionsNameHowThePhoneReachesTheComputer() {
        let host = PairedHost(id: "a", name: "m", endpoints: ["wss://t.trycloudflare.com/rc", "ws://100.101.1.2:48123/rc", "ws://192.168.1.2:48123/rc", "ws://10.0.0.2:48123/rc"])
        #expect(host.connections == ["LAN", "Tailscale", "Tunnel"])
        #expect(!PairedHost.isTailscale("100.10.0.1"))
    }
}

@MainActor
struct PairingLinkTests {
    private func model() -> AppModel { testModel() }

    private func link(expiresAt: Int64) -> String {
        PairingPayload(version: 1, hostName: "studio", hostKey: KeyPair.generate().publicKey, secret: Data(repeating: 7, count: 32), endpoints: ["ws://127.0.0.1:1/rc"], expiresAt: expiresAt).encode()
    }

    @Test func aValidLinkWaitsForConfirmation() {
        let app = model()
        app.receive(link: link(expiresAt: Int64(Date().timeIntervalSince1970) + 600))
        #expect(app.pendingLink?.hostName == "studio")
        #expect(app.toast == nil)
    }

    @Test func anExpiredCodeFromAnUnknownComputerIsExplained() {
        let app = model()
        app.receive(link: link(expiresAt: 0))
        #expect(app.pendingLink == nil)
        #expect(app.toast?.text.contains("expired") == true)
        app.receive(link: "https://example.com")
        #expect(app.toast?.text == "Not a Pi-Bolt pairing code")
    }

    @Test func theDeviceKeyIsStableUntilReset() throws {
        // The real Keychain: a second instance reads what the first one saved.
        let service = "in.opensec.pibolt.ios.tests.\(UUID().uuidString)"
        defer { SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service] as CFDictionary) }
        let identity = DeviceIdentity(service: service)
        let first = try identity.keyPair()
        #expect(try identity.keyPair() == first)
        #expect(try DeviceIdentity(service: service).keyPair() == first)
        try identity.reset()
        let second = try identity.keyPair()
        #expect(second != first)
        #expect(try DeviceIdentity(service: service).keyPair() == second)
    }
}

/// A Keychain with one item, in memory, whose calls can be made to fail.
private final class FakeKeychain: @unchecked Sendable {
    var item: Data?
    var copyStatus = errSecSuccess
    var addStatus = errSecSuccess
    var updateStatus = errSecSuccess

    var calls: KeychainCalls {
        KeychainCalls(
            copy: { [self] _, result in
                guard copyStatus == errSecSuccess else { return copyStatus }
                guard let item else { return errSecItemNotFound }
                result?.pointee = item as CFData
                return errSecSuccess
            },
            add: { [self] in
                guard addStatus == errSecSuccess else { return addStatus }
                guard item == nil else { return errSecDuplicateItem }
                item = ($0 as NSDictionary)[kSecValueData] as? Data
                return errSecSuccess
            },
            update: { [self] _, values in
                guard updateStatus == errSecSuccess else { return updateStatus }
                guard item != nil else { return errSecItemNotFound }
                item = (values as NSDictionary)[kSecValueData] as? Data
                return errSecSuccess
            }
        )
    }
}

struct DeviceIdentityTests {
    private let keychain = FakeKeychain()

    private func identity() -> DeviceIdentity { DeviceIdentity(service: "test", keychain: keychain.calls) }

    @Test func aKeyThatIsNotSavedIsNotUsed() throws {
        keychain.addStatus = errSecNotAvailable
        let identity = identity()
        #expect(throws: DeviceKeyError.notSaved(errSecNotAvailable)) { try identity.keyPair() }
        #expect(identity.keyId == nil)
        #expect(keychain.item == nil)
        keychain.addStatus = errSecSuccess
        let saved = try identity.keyPair()
        #expect(keychain.item == saved.privateKey)
    }

    @Test func aKeyThatCannotBeReadStays() throws {
        let first = try identity().keyPair()
        keychain.copyStatus = errSecInteractionNotAllowed
        let locked = identity()
        #expect(throws: DeviceKeyError.unreadable(errSecInteractionNotAllowed)) { try locked.keyPair() }
        #expect(keychain.item == first.privateKey)
        // Unlocked: the same instance reads it.
        keychain.copyStatus = errSecSuccess
        #expect(try locked.keyPair() == first)

        keychain.item = Data([1, 2, 3])
        #expect(throws: DeviceKeyError.unreadable(errSecDecode)) { try identity().keyPair() }
        #expect(keychain.item == Data([1, 2, 3]))
        let reset = identity()
        try reset.reset()
        #expect(try identity().keyPair() == reset.keyPair())
    }

    @Test func aResetThatFailsKeepsTheKeyBefore() throws {
        let identity = identity()
        let first = try identity.keyPair()
        keychain.updateStatus = errSecNotAvailable
        #expect(throws: DeviceKeyError.notSaved(errSecNotAvailable)) { try identity.reset() }
        #expect(try identity.keyPair() == first)
        #expect(keychain.item == first.privateKey)
        keychain.updateStatus = errSecSuccess
        try identity.reset()
        #expect(try identity.keyPair() != first)
    }

    @MainActor
    @Test func aResetThatFailsKeepsThePairedComputers() throws {
        let app = testModel(identity: identity())
        _ = try app.identity.keyPair()
        app.hosts.upsert(PairedHost(id: "a", name: "studio", endpoints: ["ws://192.168.1.2:48123/rc"]))
        keychain.updateStatus = errSecNotAvailable
        app.resetDeviceKey()
        #expect(app.hosts.get("a") != nil)
        #expect(app.toast?.kind == .error)
        keychain.updateStatus = errSecSuccess
        app.resetDeviceKey()
        #expect(app.hosts.hosts.isEmpty)
    }
}

/// Timers the test ends by hand, also after they were cancelled (as one that was just about to fire).
private actor ManualTimers {
    private var sleeping: [CheckedContinuation<Void, Never>] = []
    var count: Int { sleeping.count }

    func sleep() async { await withCheckedContinuation { sleeping.append($0) } }
    func fire(_ index: Int) { sleeping[index].resume() }
}

@MainActor
struct RetryWaitTests {
    private func until(_ condition: () async -> Bool) async -> Bool {
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline {
            if await condition() { return true }
            try? await Task.sleep(nanoseconds: 5_000_000)
        }
        return await condition()
    }

    @Test func anEarlierTimerDoesNotEndALaterWait() async {
        let timers = ManualTimers()
        let wait = RetryWait(sleep: { _ in await timers.sleep() })
        var ended = 0
        let first = Task { await wait.wait(seconds: 30); ended += 1 }
        #expect(await until { await timers.count == 1 })
        wait.resume()
        await first.value
        #expect(ended == 1)

        let second = Task { await wait.wait(seconds: 30); ended += 1 }
        #expect(await until { await timers.count == 2 })
        await timers.fire(0)
        // Time for the first timer's task to run to its end.
        for _ in 0..<50 { await Task.yield() }
        try? await Task.sleep(nanoseconds: 50_000_000)
        #expect(ended == 1)
        await timers.fire(1)
        await second.value
        #expect(ended == 2)
    }
}

/// The whole app path against a real Pi-Bolt host: CI starts ios/fixtures/rc-host.ts on the Mac and hands its pairing
/// link to the Simulator as `PIBOLT_PAIRING_URI` (xcodebuild passes `TEST_RUNNER_PIBOLT_PAIRING_URI`). Skipped without it.
@MainActor
@Suite(.enabled(if: ProcessInfo.processInfo.environment["PIBOLT_PAIRING_URI"] != nil))
struct LiveSessionTests {
    private func waitUntil(_ timeout: TimeInterval = 20, _ condition: () -> Bool) async -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return true }
            try? await Task.sleep(nanoseconds: 50_000_000)
        }
        return condition()
    }

    @Test func pairsSendsAPromptAndShowsTheStreamedReply() async throws {
        let uri = try #require(ProcessInfo.processInfo.environment["PIBOLT_PAIRING_URI"])
        let app = testModel()
        app.receive(link: uri)
        let payload = try #require(app.pendingLink)
        let controller = app.pair(payload)
        #expect(await waitUntil(40) { controller.link.isConnected && controller.state.hello }, "\(controller.link)")
        // The computer is stored once the handshake proved its key.
        #expect(app.hosts.get(payload.hostKeyId)?.name == "fixture-host")
        #expect(controller.state.host?.service == true)

        controller.send("hello from the simulator")
        #expect(await waitUntil {
            !controller.state.isRunning && controller.state.items.contains { $0.assistantText?.text == "Echo: hello from the simulator. Some **bold** and `code`." }
        })

        controller.send("use the tool")
        #expect(await waitUntil { !controller.state.isRunning && controller.state.items.contains { $0.tool?.result == "HELLO" } })

        // A subagent run: its card's run, then its own conversation streamed while its screen is open
        // (`subagent_subscribe`, the fixture host's `Agent` tool runs a child session as the subagents extension does).
        #expect(controller.state.host?.streamsSubagents == true)
        controller.send("run a subagent")
        #expect(await waitUntil { !controller.state.subagents.isEmpty })
        let key = try #require(controller.state.subagents.values.first?.key)
        controller.watchSubagent(key, true)
        #expect(await waitUntil(30) {
            controller.state.subagents[key]?.transcript?.items.contains { $0.assistantText?.text == "Subagent found two files." } == true
        }, "\(String(describing: controller.state.subagents[key]))")
        #expect(await waitUntil { !controller.state.isRunning && controller.state.subagents[key]?.status == .done })
        let run = try #require(controller.state.subagents[key])
        #expect(run.type == "general-purpose")
        #expect(run.result == "Subagent found two files.")
        #expect(run.transcript?.items.contains { $0.tool?.name == "shout" && $0.tool?.status == .done } == true)
        controller.watchSubagent(key, false)

        // Review: the working tree of the session's folder (a git repository on the fixture host), read-only.
        #expect(controller.state.host?.review == true)
        let status = try RemoteGitStatus.from(await controller.request(ReviewRequest.status().type, ReviewRequest.status().fields))
        #expect(status.repo)
        #expect(status.entries.contains { $0.path == "README.md" && $0.worktree == "M" })
        let diffRequest = ReviewRequest.diff("README.md", staged: false)
        let diff = try RemoteDiff.from(await controller.request(diffRequest.type, diffRequest.fields))
        #expect(diff.diff.split(separator: "\n").contains { $0.hasPrefix("+") && !$0.hasPrefix("+++") })
        let secret = ReviewRequest.readFile(".env")
        let refused = await controller.request(secret.type, secret.fields)
        #expect(throws: ReviewError.self) { try RemoteFile.from(refused) }

        // Each session shown is in Recents.
        #expect(app.recents.sessions.first?.hostId == payload.hostKeyId)

        // Reopening the stored computer reconnects without the secret.
        app.closeSession()
        let again = app.open(try #require(app.hosts.get(payload.hostKeyId)))
        #expect(await waitUntil { again.link.isConnected && again.state.items.count >= 4 })
        app.closeSession()
    }
}

/// An app model on temporary files, posting no notifications.
@MainActor
func testModel(identity: DeviceIdentity? = nil) -> AppModel {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("pibolt-tests-\(UUID().uuidString)")
    return AppModel(
        identity: identity ?? DeviceIdentity(service: "in.opensec.pibolt.ios.tests.\(UUID().uuidString)"),
        hosts: HostStore(file: dir.appendingPathComponent("hosts.json")),
        recents: RecentStore(file: dir.appendingPathComponent("recents.json")),
        notifier: Notifier(center: nil),
        watchFile: dir.appendingPathComponent("watch.json")
    )
}

@MainActor
struct SessionControllerTests {
    private func hello(_ session: String, dialogs: String = "") -> SessionState {
        SessionReducer.fromHello(SessionReducer.parse(#"{"type":"remote_hello","host":{"name":"mac","service":true},"state":{"isStreaming":false,"sessionId":"\#(session)"},"messages":[],"dialogs":[\#(dialogs)],"commands":[]}"#))
    }

    private func controller(_ app: AppModel) -> SessionController {
        SessionController(app: app, hostId: "h", hostName: "mac", endpoints: [], pairSecret: nil)
    }

    @Test func theComposerStaysWithItsSession() {
        let app = testModel()
        let c = controller(app)
        // Typed before the first snapshot: it belongs to the session that shows.
        c.composers.current.text = "for a"
        c.mutate { _ in hello("a") }
        let a = c.composers.current
        #expect(a.text == "for a")
        a.attachments.restore([ImageAttachment(base64: "AAAA", mimeType: "image/png")])
        c.mutate { _ in hello("b") }
        #expect(c.composers.current.text == "")
        #expect(c.composers.current.attachments.images.isEmpty)
        c.composers.current.text = "for b"
        // A prompt of a that did not go out comes back while b shows: to a.
        a.giveBack("lost", images: [ImageAttachment(base64: "BBBB", mimeType: "image/png")])
        #expect(c.composers.current.text == "for b")
        #expect(c.composers.current.attachments.images.isEmpty)
        c.mutate { _ in hello("a") }
        #expect(c.composers.current.text == "lost\n\nfor a")
        #expect(c.composers.current.attachments.ready.map(\.base64) == ["AAAA", "BBBB"])
    }

    @Test func anImageStillLoadingLandsInTheSessionItWasPickedFor() async throws {
        let app = testModel()
        let c = controller(app)
        c.mutate { _ in hello("a") }
        let picked = c.composers.current.attachments
        // Not an image: its encoding fails after the switch, and only the composer it was added to says so.
        picked.add(Data([1, 2, 3]))
        #expect(picked.encoding)
        c.mutate { _ in hello("b") }
        let deadline = Date().addingTimeInterval(10)
        while picked.encoding, Date() < deadline { await Task.yield() }
        #expect(picked.error != nil)
        #expect(c.composers.current.attachments.error == nil)
        #expect(c.composers.current.attachments.images.isEmpty)
    }

    @Test func anAnswerThatIsNotSentKeepsTheDialog() throws {
        let app = testModel()
        let c = controller(app)
        c.mutate { _ in hello("a", dialogs: #"{"type":"extension_ui_request","id":"d1","method":"input","title":"Name?"}"#) }
        let dialog = try #require(c.state.dialogs.first)
        #expect(!c.answer(dialog, value: "typed"))
        #expect(!c.answer(dialog, confirmed: true))
        #expect(!c.cancel(dialog))
        #expect(c.state.dialogs == [dialog])
        c.close(dialog)
        #expect(c.state.dialogs.isEmpty)
    }

    @Test func theSessionsListLoadsOnceTheComputerCanAnswer() {
        // Opened before the first snapshot, then the snapshot; a dropped connection asks again when it is back.
        #expect(!SessionsSheet.canLoad(SessionState(), connected: true))
        #expect(SessionsSheet.canLoad(hello("a"), connected: true))
        #expect(!SessionsSheet.canLoad(hello("a"), connected: false))
    }
}

@MainActor
struct RecentStoreTests {
    @Test func keepsRecentsAcrossLaunchesAndForgetsAComputer() throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("recents-\(UUID().uuidString).json")
        let store = RecentStore(file: file)
        let entry = RecentSession(hostId: "a", hostName: "studio", sessionId: "s1", sessionFile: "/f.jsonl", title: "Fix it", cwd: "/w/app", updatedAt: Date(timeIntervalSince1970: 1_800_000_000), service: true)
        store.record(entry)
        store.record(RecentSession(hostId: "b", hostName: "laptop", sessionId: "s2", sessionFile: nil, title: "Other", cwd: "/w", updatedAt: Date(), service: false))
        #expect(RecentStore(file: file).sessions.map(\.sessionId) == ["s2", "s1"])
        #expect(RecentStore(file: file).sessions.last == entry)
        store.removeHost("b")
        #expect(RecentStore(file: file).sessions.map(\.sessionId) == ["s1"])
    }
}

/// The transcript's inline markdown on iOS itself (the package tests run on macOS, whose parser can differ): reply
/// links other than http, https and mailto are text (PR #274 review: a code span inside a link kept it live).
struct ReplyLinkTests {
    @Test(arguments: ["[`run`](shortcuts://run-shortcut?name=x)", "[**call**](tel:5551234)", "<pibolt://pair#eyJ2IjoxfQ>", "[go][r]\n\n[r]: sms:5551234"])
    func refusedSchemesAreNotLinks(payload: String) {
        #expect(inline(payload).runs.allSatisfy { $0.link == nil })
    }

    @Test func webLinksStay() {
        #expect(inline("[`docs`](https://example.com)").runs.contains { $0.link != nil })
    }
}
