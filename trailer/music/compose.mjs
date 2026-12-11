// Original background track for the Callwell demo, synthesized from scratch (no samples, no licensing).
// Upbeat product-demo groove: Am7–Fmaj7–Cadd9–G at 104 BPM, arranged to the live demo's scene changes.
// Usage: node compose.mjs [out.wav] [seconds]
import { writeFileSync } from "node:fs";

const OUT = process.argv[2] ?? "callwell-theme.wav";
const LENGTH = Number(process.argv[3] ?? 65.4);
const SR = 44100;
const BPM = 104;
const BEAT = 60 / BPM;
const BAR = BEAT * 4;
const N = Math.ceil(LENGTH * SR);
const L = new Float32Array(N);
const R = new Float32Array(N);
const verbL = new Float32Array(N); // reverb send
const verbR = new Float32Array(N);
const duck = new Float32Array(N).fill(1); // sidechain gain from the kick

const midi = (m) => 440 * Math.pow(2, (m - 69) / 12);
let seed = 7;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;

// ---------- arrangement ----------
const CHORDS = [
  { pad: [57, 60, 64, 67], bass: 45 }, // Am7
  { pad: [53, 57, 60, 64], bass: 41 }, // Fmaj7
  { pad: [60, 64, 67, 74], bass: 48 }, // Cadd9
  { pad: [55, 59, 62, 69], bass: 43 }, // G(add9)
];
const GRID_BARS = 26; // 0–60 s on the grid, then a lift into the final chord on the end card
const FINAL_AT = 61.0; // the end card appears at 61.0 s in the live demo
const section = (bar) =>
  bar < 4 ? "intro" : bar < 16 ? "groove" : bar < 24 ? "lift" : "breakdown";

// ---------- instruments ----------
function addTone(buf, start, dur, fn, gain, sendBuf, send = 0) {
  const s0 = Math.max(0, Math.floor(start * SR));
  const s1 = Math.min(N, Math.floor((start + dur) * SR));
  for (let i = s0; i < s1; i++) {
    const t = i / SR - start;
    const v = fn(t) * gain;
    buf[i] += v;
    if (sendBuf) sendBuf[i] += v * send;
  }
}

/** Warm pad: a few harmonics per voice, two slightly detuned voices split left/right. */
function pad(notes, start, dur, gain = 0.05) {
  const attack = 0.35;
  const release = 0.8;
  for (const m of notes) {
    for (const [buf, vb, cents] of [[L, verbL, -5], [R, verbR, 5]]) {
      const f = midi(m) * Math.pow(2, cents / 1200);
      addTone(buf, start, dur + release, (t) => {
        const env = Math.min(1, t / attack) * (t > dur ? Math.max(0, 1 - (t - dur) / release) : 1);
        let s = 0;
        for (let h = 1; h <= 5; h++) s += Math.sin(2 * Math.PI * f * h * t + h) / (h * h * 0.8 + 0.2);
        return s * env;
      }, gain, vb, 0.6);
    }
  }
}

/** Plucky arpeggio note, alternating pan. */
function pluck(m, start, gain, pan) {
  const f = midi(m);
  const fn = (t) => (Math.sin(2 * Math.PI * f * t) + 0.35 * Math.sin(4 * Math.PI * f * t)) * Math.exp(-t * 9) * Math.min(1, t * 400);
  addTone(L, start, 0.6, fn, gain * (1 - pan), verbL, 0.5);
  addTone(R, start, 0.6, fn, gain * (1 + pan), verbR, 0.5);
  // dotted-eighth echo
  for (let k = 1; k <= 3; k++) {
    const d = BEAT * 0.75 * k;
    const g = gain * Math.pow(0.38, k);
    addTone(k % 2 ? R : L, start + d, 0.6, fn, g, null);
  }
}

function bassNote(m, start, dur, gain = 0.22) {
  const f = midi(m);
  const fn = (t) => {
    const env = Math.min(1, t * 200) * Math.exp(-t * 2.2) * (t > dur ? Math.max(0, 1 - (t - dur) * 25) : 1);
    const s = Math.sin(2 * Math.PI * f * t) + 0.35 * Math.sin(4 * Math.PI * f * t) + 0.12 * Math.sin(6 * Math.PI * f * t);
    return Math.tanh(s * 1.4) * env;
  };
  addTone(L, start, dur + 0.05, fn, gain, null);
  addTone(R, start, dur + 0.05, fn, gain, null);
}

