import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

// Fixed, versioned downloads only. The browser never needs to contact a model host.
const cdn = 'https://cdn.jsdelivr.net/npm/';
const model = 'https://huggingface.co/Xenova/whisper-base/resolve/64da57285918e20ea79ea5c88eed7197933abaa8/';
const runtime = {
  'onnx/model.onnx': 'https://huggingface.co/onnx-community/silero-vad/resolve/e71cae966052b992a7eca6b17738916ce0eca4ec/onnx/model.onnx',
  'transformers.min.js': cdn + '@huggingface/transformers@3.8.1/dist/transformers.min.js',
  'ort.wasm': cdn + 'onnxruntime-web@1.22.0-dev.20250409-89f8206ba4/dist/ort-wasm-simd-threaded.jsep.wasm',
  'ort.mjs': cdn + 'onnxruntime-web@1.22.0-dev.20250409-89f8206ba4/dist/ort-wasm-simd-threaded.jsep.mjs',
};
const hashes = {
  'onnx/model.onnx': 'a4a068cd6cf1ea8355b84327595838ca748ec29a25bc91fc82e6c299ccdc5808',
  'transformers.min.js': 'aa5002b70e789798da263f5f99c62bd3e8fcd0c119258a493c40c180648365fa',
  'ort.wasm': 'c46655e8a94afc45338d4cb2b840475f88e5012d524509916e505079c00bfa39',
  'ort.mjs': '08fb86ec433c78bfb032c5d84a68b8e8e5a8d81268fa39e24314179a5767a5b9',
  'config.json': 'd1d347fdb422e6347c2f843a90d375aa67ea3f4b3e20d2c3075f9a9f6243685b',
  'generation_config.json': '3bba359e33fdd6dc1c10f71846a477d339b0242f462f70ea1dd73274caa38d05',
  'preprocessor_config.json': 'a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d',
  'tokenizer.json': '27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566',
  'tokenizer_config.json': '2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce',
  'onnx/encoder_model_quantized.onnx': '3e345e977b55620a37c0c2b2af0644e019afdfad562dcf71eb929bb7274285f9',
  'onnx/decoder_model_merged_quantized.onnx': 'a6beb6baabb66f00b6a686d828c95ffca6146d51900cbad0266cad38f64cf861',
};

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export function speechFiles(data, download = fetch) {
  const dir = path.join(data, '.whisper');
  const pending = new Map();
  async function load(name) {
    const file = path.join(dir, hashes[name]);
    const cached = await fs.readFile(file).catch(() => null);
    if (cached && digest(cached) === hashes[name]) return cached;
    const response = await download(runtime[name] ?? model + name, { signal: AbortSignal.timeout(120000) });
    if (!response.ok) throw new Error('Speech file unavailable');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (digest(bytes) !== hashes[name]) throw new Error('Invalid speech file');
    await fs.mkdir(dir, { recursive: true });
    const temp = file + '.' + randomUUID();
    await fs.writeFile(temp, bytes);
    await fs.rename(temp, file);
    return bytes;
  }
  return async function serveSpeech(res, name) {
    if (!Object.hasOwn(hashes, name)) return res.writeHead(404).end();
    if (!pending.has(name)) pending.set(name, load(name).finally(() => pending.delete(name)));
    try {
      const bytes = await pending.get(name);
      const type = name.endsWith('js') ? 'text/javascript' : name.endsWith('.wasm') ? 'application/wasm'
        : name.endsWith('.json') ? 'application/json' : 'application/octet-stream';
      res.writeHead(200, { 'content-type': type, 'content-length': bytes.length, 'cache-control': 'public, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin',
        'cross-origin-embedder-policy': 'require-corp' });
      res.end(bytes);
    } catch {
      res.writeHead(503).end('Speech model unavailable');
    }
  };
}
