const script = new URL('/sw.js', location.origin).href
let registration

// A rapid close and reopen can keep the old worker in control of the next
// navigation. Give a fully installed update a chance to take over on exit.
addEventListener('pagehide', event => {
  if (!event.persisted) registration?.waiting?.postMessage({ type: 'max-reader:leaving' })
})

function deadline(operation, ms, message) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error(message)), ms)
  })
  return Promise.race([operation, timeout]).finally(() => clearTimeout(timer))
}

async function controller() {
  const service = navigator.serviceWorker
  if (!service) throw Error('Offline lock requires service workers on HTTPS or localhost.')
  // On an offline reload, talk to the installed worker without fetching sw.js.
  if (service.controller?.scriptURL !== script) {
    registration = await service.register(script, { scope: '/', updateViaCache: 'none' })
    const worker = registration.installing || registration.waiting || registration.active
    if (!worker) throw Error('Could not install the offline app.')
    await new Promise((resolve, reject) => {
      function check() {
        if (worker.state === 'redundant') reject(Error('Could not save the app offline. Check your connection and browser storage.'))
        else if (service.controller?.scriptURL === script) resolve()
        else return
        worker.removeEventListener('statechange', check)
        service.removeEventListener('controllerchange', check)
      }
      worker.addEventListener('statechange', check)
      service.addEventListener('controllerchange', check)
      check()
    })
  }
  registration = await service.ready
  const { active } = registration
  if (active !== service.controller || active.scriptURL !== script) throw Error('Reload to enable the offline lock.')
  return active
}

async function request(locked) {
  const worker = await deadline(controller(), 90000, 'Offline setup timed out. Check your connection and reload.')
  const { port1, port2 } = new MessageChannel()
  try {
    const reply = new Promise((resolve, reject) => {
      port1.onmessage = ({ data }) => {
        if (data?.error) reject(Error(data.error))
        else if (worker !== navigator.serviceWorker.controller || typeof data?.locked !== 'boolean' ||
          (locked !== undefined && data.locked !== locked)) reject(Error('Could not verify the offline lock.'))
        else resolve(data.locked)
      }
      worker.postMessage({ type: 'max-reader:offline', locked }, [port2])
    })
    return await deadline(reply, 8000, 'Offline lock did not respond. Reload and try again.')
  } finally {
    port1.close()
  }
}

export async function setupOffline() {
  return request()
}

// A waiting worker has finished saving every asset. Reading and export can
// continue on this version until all reader tabs close.
export function onUpdateReady(notify) {
  const watch = () => {
    const worker = registration.installing || registration.waiting
    if (!worker) return
    const report = () => { if (worker.state === 'installed') notify() }
    worker.addEventListener('statechange', report)
    report()
  }
  registration.addEventListener('updatefound', watch)
  watch()
}

export async function setOffline(locked) {
  if (typeof locked !== 'boolean') throw Error('Choose true or false for the offline lock.')
  return request(locked)
}
