// Reference measurements, made with the very same code the phone uses.
import { readFileSync, writeFileSync } from 'node:fs';
import { measure, compare } from '../site/quality.js';
const read = f => { const b = readFileSync(f); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
const refs = {};
for (let k = 0; k < 4; k++) for (const s of ['1.0', '1.3']) {
  const ref = refs[k + '@' + +s] = measure(read(`ref/fp32-${k}-${s}.f32`));
  for (const m of ['fp16', 'q8', 'u8']) console.log(m, k, s, JSON.stringify(compare(measure(read(`ref/${m}-${k}-${s}.f32`)), ref)));
}
writeFileSync(process.argv[2] + '/m/refs.json', JSON.stringify(refs));
