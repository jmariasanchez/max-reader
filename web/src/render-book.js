import { draft, checkpoint, chunk, finishDraft } from './store.js'
import { writeWave, header } from './wave.js'

// Only the current batch is in memory. Each transaction commits both the PCM
// and its cursor, so an interrupted tab can never skip a partially written line.
export async function renderBook(id, handle, engine, passages, signal, report, options) {
  const { key, revision, label } = options
  const state = await draft(id) || { key, revision, label, parts: 0, samples: 0, count: 0, token: crypto.randomUUID() }
  if (!key || state.key !== key || state.revision !== revision) {
    throw Error('This draft uses a different voice or text. Restore the settings or discard the draft.')
  }
  const iterator = passages[Symbol.iterator]()
  for (let i = 0; i < state.count; i++) {
    const row = iterator.next().value
    if (!row || (i === state.count - 1 && row.position !== state.position)) throw Error('Draft passage order changed.')
  }
  while (true) {
    signal.throwIfAborted()
    const batch = []
    // Checkpoint only complete utterances so resume never regenerates half a join.
    while (batch.length < 8 || batch.at(-1).part === 0) {
      const item = iterator.next()
      if (item.done) break
      batch.push(item.value)
    }
    if (!batch.length) break
    const blocks = [], cues = []
    let index = 0
    const sink = {
      write(bytes) { if (index++) blocks.push(bytes.slice()) },
      seek() { index = 0 }, // Exclude both temporary headers.
      close() {},
      abort() { blocks.length = 0 }
    }
    let last = 0
    const progress = ({ position, section, samples }) => {
      if (samples <= last) return
      last = samples
      report?.({ position, section, samples: state.samples + samples })
    }
    const { samples } = await writeWave(sink, engine, batch, signal, progress, (cue, total) => {
      cues.push({ ...cue, start: cue.start + state.samples })
      // Cached passages can finish faster than the writer's chunk timer.
      progress({ ...cue, samples: total })
    })
    signal.throwIfAborted()
    state.samples += samples
    header(state.samples) // enforce RIFF limit before committing this batch
    state.count += batch.length
    state.position = batch.at(-1).position
    state.parts++
    await checkpoint(id, state, { blocks, cues, token: state.token })
  }
  if (!state.samples) throw Error('No audio to export.')
  signal.throwIfAborted()
  const sink = await handle.createWritable(), cues = []
  let written = 0
  try {
    await sink.write(header(state.samples))
    for (let i = 0; i < state.parts; i++) {
      const part = await chunk(id, i)
      if (part?.token !== state.token) throw Error('Incomplete audiobook draft. Discard it and start again.')
      cues.push(...part.cues)
      for (const bytes of part.blocks) {
        signal.throwIfAborted()
        await sink.write(bytes)
        written += bytes.byteLength
      }
      report?.({ samples: state.samples, section: cues.at(-1).section, assembled: written / (state.samples * 2) })
    }
    signal.throwIfAborted()
    if (written !== state.samples * 2 || cues.length !== state.count) throw Error('Draft audio length mismatch.')
    await sink.close()
  } catch (error) {
    await sink.abort().catch(() => {})
    throw error
  }
  const file = await handle.getFile()
  if (file.size !== written + 44) throw Error('Saved WAV length mismatch. The draft is still available.')
  await finishDraft(id, { key, revision, label, cues, size: file.size, modified: file.lastModified })
  return file
}
