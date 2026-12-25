import { narration } from './output.js'
import { writeWave } from './wave.js'
import { draft, finishDraft, forgetTimeline } from './store.js'

// Keep in sync with src/pdf/stitch.rs. Only consider the two fragments at
// a physical page turn, after layout has removed running heads and folios.
const compounds = new Set(('all best blue cost cross decision double e first full half high ice long low mid multi non ' +
  'open part real self short single so time twenty two user well world').split(' '))
function stitch(left, right) {
  if (!/[\p{L}\p{N},‐‑\u00ad-]$/u.test(left) || !/\p{Ll}/u.test(left) || !/^\p{Ll}/u.test(right)) return
  const words = left.split(/\s+/)
  if (/^(Chapter|Section|Part|Appendix)$/.test(words[0]) ||
    words.length > 1 && !words.slice(1).some(word => /^\p{Ll}/u.test(word))) return
  const first = right.split(/\s+/, 1)[0]
  if (/^(?:chapter|section|appendix|part|(?:[a-z]|[ivxlcdm]+)[.)])$/.test(first) && !right.startsWith('part of ')) return
  if (!/[‐‑\u00ad-]$/.test(left)) return left + ' ' + right
  const stem = words.at(-1).slice(0, -1)
  if (!/\p{L}$/u.test(stem)) return
  const compound = /[‐‑-]/.test(stem + first) || compounds.has(stem.toLowerCase()) ||
    /^(based|free|friendly|known|like|proof|related|wide)\P{L}*$/u.test(first)
  const keep = left.endsWith('‑') || !left.endsWith('\u00ad') && compound
  return (keep ? left : left.slice(0, -1)) + right
}

// Playback and export use the same passage positions, even across blank scans.
export function* bookPassages(entries, lang, skipEmpty, start = 0, pdf = false) {
  let next = start
  while (next < entries.length) {
    if (!entries[next].text) {
      if (!skipEmpty) throw Error('A page has no text. Run OCR first or confirm skipping it.')
      next++
      continue
    }
    let pending
    for (const group of narration(entries, next, lang)) {
      const section = entries[group.position].section
      const passage = { ...group, section }
      next = group.end + 1
      if (pending) {
        const text = stitch(pending.text, group.text)
        if (text) {
          const speech = { text, ratio: pending.text.length / (pending.text.length + group.text.length) }
          yield { ...pending, speech, part: 0 }
          yield { ...passage, speech, part: 1 }
          pending = undefined
          continue
        }
        yield pending
        pending = undefined
      }
      if (pdf && entries[next]?.section === section + 1 && entries[next].text) pending = passage
      else yield passage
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
