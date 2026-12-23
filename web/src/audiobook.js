import { narration } from './output.js'
import { writeWave } from './wave.js'
import { draft, finishDraft, forgetTimeline } from './store.js'

// Normal playback stops at a blank scan. Book export may cross one only after
// the user has seen the affected pages and explicitly allowed skipping them.
export function* bookPassages(entries, lang, skipEmpty) {
  let next = 0
  while (next < entries.length) {
    if (!entries[next].text) {
      if (!skipEmpty) throw Error('A page has no text. Run OCR first or confirm skipping it.')
      next++
      continue
    }
    for (const group of narration(entries, next, lang)) {
      yield { ...group, section: entries[group.position].section }
      next = group.end + 1
    }
  }
}

async function directory(create) {
  if (!navigator.storage?.getDirectory) throw Error('This browser does not support local audiobook storage.')
  const root = await navigator.storage.getDirectory()
  return root.getDirectoryHandle('max-reader-audio', { create })
}

export async function savedAudio(id) {
  try {
    const dir = await directory(false)
    const file = await (await dir.getFileHandle(`${id}.wav`)).getFile()
    // A cancelled first write can leave a zero-byte file, never a usable WAV.
    return file.size > 44 ? file : null
  } catch (error) {
    if (error.name === 'NotFoundError') return null
    throw error
  }
}

// Never replace a different export made in another tab since the user checked.
async function change(id, previous, action) {
  const run = async lock => {
    if (!lock) throw Error('This audiobook is being updated in another tab.')
    const file = await savedAudio(id)
    if (file?.lastModified !== previous?.lastModified || file?.size !== previous?.size) {
      throw Error('The saved audiobook changed. Reopen Export to refresh it.')
    }
    return action(await directory(true), `${id}.wav`)
  }
  return navigator.locks ? navigator.locks.request(`max-reader-audio:${id}`, { ifAvailable: true }, run) : run(true)
}

export function removeAudio(id, previous) {
  return change(id, previous, async (dir, name) => {
    await dir.removeEntry(name)
    await forgetTimeline(id)
  })
}

export function discardDraft(id, previous, token) {
  return change(id, previous, async () => {
    if ((await draft(id))?.token !== token) throw Error('Draft changed. Reopen Export to refresh it.')
    await finishDraft(id)
  })
}

export function saveAudio(id, previous, engine, passages, signal, progress, options) {
  return change(id, previous, async (dir, name) => {
    signal.throwIfAborted()
    const handle = await dir.getFileHandle(name, { create: true })
    if (options) {
      const { renderBook } = await import('./render-book.js')
      return renderBook(id, handle, engine, passages, signal, progress, options)
    }
    // createWritable stages changes. Only a successful close replaces the file.
    const sink = await handle.createWritable()
    await writeWave(sink, engine, passages, signal, progress)
    return handle.getFile()
  })
}
