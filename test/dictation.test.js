import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { serve } from '../src/server.js';
import { speechFiles } from '../src/speech.js';
import { cleanTranscript, corrections, dictate, hasEnergy, phrases, restoreNames, speechRange, vocabularyHint } from '../public/dictation.js';

test('only the speech worker can compile WebAssembly and no audio upload route exists', async t => {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'speech-'));
  const app = await serve({ data, port: 0 });
  t.after(() => app.close());
  for (const route of ['/', '/dictation.js', '/capture.js', '/whisper.js']) {
    const res = await fetch(app.address + route);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cross-origin-embedder-policy'), 'require-corp');
    assert.equal(res.headers.get('cross-origin-opener-policy'), 'same-origin');
    const policy = res.headers.get('content-security-policy');
    assert.equal(policy.includes('wasm-unsafe-eval'), route === '/whisper.js');
    assert.ok(!policy.includes("'unsafe-eval'"));
  }
  assert.equal((await fetch(app.address + '/speech/v2/unknown')).status, 404);
  assert.equal((await fetch(app.address + '/speech/v2/config.json', { method: 'POST' })).status, 404);
});

test('concurrent requests share a download and invalid files are never cached or served', async () => {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'speech-'));
  let calls = 0;
  const serveFile = speechFiles(data, async () => { calls++; return new Response('incorrect'); });
  const response = { writeHead(status) { assert.equal(status, 503); return this; }, end() {} };
  await Promise.all([serveFile(response, 'ort.wasm'), serveFile(response, 'ort.wasm')]);
  assert.equal(calls, 1);
  assert.deepEqual(await fs.readdir(data), []);
  await serveFile(response, 'ort.wasm');
  assert.equal(calls, 2);
});

test('the energy check skips silence and isolated clicks', () => {
  const clip = new Float32Array(16000);
  assert.equal(hasEnergy(clip), false);
  clip[100] = 1;
  assert.equal(hasEnergy(clip), false);
  assert.equal(hasEnergy(clip.fill(-0.05)), true);
});

test('speech detection rejects scattered peaks and keeps padding around short words', () => {
  assert.equal(speechRange([]), null);
  assert.equal(speechRange([0, 0.98, 0.9, 0.1, 0.95, 0, 1, 1, 0.5]), null);
  const quiet = Array(10).fill(0);
  const word = [0.8, 0.9, 1, 0.7];
  assert.deepEqual(speechRange([...quiet, ...word, ...quiet]), { start: 4 * 512, end: 20 * 512 });
  assert.equal(speechRange(word).start, 0);
});

test('dictation removes noise captions without dropping literal speech', () => {
  for (const label of ['[No audio]', '(no sound)', '[Silence]', '(knocking)', '[CLICKING]', '[BLANK AUDIO].']) {
    assert.equal(cleanTranscript(label), '');
  }
  assert.equal(cleanTranscript('[clicks] There’s no audio.'), 'There’s no audio.');
  assert.equal(cleanTranscript('No sound.'), 'No sound.');
});

test('intentional triples survive, runaway repetitions are shortened', () => {
  assert.equal(cleanTranscript('Hello, hello, hello.'), 'Hello, hello, hello.');
  assert.equal(cleanTranscript('Hello' + ', hello'.repeat(50) + '.'), 'Hello, hello, hello.');
  assert.equal(cleanTranscript('Start. ' + 'Try again! '.repeat(12) + 'Done.'), 'Start. Try again! Try again! Try again! Done.');
});

test('dictation extracts names from the title, section, nearby notes and repeated mentions', () => {
  const note = { id: 'draft', in: 'section', x: 0, y: 0 };
  const items = [
    { id: 'section', type: 'section', text: 'Élodie' },
    { x: 10, y: 10, text: 'check Acme before the demo' },
    { x: 0, y: 5, text: 'ignore Rejected', mark: 'no' },
    { x: 5000, y: 5000, text: 'Orion and Pluto' },
    { x: 8000, y: 8000, text: 'Orion again' },
  ];
  const hint = vocabularyHint('Orchid | New ideas', items, note);
  assert.deepEqual(hint.split(', ').sort(), ['Acme', 'Orchid', 'Orion', 'Élodie']);
  assert.doesNotMatch(vocabularyHint('<|endoftext|>', [], note), /[<>|]/);
});

