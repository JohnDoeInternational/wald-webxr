// Procedural spatial forest soundscape (Web Audio, HRTF). No audio files needed.
import * as THREE from 'three';

const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3();
const _f = new THREE.Vector3(), _u = new THREE.Vector3();

export class ForestAudio {
  constructor() { this.ctx = null; this.birdTimer = 3; this.stepTimer = 0; this.t = 0; }

  start() {
    if (this.ctx) { this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.master = ctx.createGain();
    this.master.gain.value = 1.0;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -12; comp.ratio.value = 3;
    this.master.connect(comp).connect(ctx.destination);

    // shared noise buffer
    const len = ctx.sampleRate * 4;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let b = 0;
    for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; d[i] = w; }
    this.noise = buf;
    // brown noise for the low wind bed
    const bbuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const bd = bbuf.getChannelData(0);
    for (let i = 0; i < len; i++) { b = (b + 0.02 * (Math.random() * 2 - 1)) / 1.02; bd[i] = b * 3.5; }

    // low wind bed (head-independent)
    const bed = ctx.createBufferSource(); bed.buffer = bbuf; bed.loop = true;
    const bedLp = ctx.createBiquadFilter(); bedLp.type = 'lowpass'; bedLp.frequency.value = 380;
    this.bedGain = ctx.createGain(); this.bedGain.gain.value = 0.05;
    bed.connect(bedLp).connect(this.bedGain).connect(this.master);
    bed.start();

    // leaf rustle sources up in the canopy around the listener (world-anchored directions)
    this.canopy = [];
    const dirs = [[1, 0], [0, 1], [-1, 0], [0, -1], [0.7, 0.7], [-0.7, -0.7]];
    dirs.forEach(([x, z], i) => {
      const src = ctx.createBufferSource(); src.buffer = this.noise; src.loop = true;
      src.playbackRate.value = 0.9 + 0.2 * Math.random();
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1800 + i * 450; bp.Q.value = 0.6;
      const hs = ctx.createBiquadFilter(); hs.type = 'highshelf'; hs.frequency.value = 5000; hs.gain.value = -8;
      const g = ctx.createGain(); g.gain.value = 0.0;
      const pan = this.panner(8, 1.2);
      src.connect(bp).connect(hs).connect(g).connect(pan).connect(this.master);
      src.start(ctx.currentTime + Math.random() * 2);
      this.canopy.push({ g, pan, off: new THREE.Vector3(x * 14, 12 + i % 3 * 3, z * 14), ph: Math.random() * 6.28 });
    });

    // footsteps bus
    this.stepBus = ctx.createGain(); this.stepBus.gain.value = 0.14; this.stepBus.connect(this.master);
  }

  panner(ref = 4, rolloff = 1) {
    const p = this.ctx.createPanner();
    p.panningModel = 'HRTF'; p.distanceModel = 'inverse';
    p.refDistance = ref; p.rolloffFactor = rolloff; p.maxDistance = 200;
    return p;
  }

  setPos(node, v) {
    if (node.positionX) { node.positionX.value = v.x; node.positionY.value = v.y; node.positionZ.value = v.z; }
    else node.setPosition(v.x, v.y, v.z);
  }

  update(camera, gust, speed, dt) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    this.t += dt;
    camera.matrixWorld.decompose(_p, _q, _s);
    this.listenerPos = _p.clone();
    const L = this.ctx.listener;
    _f.set(0, 0, -1).applyQuaternion(_q); _u.set(0, 1, 0).applyQuaternion(_q);
    if (L.positionX) {
      L.positionX.value = _p.x; L.positionY.value = _p.y; L.positionZ.value = _p.z;
      L.forwardX.value = _f.x; L.forwardY.value = _f.y; L.forwardZ.value = _f.z;
      L.upX.value = _u.x; L.upY.value = _u.y; L.upZ.value = _u.z;
    } else { L.setPosition(_p.x, _p.y, _p.z); L.setOrientation(_f.x, _f.y, _f.z, _u.x, _u.y, _u.z); }

    const now = this.ctx.currentTime;
    for (const c of this.canopy) {
      this.setPos(c.pan, _p.clone().add(c.off));
      const local = 0.5 + 0.5 * Math.sin(this.t * 0.37 + c.ph) * Math.sin(this.t * 0.11 + c.ph * 2);
      const target = 0.004 + 0.035 * Math.pow(gust, 3.0) * (0.3 + 0.7 * local);   // only a faint, rare leaf rustle
      c.g.gain.setTargetAtTime(target, now, 0.4);
    }
    this.bedGain.gain.setTargetAtTime(0.03 + 0.04 * gust, now, 1.5);

