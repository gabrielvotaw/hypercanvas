// Keep one warm model per tab. Terminating a busy worker also cancels its
// outstanding inference, so an old result can never land in another note.
let worker, idleTimer;
function unload() {
  clearTimeout(idleTimer);
  worker?.terminate();
  worker = null;
}

function releaseLater() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(unload, 300000);
}

function run(input, signal, single = false) {
  clearTimeout(idleTimer);
  worker ??= new Worker(single ? '/whisper.js?single' : '/whisper.js', { type: 'module' });
  return new Promise((resolve, reject) => {
    const cancel = () => finish(null);
    const timeout = setTimeout(cancel, 180000);
    function finish(result) {
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      if (!result || result.failed) {
        unload();
        reject(new Error('Whisper unavailable'));
      } else {
        resolve(result.text);
      }
    }
    signal.addEventListener('abort', cancel, { once: true });
    worker.onerror = worker.onmessageerror = cancel;
    worker.onmessage = e => finish(e.data);
    worker.postMessage(input, input ? [input.samples.buffer] : []);
  });
}

const words = text => text.match(/\p{L}[\p{L}\p{M}\p{N}'’-]*/gu) ?? [];

// A short replacement in dictated text is stronger evidence than capitalization.
export function corrections(before, after, dictated) {
  const a = words(before), b = words(after);
  let start = 0, end = 0;
  while (start < a.length && a[start] === b[start]) start++;
  while (end < Math.min(a.length, b.length) - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  const old = a.slice(start, a.length - end), replacement = b.slice(start, b.length - end);
  if (!old.length || old.length > 4 || replacement.length > 3) return [];
  if (!(' ' + words(dictated).join(' ') + ' ').includes(' ' + old.join(' ') + ' ')) return [];
  return replacement.filter(word => word.length >= 2 && word.length <= 32);
}

// A change of case inside a name gives us a reliable word boundary.
const compound = /^([A-Za-z][a-z]{2,})([A-Z][a-z]{2,})$/;

export function vocabularyHint(title, items, note, corrected = []) {
  const terms = new Map();
  function scan(text, weight, heading = false) {
    const seen = new Set();
    const tokens = words(text.slice(0, 4000).replace(/(?:https?:\/\/|www\.)\S+|\S+@\S+/gi, ' '));
    for (const [i, word] of tokens.entries()) {
      if (word.length < 2 || word.length > 32 || seen.has(word)) continue;
      seen.add(word);
      const distinctive = /[\p{Lu}\p{N}]/u.test(word.slice(1));
      const capital = /^\p{Lu}/u.test(word);
      const learned = corrected.includes(word);
      if (!distinctive && !capital && !learned && !heading) continue;
      const score = weight + (distinctive ? 6 : 0) + (learned ? 30 : 0)
        - (!heading && !i && tokens.length > 1 ? 4 : 0) - (heading ? i * 2 : 0);
      const term = terms.get(word) ?? { word, count: 0, score };
      term.count++;
      term.score = Math.max(score, term.score);
      terms.set(word, term);
    }
  }
  scan(title.split(/\s+[|–—-]\s+|:/)[0], 12, true);
  for (const saved of items.values()) {
    const item = saved.id === note.id ? note : saved;
    if (!item.text || item.mark === 'no') continue;
    const related = item.id && (item.id === note.re || item.id === note.id || item.id === note.in);
    const nearby = Math.hypot(item.x - note.x, item.y - note.y) < 700;
    const weight = related ? 10 : note.in && item.in === note.in ? 8 : nearby ? 7 : 0;
    scan(item.text, weight, item.type === 'section' || item.type === 'heading');
  }
  // Favor terms seen in multiple items. Never pass whole notes to the decoder.
  const ranked = [...terms.values()];
  for (const term of ranked) term.score += Math.min(20, (term.count - 1) * 10);
  ranked.sort((a, b) => b.score - a.score);
  const eligible = ranked.filter(t => t.score >= 6).map(t => t.word);
  // Leave room for distinctive names even on boards full of repeated headings.
  const names = eligible.filter(word => compound.test(word)).slice(0, 2);
  const learned = eligible.filter(word => corrected.includes(word));
  return [...new Set([...learned, ...names, ...eligible])].slice(0, 8).join(', ').slice(0, 160);
}

// Join split names only at a known boundary. Allow a single vowel change in
// the first half if the second half matches exactly and the name is unique.
export function restoreNames(text, vocabulary = '') {
  const names = vocabulary.split(', ').map(word => word.match(compound)).filter(Boolean);
  if (!names.length) return text;
  const parts = [...text.matchAll(/[\p{L}\p{M}\p{N}_@/.-]+/gu)];
  let result = '', cursor = 0;
  for (let i = 1; i < parts.length; i++) {
    const left = parts[i - 1], right = parts[i];
    if (!/^[ \t]+$/.test(text.slice(left.index + left[0].length, right.index))) continue;
    const first = left[0].toLowerCase(), second = right[0].replace(/\.+$/, '').toLowerCase();
    const candidates = names.filter(m => m[2].toLowerCase() === second);
    const exact = candidates.filter(m => m[1].toLowerCase() === first);
    const matches = exact.length ? exact : candidates.filter(m => {
      const expected = m[1].toLowerCase();
      if (first.length !== expected.length) return false;
      const j = [...first].findIndex((c, k) => c !== expected[k]);
      return j > 0 && /[aeiou]/.test(first[j]) && /[aeiou]/.test(expected[j])
        && first.slice(j + 1) === expected.slice(j + 1);
    });
    if (matches.length !== 1) continue;
    result += text.slice(cursor, left.index) + matches[0][0];
    cursor = right.index + second.length;
    i++;
  }
  return result + text.slice(cursor);
}

export function hasEnergy(samples) {
  // Cheap first pass. The worker checks for actual speech before decoding.
  let voiced = 0;
  for (const sample of samples) if (Math.abs(sample) > 0.005 && ++voiced >= 160) return true;
  return false;
}

export function speechRange(scores) {
  // Require a sustained run, not scattered peaks from a keyboard. Keep a little
  // padding so soft consonants at the edges of words are still audible.
  let first = -1, last = -1, run = 0;
  for (let i = 0; i < scores.length; i++) {
    run = scores[i] >= 0.55 ? run + 1 : 0;
    if (run < 4) continue;
    if (first < 0) first = i - 3;
    last = i;
  }
  if (first < 0) return null;
  return { start: Math.max(0, first - 6) * 512, end: (last + 7) * 512 };
}

// Compare words independent of casing and punctuation. Preserve natural triples,
// but collapse a runaway repeated word or phrase before it reaches the editor.
export function cleanTranscript(text) {
  text = text.replace(/[\[(](?:no (?:audio|sound|speech)|silence|inaudible|blank audio|click(?:ing|s)?|knock(?:ing|s)?|music)[\])]/gi, '').trim();
  if (!/[\p{L}\p{N}]/u.test(text)) return '';
  const words = [...text.matchAll(/[\p{L}\p{N}']+/gu)];
  const keys = words.map(w => w[0].toLowerCase());
  for (let i = 0; i < words.length; i++) {
    for (let size = 1; size <= 12 && i + 5 * size <= words.length; size++) {
      let end = i + size;
      while (end < words.length && keys[end] === keys[end - size]) end++;
      const repeats = Math.floor((end - i) / size);
      if (repeats < 5) continue;
      const last = words[i + 3 * size - 1], extra = words[i + repeats * size - 1];
      return cleanTranscript(text.slice(0, last.index + last[0].length) + text.slice(extra.index + extra[0].length));
    }
  }
  return text.trim();
}

// Only one inference runs at a time. Replace queued previews with fresher audio.
// A pause seals a phrase, so recording can continue while its text is finalized.
export function phrases(recognize, preview, commit, fail) {
  const buffer = new Float32Array(16000 * 22);
  let length = 0, voiced = 0, lastVoice = 0, lastPreview = 0, generation = 0;
  let busy = false, pending = [], drain, previous;
  async function pump() {
    if (busy) return;
    busy = true;
    try {
      while (pending.length) {
        const job = pending.shift();
        const text = previous?.generation === job.generation && previous.lastVoice === job.lastVoice
          ? previous.text : cleanTranscript(await recognize(job.samples));
        if (job.final) {
          previous = null;
          preview('');
          if (text) commit(text);
        } else {
          previous = { generation: job.generation, lastVoice: job.lastVoice, text };
          if (job.generation === generation) preview(text);
        }
      }
      drain?.();
    } catch (err) {
      fail(err);
    } finally {
      busy = false;
    }
  }
  function queue(final) {
    if (pending.length && !pending.at(-1).final) pending.pop();
    if (voiced >= 2) {
      const samples = buffer.slice(0, Math.min(length, lastVoice + 3200));
      pending.push({ samples, final, generation, lastVoice });
    }
    lastPreview = length;
    if (final) {
      generation++;
      length = voiced = lastVoice = lastPreview = 0;
    }
    pump();
  }
  return {
    push(block) {
      const active = hasEnergy(block);
      if (!active && !voiced) length = 0;
      buffer.set(block, length);
      length += block.length;
      if (active) {
        lastVoice = length;
        voiced++;
      }
      const quiet = length - lastVoice;
      if (voiced && (quiet >= 9600 || (length >= 240000 && quiet >= 3200) || length >= 336000)) queue(true);
      else if (active && length - lastPreview >= (lastPreview ? 16000 : 11200)) queue(false);
    },
    finish(done) {
      drain = done;
      queue(true);
    },
  };
}

async function record(stream, session, status, preview, commit) {
  const { signal } = session;
  const context = new AudioContext({ sampleRate: 16000 });
  let timer, node;
  try {
    await context.audioWorklet.addModule('/capture.js');
    signal.throwIfAborted();
    await context.resume();
    signal.throwIfAborted();
    node = new AudioWorkletNode(context, 'capture', { channelCount: 1, channelCountMode: 'explicit' });
    const source = context.createMediaStreamSource(stream);
    return await new Promise((resolve, reject) => {
      let heard = false;
      const chunks = phrases(async samples => restoreNames(
        await run({ samples, vocabulary: session.vocabulary }, signal), session.vocabulary
      ), preview, text => {
        heard = true;
        commit(text);
      }, reject);
      const stop = () => {
        session.stop = null;
        node.port.postMessage('finish');
        stream.getTracks().forEach(track => track.stop());
        status('decoding');
      };
      session.stop = stop;
      for (const track of stream.getAudioTracks()) track.onended = stop;
      timer = setTimeout(stop, 120000);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      node.onprocessorerror = () => reject(new Error('Audio capture failed'));
      node.port.onmessage = ({ data }) => {
        if (signal.aborted) return;
        if (data === null) chunks.finish(() => resolve(heard));
        else if (data.length) chunks.push(data);
      };
      source.connect(node);
      node.connect(context.destination); // output is always silent
      status('listening');
    });
  } finally {
    session.stop = null;
    clearTimeout(timer);
    node?.port.close();
    await context.close();
  }
}

export async function dictate(session, status, preview, commit) {
  const { signal } = session;
  signal.throwIfAborted();
  clearTimeout(idleTimer);
  signal.addEventListener('abort', releaseLater, { once: true });
  try {
    if (!worker) {
      try {
        await run(null, signal);
      } catch (error) {
        if (signal.aborted || !globalThis.crossOriginIsolated) throw error;
        await run(null, signal, true);
      }
    }
    signal.throwIfAborted();
    status('starting');
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, noiseSuppression: true, echoCancellation: true, autoGainControl: true } });
    try {
      signal.throwIfAborted();
      return await record(stream, session, status, preview, commit);
    } finally {
      stream.getTracks().forEach(track => track.stop());
    }
  } finally {
    signal.removeEventListener('abort', releaseLater);
    if (worker && !signal.aborted) releaseLater();
  }
}