function kick(start, gain = 0.55) {
  const fn = (t) => {
    const f = 45 + 110 * Math.exp(-t * 28);
    const phase = 2 * Math.PI * (45 * t + (110 / 28) * (1 - Math.exp(-t * 28)));
    return Math.sin(phase) * Math.exp(-t * 7.5) * (f > 0 ? 1 : 0);
  };
  addTone(L, start, 0.45, fn, gain, null);
  addTone(R, start, 0.45, fn, gain, null);
  const s0 = Math.floor(start * SR);
  for (let i = s0; i < Math.min(N, s0 + SR * 0.4); i++) duck[i] = Math.min(duck[i], 1 - 0.45 * Math.exp(-((i - s0) / SR) * 9));
}

function clap(start, gain = 0.16) {
  let lp = 0;
  const fn = (t) => {
    const n = rand();
    lp += 0.25 * (n - lp);
    const bursts = t < 0.03 ? (Math.floor(t * 300) % 2 ? 0.6 : 1) : 1;
    return (n - lp) * Math.exp(-t * 16) * bursts + 0.25 * Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t * 30);
  };
  addTone(L, start, 0.35, fn, gain, verbL, 0.35);
  addTone(R, start, 0.35, fn, gain, verbR, 0.35);
}

function hat(start, gain = 0.045, open = false) {
  let lp = 0;
  const fn = (t) => {
    const n = rand();
    lp += 0.6 * (n - lp);
    return (n - lp) * Math.exp(-t * (open ? 14 : 55));
  };
  addTone(L, start, open ? 0.3 : 0.08, fn, gain * 0.9, null);
  addTone(R, start, open ? 0.3 : 0.08, fn, gain * 1.1, null);
}

function lead(m, start, dur, gain = 0.085) {
  const f = midi(m);
  const fn = (t) => {
    const vib = 1 + 0.004 * Math.sin(2 * Math.PI * 5.2 * t) * Math.min(1, t * 3);
    const env = Math.min(1, t * 60) * (t > dur ? Math.max(0, 1 - (t - dur) * 8) : 1) * (0.85 + 0.15 * Math.exp(-t * 4));
    const p = 2 * Math.PI * f * vib * t;
    return (Math.sin(p) + 0.3 * Math.sin(3 * p) / 3 + 0.12 * Math.sin(5 * p) / 5) * env;
  };
  addTone(L, start, dur + 0.15, fn, gain * 0.9, verbL, 0.45);
  addTone(R, start, dur + 0.15, fn, gain * 1.1, verbR, 0.45);
}

function riser(start, dur, gain = 0.06) {
  let lp = 0;
  const fn = (t) => {
    const k = t / dur;
    const n = rand();
    lp += (0.02 + 0.5 * k * k) * (n - lp);
    return lp * k * k;
  };
  addTone(L, start, dur, fn, gain, verbL, 0.4);
  addTone(R, start, dur, fn, gain, verbR, 0.4);
}

// Melody hook (beat offset, midi, length in beats), one bar per chord
const HOOK = [
  [[0, 76, 1], [1, 72, 0.5], [1.5, 74, 0.5], [2, 76, 1.5]],
  [[0, 77, 1], [1, 76, 0.5], [1.5, 74, 0.5], [2, 72, 1.5]],
  [[0, 72, 0.5], [0.5, 74, 0.5], [1, 76, 1], [2, 79, 1.5]],
  [[0, 79, 1], [1, 77, 0.5], [1.5, 76, 0.5], [2, 74, 2]],
];
const HOOK_END = [[0, 74, 1], [1, 76, 1], [2, 79, 2]];

// ---------- render the grid ----------
for (let bar = 0; bar < GRID_BARS; bar++) {
  const t0 = bar * BAR;
  const c = CHORDS[bar % 4];
  const sec = section(bar);
  pad(c.pad, t0, BAR, sec === "intro" ? 0.04 : 0.045);

  if (bar >= 2) {
    const tones = [...c.pad.map((m) => m + 12), c.pad[1] + 24];
    const order = [0, 2, 1, 3, 4, 3, 1, 2];
    for (let s = 0; s < 16; s++) {
      const g = sec === "intro" ? 0.035 + 0.01 * (bar - 2) : sec === "lift" ? 0.05 : 0.042;
      pluck(tones[order[s % 8]], t0 + s * (BEAT / 4), g, s % 2 ? 0.35 : -0.35);
    }
  }

  if (sec !== "intro") {
    const drums = sec !== "breakdown";
    for (let b = 0; b < 4; b++) {
      const tb = t0 + b * BEAT;
      if (drums) kick(tb);
      if (drums && bar >= 6 && (b === 1 || b === 3)) clap(tb);
      hat(tb + BEAT / 2, sec === "lift" ? 0.055 : 0.045, sec === "lift" && b === 3);
      if (sec === "lift") hat(tb + BEAT / 4, 0.025);
    }
    // bass: root on eighths with a little push into the next bar
    for (let e = 0; e < 8; e++) {
      const m = e === 7 ? CHORDS[(bar + 1) % 4].bass : c.bass + (e === 3 || e === 6 ? 12 : 0);
      bassNote(m, t0 + e * (BEAT / 2), BEAT / 2 - 0.02, sec === "breakdown" ? 0.16 : 0.2);
    }
  }

  if (sec === "lift") {
    const isLastPass = bar === 23;
    const notes = isLastPass ? HOOK_END : HOOK[bar % 4];
    for (const [off, m, len] of notes) lead(m, t0 + off * BEAT, len * BEAT * 0.95);
  }
}

