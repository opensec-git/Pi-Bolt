import Observation
import PiBoltProtocol

/// What one session's composer holds: the text not sent yet and its images. An image still loading lands here
/// whichever session is shown by then.
@MainActor
@Observable
final class ComposerDraft {
    var text = ""
    let attachments = Attachments()

    /// A prompt that did not go out, or a cleared queue: before what was typed since.
    func giveBack(_ returned: String, images: [ImageAttachment] = []) {
        if !returned.isEmpty { text = text.isEmpty ? returned : returned + "\n\n" + text }
        attachments.restore(images)
    }
}

/// The composer of every session shown on one connection: a draft stays with its session and is back when that
/// session is.
@MainActor
@Observable
final class ComposerDrafts {
    private(set) var current = ComposerDraft()
    @ObservationIgnored private var sessionId: String?
    @ObservationIgnored private var kept: [String: ComposerDraft] = [:]

    /// `id` is the session shown now. What was typed before the first one was known belongs to it.
    func show(_ id: String?) {
        guard let id, id != sessionId else { return }
        if sessionId != nil { current = kept[id] ?? ComposerDraft() }
        kept[id] = current
        sessionId = id
    }
}
