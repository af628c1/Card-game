// The ding on a pretend iPhone, where sound needs a tap first and can stop working.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

const phone = { tapping: false, audios: [], notes: [], listeners: [] };

class FakeAudio {
  state = 'suspended';
  allowed = false;
  stuck = false; // says it's running, but isn't
  ran = 0; // ms, until `since`
  since = 0;

  constructor() { phone.audios.push(this); }
  get currentTime() { return (this.ran + (this.state === 'running' && !this.stuck ? Date.now() - this.since : 0)) / 1000; }
  become(state) { Object.assign(this, { ran: this.currentTime * 1000, since: Date.now(), state }); }
  resume() {
    this.allowed ||= phone.tapping;
    if (!this.allowed) return new Promise(() => {});
    this.become('running');
    return Promise.resolve();
  }
  async suspend() { this.become('suspended'); }
  async close() { this.become('closed'); }
  createOscillator() {
    return { frequency: {}, connect: (to) => to, start: (at) => phone.notes.push({ audio: this, at }), stop() {} };
  }
  createGain() {
    return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect: (to) => to };
  }
}

Object.defineProperty(globalThis, 'navigator', { value: { vendor: 'Apple Computer, Inc.' } });
globalThis.matchMedia = (query) => ({ matches: query === '(pointer: coarse)' });
globalThis.document = { addEventListener: (type, listener) => phone.listeners.push(listener) };
globalThis.AudioContext = FakeAudio;
const { settings } = await import('../public/settings.js');
mock.timers.enable({ apis: ['setTimeout', 'Date'] });

let visits = 0;
async function openPage() {
  Object.assign(phone, { audios: [], notes: [], listeners: [] });
  return (await import(`../public/ding.js?${visits++}`)).ding;
}
function tap() {
  phone.tapping = true;
  for (const listener of phone.listeners) listener();
  phone.tapping = false;
}
async function pass(ms) {
  for (let i = 0; i < ms; i += 50) {
    mock.timers.tick(50);
    await new Promise(setImmediate);
  }
}
const heard = () => new Set(phone.notes.filter(({ audio, at }) => audio.currentTime >= at).map(({ audio, at }) => `${phone.audios.indexOf(audio)} ${at}`)).size;
const states = () => phone.audios.map((audio) => audio.state).filter((state) => state !== 'closed');

test('before the page is tapped a ding is dropped, not saved for later', async () => {
  const ding = await openPage();
  ding('turn');
  await pass(2000);
  tap();
  await pass(2000);
  assert.equal(heard(), 0);
  ding('turn');
  await pass(200);
  assert.equal(heard(), 1);
});

test('sound rests between dings, and one tap is enough', async () => {
  const ding = await openPage();
  tap();
  await pass(5000);
  assert.deepEqual(states(), ['suspended']);
  for (let turn = 1; turn <= 2; turn++) {
    ding('turn');
    await pass(200);
    assert.equal(heard(), turn);
    await pass(5000);
    assert.deepEqual(states(), ['suspended']);
  }
});

test('when sound gets stuck, the next tap brings it back, and it stays awake after that', async () => {
  const ding = await openPage();
  tap();
  await pass(200);
  await phone.audios[0].suspend();
  phone.audios[0].stuck = true;
  ding('turn');
  await pass(2000);
  assert.equal(heard(), 0);
  tap();
  ding('turn');
  await pass(200);
  assert.equal(heard(), 1);
  await pass(5000);
  assert.deepEqual(states(), ['running']);
});

test('switched off, it never touches the phone’s sound', async () => {
  const ding = await openPage();
  settings.ding = false;
  tap();
  ding('turn');
  await pass(2000);
  assert.equal(phone.audios.length, 0);
  settings.ding = true;
});