test('split compound names survive a crowded hint list and recover their board spelling', () => {
  const repeated = 'Review Work Items Notes Ideas Stories Comments Changes Testing';
  const items = [repeated, repeated, repeated, 'Publish to GitHub and BitBucket'].map(text => ({ text, x: 0, y: 0 }));
  const hint = vocabularyHint('Design', items, { id: 'draft', x: 0, y: 0 });
  assert.equal(hint.split(', ').length, 8);
  assert.equal(restoreNames('Push to get hub, then bit bucket.', hint), 'Push to GitHub, then BitBucket.');
  assert.equal(restoreNames('Open git hub and git hub!', hint), 'Open GitHub and GitHub!');
});

test('split name recovery respects boundaries, ambiguity and missing context', () => {
  assert.equal(restoreNames('get hub', ''), 'get hub');
  assert.equal(restoreNames('get hub', 'GitHub, GotHub'), 'get hub');
  assert.equal(restoreNames('get hub', 'GitHub, GetHub'), 'GetHub');
  assert.equal(restoreNames('red river', 'Red, River'), 'red river');
  const literal = 'forget hub, get hubs, get. Hub, get\nhub, get hut, get hub.com, https://git hub';
  assert.equal(restoreNames(literal, 'GitHub'), literal);
});

test('short dictation corrections prioritize spellings only while present on this board', () => {
  const fixed = corrections('Open you know now', 'Open Luma now', 'Open you know now');
  assert.deepEqual(fixed, ['Luma']);
  assert.deepEqual(corrections('Open old text', 'Open New text', 'unrelated'), []);
  const note = { id: 'draft', text: 'Open Luma now' };
  assert.equal(vocabularyHint('Project', [note], note, fixed).split(', ')[0], 'Luma');
  assert.equal(vocabularyHint('Project', [], note, fixed), 'Project');
});

test('preview starts at 700 ms and a pause commits once without redecoding', async () => {
  const previews = [], committed = [], lengths = [];
  const input = phrases(async samples => {
    lengths.push(samples.length);
    return lengths.length === 1 ? 'Hello' : 'Hello, hello, hello.';
  }, text => previews.push(text), text => committed.push(text), assert.fail);
  const block = new Float32Array(1600).fill(0.1);
  for (let i = 0; i < 17; i++) input.push(block);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(previews, ['Hello', 'Hello, hello, hello.']);
  assert.deepEqual(committed, []);
  for (let i = 0; i < 100; i++) input.push(new Float32Array(1600));
  await new Promise(resolve => input.finish(resolve));
  assert.deepEqual(committed, ['Hello, hello, hello.']);
  assert.deepEqual(lengths, [11200, 27200]);
});

test('a slow preview cannot overwrite the next phrase or duplicate a final result', async () => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const commits = [], previews = [];
  let calls = 0;
  const input = phrases(async () => ++calls === 1 ? waiting : 'Second.', text => previews.push(text), text => commits.push(text), assert.fail);
  const block = new Float32Array(1600).fill(0.1);
  for (let i = 0; i < 7; i++) input.push(block);
  for (let i = 0; i < 8; i++) input.push(new Float32Array(1600));
  for (let i = 0; i < 5; i++) input.push(block);
  const finished = new Promise(resolve => input.finish(resolve));
  release('First.');
  await finished;
  assert.deepEqual(commits, ['First.', 'Second.']);
  assert.deepEqual(previews.filter(Boolean), []);
  assert.equal(calls, 2);
});

test('a late microphone grant after cancellation releases the stream', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  t.after(() => {
    for (const [key, descriptor] of [['Worker', original], ['navigator', nav]]) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  const controller = new AbortController();
  let stopped = false;
  globalThis.Worker = class {
    postMessage() { this.onmessage({ data: { ready: true } }); }
    terminate() {}
  };
  const timer = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (...args) => timer(...args).unref());
  const mediaDevices = { async getUserMedia() {
    controller.abort();
    return { getTracks: () => [{ stop() { stopped = true; } }] };
  } };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices } });
  await assert.rejects(dictate({ signal: controller.signal }, () => {}), { name: 'AbortError' });
  assert.ok(stopped);
});
