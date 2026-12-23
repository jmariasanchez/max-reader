// Supply an already verified Apache-2.0 31m checkpoint directory only.
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
const files = new Map()
for (const [name, hash] of Object.entries({
  'config.json':'b5d0f88353638370d94035b7d73d7d6577c0554d78f8d7ecfd40490aae39ae85',
  'tokenizer.json':'691a00068fa7b989f2f3e5ae5daa2d1a5bb319f2d5360deafcfb19a8bb6e7936',
  'default-voice.safetensors':'dc537478eaadc1a5257fcda2e3501ab81e14c111a5d95a5838f350db2afd0f1a',
  'model.q4k.gguf':'b89e867e995b45835cbe30564fe360178fb39f1fe457c13e1e559c2e4260e4f3',
  'model.q8.gguf':'a7d9aad2cd6dc66473f24a08bc6d2939030ef4d751ef82349361fbef3272dbae'
})) {
  const bytes=readFileSync(process.argv[2]+'/'+name)
  if (createHash('sha256').update(bytes).digest('hex')!==hash) throw Error(name)
  files.set('/'+name,bytes)
}
let transferred
const server=createServer(({url},res)=>{
  if (files.has(url)) { transferred+=files.get(url).length; return res.end(files.get(url)) }
  if (/^\/[\w/-]+\.(js|wasm)$/.test(url)) {
    res.setHeader('Content-Type',url.endsWith('wasm')?'application/wasm':'application/javascript')
    return res.end(readFileSync('node_modules/phonon-tts'+url))
  }
  res.end('<title>Bench</title>')
})
await new Promise(r=>server.listen(0,'127.0.0.1',r))
for (const type of ['q8','q4k']) {
  const b=await chromium.launch({channel:'chrome'})
  const p=await b.newPage()
  await p.goto('http://127.0.0.1:'+server.address().port)
  const cdp=await b.newBrowserCDPSession()
  const ids=(await cdp.send('SystemInfo.getProcessInfo')).processInfo.filter(p=>p.type==='renderer').map(p=>p.id)
  const rss=()=>execFileSync('ps',['-o','rss=','-p',ids.join(',')],{encoding:'utf8'}).trim().split(/\s+/).reduce((a,n)=>a+Number(n),0)
  let baseline=rss(),peak=baseline
  const timer=setInterval(()=>peak=Math.max(peak,rss()),50)
  transferred=0
  try {
    const stats=await p.evaluate(async type=>{
      const {PhononTTS}=await import('/index.js')
      const start=performance.now()
      const t=await PhononTTS.load({threads:1,cache:false,lang:'en',model:{weights:{q8:`/model.${type}.gguf`},config:'/config.json',tokenizer:'/tokenizer.json',voices:{Reuben:'/default-voice.safetensors'}}})
      const ready=performance.now()
      let first,n=0,energy=0
      const speech=t.stream('At ten past midnight the ferry slipped its ropes and began the short journey across the sound. From the upper deck, Elena could see the windows of the town going dark, one by one.')
      for await (const chunk of speech) {
        first??=performance.now()
        for(const x of chunk) energy+=x*x
        n+=chunk.length
      }
      const gen=performance.now()-ready
      const rms=Math.sqrt(energy/n)
      if(!Number.isFinite(rms)||rms<.0001||t.sampleRate!==24000) throw Error('bad signal')
      const seconds=n/t.sampleRate
      t.dispose()
      return {load:ready-start,ttfa:first-ready,gen,seconds,rtf:gen/1000/seconds,rms}
    },type)
    console.log({type,chrome:b.version(),transferred,baseline,peak,...stats})
  } catch(e) { console.error(type,e.message);process.exitCode=1 }
  finally { clearInterval(timer);await b.close() }
}
server.close()
