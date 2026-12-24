import Foundation
import PiBoltProtocol

/// A computer this phone paired with. `id` is the host's public key (base64url).
struct PairedHost: Codable, Equatable, Identifiable {
    var id: String
    var name: String
    var endpoints: [String]
    var version: String = ""
    var cwd: String = ""
    var lastConnectedAt: Date?
    var pairedAt: Date = Date()
    /// The last connection reached the computer's background service (`host.service`).
    var service: Bool = false

    /// How this phone reaches it: "LAN", "Tailscale", "Tunnel", in that order, each once.
    var connections: [String] {
        var out: [String] = []
        for endpoint in endpoints {
            let label: String
            if endpoint.hasPrefix("wss://") {
                label = "Tunnel"
            } else if let host = URLComponents(string: endpoint)?.host, PairedHost.isTailscale(host) {
                label = "Tailscale"
            } else {
                label = "LAN"
            }
            if !out.contains(label) { out.append(label) }
        }
        return out.sorted { ["LAN", "Tailscale", "Tunnel"].firstIndex(of: $0)! < ["LAN", "Tailscale", "Tunnel"].firstIndex(of: $1)! }
    }

    /// 100.64.0.0/10, Tailscale's address range.
    static func isTailscale(_ host: String) -> Bool {
        let parts = host.split(separator: ".").compactMap { Int($0) }
        return parts.count == 4 && parts[0] == 100 && (64 ... 127).contains(parts[1])
    }
}

/// Paired computers in a small JSON file, most recently used first.
///
/// A change is saved first and shown after, so what the user sees is what the next launch reads. Each one says whether
/// it was saved; one that was not leaves everything as it was.
@MainActor
final class HostStore: ObservableObject {
    @Published private(set) var hosts: [PairedHost] = []
    let file: URL

    /// Why a change was not made, for the user.
    static let notSaved = "the phone could not save it. Its storage may be full."

    init(file: URL = HostStore.defaultFile) {
        self.file = file
        if let data = try? Data(contentsOf: file), let decoded = try? JSONDecoder.iso.decode([PairedHost].self, from: data) {
            hosts = decoded
        }
    }

    nonisolated static var defaultFile: URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return dir.appendingPathComponent("hosts.json")
    }

    func get(_ id: String) -> PairedHost? { hosts.first { $0.id == id } }

    /// Insert or replace, and move to the front.
    @discardableResult
    func upsert(_ host: PairedHost) -> Bool {
        save([host] + hosts.filter { $0.id != host.id })
    }

    @discardableResult
    func update(_ id: String, _ change: (inout PairedHost) -> Void) -> Bool {
        guard let index = hosts.firstIndex(where: { $0.id == id }) else { return true }
        var next = hosts
        change(&next[index])
        return save(next)
    }

    @discardableResult
    func remove(_ id: String) -> Bool {
        save(hosts.filter { $0.id != id })
    }

    /// Every computer at once: none (a new device key), or the ones before when that key could not be made.
    @discardableResult
    func replaceAll(_ next: [PairedHost]) -> Bool {
        save(next)
    }

    private func save(_ next: [PairedHost]) -> Bool {
        guard next != hosts else { return true }
        do {
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            let data = try JSONEncoder.iso.encode(next)
            try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        } catch {
            return false
        }
        hosts = next
        return true
    }
}

extension JSONEncoder {
    static var iso: JSONEncoder {
        let e = JSONEncoder()
        e.dateEncodingStrategy = .iso8601
        return e
    }
}

extension JSONDecoder {
    static var iso: JSONDecoder {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .iso8601
        return d
    }
}