// ---------- lift into the end card, then the final chord rings out ----------
const gridEnd = GRID_BARS * BAR;
pad(CHORDS[3].pad, gridEnd, FINAL_AT - gridEnd, 0.045);
riser(gridEnd - BAR * 0.5, FINAL_AT - gridEnd + BAR * 0.5);
for (let s = 0; s < 8; s++) hat(gridEnd + s * ((FINAL_AT - gridEnd) / 8), 0.03 + 0.01 * s);

kick(FINAL_AT, 0.6);
clap(FINAL_AT, 0.12);
pad([48, 60, 64, 67, 72, 76], FINAL_AT, LENGTH - FINAL_AT - 0.6, 0.05);
bassNote(36, FINAL_AT, LENGTH - FINAL_AT - 0.5, 0.2);
for (const [i, m] of [79, 84, 88, 91].entries()) pluck(m, FINAL_AT + i * 0.12, 0.05, i % 2 ? 0.4 : -0.4);

// ---------- reverb (Schroeder: 4 combs + 2 allpasses) ----------
function reverb(input, delays) {
  const out = new Float32Array(N);
  for (const d of delays.combs) {
    const len = Math.floor(d * SR);
    const buf = new Float32Array(len);
    let idx = 0;
    let lp = 0;
    for (let i = 0; i < N; i++) {
      const y = buf[idx];
      lp = 0.7 * y + 0.3 * lp; // damping
      buf[idx] = input[i] + lp * 0.78;
      out[i] += y * 0.25;
      idx = (idx + 1) % len;
    }
  }
  for (const d of delays.allpasses) {
    const len = Math.floor(d * SR);
    const buf = new Float32Array(len);
    let idx = 0;
    for (let i = 0; i < N; i++) {
      const b = buf[idx];
      const x = out[i];
      buf[idx] = x + b * 0.5;
      out[i] = b - x * 0.5;
      idx = (idx + 1) % len;
    }
  }
  return out;
}
const wetL = reverb(verbL, { combs: [0.0297, 0.0371, 0.0411, 0.0437], allpasses: [0.005, 0.0017] });
const wetR = reverb(verbR, { combs: [0.0313, 0.0359, 0.0423, 0.0451], allpasses: [0.0053, 0.0019] });

// ---------- master ----------
let peak = 0;
for (let i = 0; i < N; i++) {
  const t = i / SR;
  const fadeIn = Math.min(1, t / 0.6);
  const fadeOut = t > LENGTH - 2.5 ? Math.max(0, (LENGTH - t) / 2.5) : 1;
  const g = fadeIn * fadeOut;
  L[i] = Math.tanh((L[i] * duck[i] + wetL[i] * 0.55) * 1.1) * g;
  R[i] = Math.tanh((R[i] * duck[i] + wetR[i] * 0.55) * 1.1) * g;
  peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
}
const norm = 0.89 / peak; // ≈ -1 dBFS

// ---------- 16-bit stereo WAV ----------
const data = Buffer.alloc(N * 4);
for (let i = 0; i < N; i++) {
  data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i] * norm)) * 32767), i * 4);
  data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i] * norm)) * 32767), i * 4 + 2);
}
const header = Buffer.alloc(44);
header.write("RIFF", 0);
header.writeUInt32LE(36 + data.length, 4);
header.write("WAVEfmt ", 8);
header.writeUInt32LE(16, 16);
header.writeUInt16LE(1, 20);
header.writeUInt16LE(2, 22);
header.writeUInt32LE(SR, 24);
header.writeUInt32LE(SR * 4, 28);
header.writeUInt16LE(4, 32);
header.writeUInt16LE(16, 34);
header.write("data", 36);
header.writeUInt32LE(data.length, 40);
writeFileSync(OUT, Buffer.concat([header, data]));
console.log(`wrote ${OUT} (${LENGTH}s, ${BPM} BPM, peak normalized)`);
