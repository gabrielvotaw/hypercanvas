// Parallelize inference where the browser can share memory between workers.
import { pipeline, env, PreTrainedModel, Tensor } from '/speech/v2/transformers.min.js';
import { speechRange } from './dictation.js';

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = '/speech/';
env.useBrowserCache = false; // versioned files already use the HTTP cache
const wasm = env.backends.onnx.wasm;
wasm.numThreads = self.crossOriginIsolated && !location.search
  ? Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) - 1)) : 1;
wasm.proxy = false;
wasm.wasmPaths = wasm.numThreads === 1 ? {} : { mjs: new URL('/speech/v2/ort.mjs', location.href).href };

let transcribe, detector;

// Silero takes 32 ms of 16 kHz audio plus the preceding 4 ms. Each preview is
// a fresh snapshot, so never carry recurrent state across requests.
async function voicedAudio(samples) {
  const sr = new Tensor('int64', BigInt64Array.of(16000n), []);
  let state = new Tensor('float32', new Float32Array(256), [2, 1, 128]);
  const frame = new Float32Array(576);
  const scores = [];
  for (let i = 0; i < samples.length; i += 512) {
    frame.fill(0);
    frame.set(samples.subarray(Math.max(0, i - 64), i + 512), i ? 0 : 64);
    const result = await detector({ input: new Tensor('float32', frame, [1, 576]), sr, state });
    scores.push(result.output.data[0]);
    state = result.stateN;
  }
  const range = speechRange(scores);
  return range && samples.subarray(range.start, range.end);
}

self.onmessage = async ({ data }) => {
  try {
    if (!transcribe) {
      const response = await fetch('/speech/v2/ort.wasm');
      if (!response.ok) throw new Error('Missing runtime');
      wasm.wasmBinary = await response.arrayBuffer();
      detector = await PreTrainedModel.from_pretrained('v2', {
        config: { model_type: 'custom' }, device: 'wasm', dtype: 'fp32',
      });
      transcribe = await pipeline('automatic-speech-recognition', 'v2', {
        device: 'wasm', dtype: 'q8',
      });
      postMessage({ ready: true });
      return;
    }
    // Bound decoding even if a short clip causes a repetition loop.
    const { vocabulary } = data;
    const samples = await voicedAudio(data.samples);
    if (!samples) return postMessage({ text: '' });
    const max_new_tokens = Math.ceil(samples.length / 16000 * 10) + 8;
    const { tokenizer, processor, model } = transcribe;
    const { input_features } = await processor(samples);
    const language = navigator.language.split('-')[0].toLowerCase();
    const lang = model.generation_config.lang_to_id?.[`<|${language}|>`] ? language : 'en';
    // Whisper treats text before startoftranscript as context. Keep it out of
    // the returned words and never rewrite ordinary phrases after decoding.
    const encode = text => tokenizer.encode(text, { add_special_tokens: false });
    const prefix = vocabulary ? encode(`<|startofprev|> ${vocabulary}.`).slice(0, 48) : [];
    const ids = prefix.concat(encode(`<|startoftranscript|><|${lang}|><|transcribe|><|notimestamps|>`));
    const output = await model.generate({ inputs: input_features, decoder_input_ids: ids, max_new_tokens });
    const text = tokenizer.decode(output[0].tolist().slice(ids.length), { skip_special_tokens: true });
    postMessage({ text: text.trim() });
  } catch (error) {
    console.error('Local dictation failed', error.message);
    postMessage({ failed: true });
  }
};