    // birds
    this.birdTimer -= dt;
    if (this.birdTimer <= 0) { this.bird(); this.birdTimer = 4 + Math.random() * 10; }
    // footsteps while walking
    if (speed > 0.15) {
      this.stepTimer -= dt * (speed / 0.75);
      if (this.stepTimer <= 0) { this.step(); this.stepTimer = 0.58 + Math.random() * 0.08; }
    }
  }

  // ---------------------------------------------------------------- birds
  bird() {
    const ctx = this.ctx;
    const kind = Math.random();
    const a = Math.random() * 6.283, r = 10 + Math.random() * 28;
    const pos = this.listenerPos.clone().add(new THREE.Vector3(Math.cos(a) * r, 4 + Math.random() * 14, Math.sin(a) * r));
    const out = ctx.createGain(); out.gain.value = 0.42;
    const pan = this.panner(6, 1);
    this.setPos(pan, pos);
    out.connect(pan).connect(this.master);
    const t0 = ctx.currentTime + 0.05;
    if (kind < 0.32) this.finch(out, t0);
    else if (kind < 0.62) this.blackbird(out, t0);
    else if (kind < 0.86) this.tit(out, t0);
    else if (kind < 0.95) this.pigeon(out, t0);
    else this.woodpecker(out, t0, pan, pos);
  }

  tone(out, t, dur, f0, f1, vol = 0.3, vib = 0) {
    const ctx = this.ctx;
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(f1, 20), t + dur);
    if (vib) {
      const l = ctx.createOscillator(); l.frequency.value = 28 + Math.random() * 10;
      const lg = ctx.createGain(); lg.gain.value = vib;
      l.connect(lg).connect(o.frequency); l.start(t); l.stop(t + dur + 0.05);
    }
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + Math.min(0.015, dur * 0.3));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(out);
    o.start(t); o.stop(t + dur + 0.02);
  }

  finch(out, t) {          // descending trill with a flourish at the end
    const n = 7 + Math.floor(Math.random() * 5);
    let f = 4300 + Math.random() * 500;
    for (let i = 0; i < n; i++) { this.tone(out, t, 0.05, f, f * 0.82, 0.22); t += 0.075; f *= 0.965; }
    this.tone(out, t + 0.03, 0.12, 2600, 4200, 0.25);
    this.tone(out, t + 0.17, 0.18, 4400, 2300, 0.22);
  }

  blackbird(out, t) {     // mellow fluting phrase
    const notes = [1500, 1750, 2000, 2350, 1650, 2600, 1900];
    const n = 4 + Math.floor(Math.random() * 4);
    for (let i = 0; i < n; i++) {
      const f = notes[Math.floor(Math.random() * notes.length)];
      const d = 0.14 + Math.random() * 0.2;
      this.tone(out, t, d, f, f * (0.9 + Math.random() * 0.25), 0.28, 25);
      t += d + 0.04 + Math.random() * 0.08;
    }
  }

  tit(out, t) {           // "zi-zi-bae"
    const reps = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < reps; i++) {
      this.tone(out, t, 0.09, 5200, 5000, 0.18);
      this.tone(out, t + 0.12, 0.14, 3500, 3300, 0.2);
      t += 0.34;
    }
  }

  pigeon(out, t) {        // distant soft cooing
    const pat = [0.35, 0.55, 0.3, 0.3, 0.5];
    out.gain.value = 0.35;
    for (const d of pat) { this.tone(out, t, d, 480, 520, 0.35, 6); t += d + 0.12; }
  }

  woodpecker(out, t, pan, pos) {   // distant drumming
    pos.multiplyScalar(1).add(new THREE.Vector3(0, 0, 0));
    pan.refDistance = 12;
    const ctx = this.ctx;
    let dt = 0.065;
    const n = 14 + Math.floor(Math.random() * 6);
    for (let i = 0; i < n; i++) {
      const s = ctx.createBufferSource(); s.buffer = this.noise;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 900; bp.Q.value = 4;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.9 * (1 - i / n * 0.5), t + 0.003);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
      s.connect(bp).connect(g).connect(out);
      s.start(t, Math.random() * 3, 0.05);
      t += dt; dt *= 0.985;
    }
  }

  // ---------------------------------------------------------------- footsteps on leaves
  step() {
    const ctx = this.ctx;
    let t = ctx.currentTime;
    const crunches = 3 + Math.floor(Math.random() * 4);
    for (let i = 0; i < crunches; i++) {
      const s = ctx.createBufferSource(); s.buffer = this.noise;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1800 + Math.random() * 2500; bp.Q.value = 1.2;
      const g = ctx.createGain();
      const v = 0.25 + Math.random() * 0.35;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v, t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.03 + Math.random() * 0.05);
      s.connect(bp).connect(g).connect(this.stepBus);
      s.start(t, Math.random() * 3, 0.12);
      t += 0.012 + Math.random() * 0.03;
    }
    // soft thud
    const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = 70;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.35, ctx.currentTime + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.12);
    o.connect(g).connect(this.stepBus); o.start(); o.stop(ctx.currentTime + 0.15);
  }
}
