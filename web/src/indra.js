// Datalab Indra OCR v1.2.0, a04fa100e778192aa54d040a983983c6d3ee4ce5.
// The reader never fetches or persists these restricted weights.
import { digest } from './store.js'

const pins = {
  'meta.json': [212035, '8c28c6f0aeb81fa23b39ba4e5a89279a19755719fde5b948e0c8dacd71700115'],
  'rec.onnx': [5040846, 'f70335cbbe4162130a414d6c360857f05b6380d4f9af5d8980685508be7bb0f7'],
  'det.onnx': [389948, 'f2bd4cba23e9c328cf7ec824634e423e191a2c6aacbbf35c62bd79dd70f62f59'],
  'orient.onnx': [371802, '20eaf670f55a7cf9facfe1bdd6c7b8e40be75bbf4d48a3df43f66aa3bbd874fd']
}

export async function verifyIndra(files) {
  if (files.length !== Object.keys(pins).length) throw Error('Select all four Indra OCR v1.2.0 files together.')
  const verified = {}
  for (const [name, [size, hash]] of Object.entries(pins)) {
    const file = files.find(item => item.name === name)
    if (!file || file.size !== size) throw Error(`Missing or wrong size: ${name}.`)
    const bytes = await file.arrayBuffer()
    if (await digest(bytes) !== hash) throw Error(`Indra OCR hash mismatch: ${name}.`)
    verified[name] = bytes
  }
  return verified
}
