package opensec.pibolt.app.ui.session

import kotlinx.coroutines.launch
import opensec.pibolt.app.PiBoltApp
import opensec.pibolt.app.session.SessionEffect
import opensec.pibolt.app.ui.session.features.Drafts

/** A prompt that did not go out, or a cleared queue, on its way back to the composer of the session it belongs to. */
object ComposerReturn {
    /** For a session no screen shows: the text joins its saved draft, the images wait in its memory. */
    fun keep(app: PiBoltApp, memoryKey: String, sessionId: String?, effect: SessionEffect.EditorText) {
        val drafts = Drafts(app)
        val key = Drafts.key(memoryKey, sessionId)
        drafts.put(key, effect.into(drafts.get(key)))
        images(app, SessionMemory.of(memoryKey, sessionId), effect)
    }

    /** What comes back besides the text: the prompt's "Sending" row goes from [memory], and its images return. */
    fun images(app: PiBoltApp, memory: SessionMemory, effect: SessionEffect.EditorText) {
        if (memory.pending.value?.text == effect.text) memory.pending.value = null
        val images = memory.images
        val places = images.restore(effect.images)
        app.appScope.launch {
            places.zip(effect.images).forEach { (id, image) -> images.fill(id, image, decodeThumb(image)) }
        }
    }
}
