// Modellen kører her, i baggrunden, så siden ikke fryser, mens der lyttes.
importScripts('ort/ort.wasm.min.js', 'core.js?v=12');
let sess = null;
const run = async (mel, T) => {
  const o = await sess.run({ mel: new ort.Tensor('float32', mel, [1, 80, T]), riwaya: new ort.Tensor('int64', BigInt64Array.from([0n]), [1]) });
  return { lp: o.logprobs.data, F: o.logprobs.dims[1] };
};
onmessage = async e => {
  const m = e.data;
  try {
    if (m.type === 'init') {
      Object.assign(ort.env.wasm, { numThreads: 1, wasmPaths: m.paths, wasmBinary: m.wasm });
      sess = await ort.InferenceSession.create(new Uint8Array(m.buf), { executionProviders: ['wasm'] });
      postMessage({ id: m.id });
    } else if (m.type === 'hear') {
      postMessage({ id: m.id, h: await Tajwid.hear(m.audio, run) });
    }
  } catch (err) { postMessage({ id: m.id, err: String(err && err.message || err) }); }
};
