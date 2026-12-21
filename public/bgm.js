// Race music made in the browser (Web Audio), no audio files.
// A minor, Am-F-G-E. Tempo and layers rise as the leading team nears the finish.
const A = 440;
const hz = (n) => A * Math.pow(2, (n - 69) / 12); // MIDI note -> Hz

// chord roots (MIDI) and arpeggio notes per bar
const BARS = [
  { root: 45, arp: [57, 60, 64, 69] }, // Am
  { root: 41, arp: [57, 60, 65, 69] }, // F
  { root: 43, arp: [55, 59, 62, 67] }, // G
  { root: 40, arp: [56, 59, 64, 68] }, // E
];
const LEAD = [ // 16 steps x 4 bars, 0 = rest; a short repeating hook for the late race
  76, 0, 74, 0, 72, 0, 71, 0, 72, 0, 74, 0, 76, 0, 0, 0,
  77, 0, 76, 0, 74, 0, 72, 0, 74, 0, 76, 0, 77, 0, 0, 0,
  79, 0, 77, 0, 76, 0, 74, 0, 76, 0, 74, 0, 71, 0, 0, 0,
  76, 0, 75, 0, 76, 0, 80, 0, 83, 0, 80, 0, 76, 0, 0, 0,
];

export function createBgm() {
  let ctx = null, master = null, comp = null, noiseBuf = null;
  let timer = null, step = 0, nextTime = 0, playing = false;
  let intensity = 0; // 0..1, the leader's share of the finish

  function ensure() {
    if (ctx) return;
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    comp = ctx.createDynamicsCompressor();
    master = ctx.createGain();
    master.gain.value = 0;
    master.connect(comp).connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }

  const bpm = () => 124 + Math.round(26 * intensity);
  const stepDur = () => 60 / bpm() / 4;

  function tone(t, freq, dur, { type = 'square', gain = 0.1, cutoff = 2400, slideTo = null } = {}) {
    const o = ctx.createOscillator();
    const f = ctx.createBiquadFilter();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    f.type = 'lowpass'; f.frequency.value = cutoff;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(f).connect(g).connect(master);
    o.start(t); o.stop(t + dur + 0.02);
  }
  function noise(t, dur, { gain = 0.06, hp = 6000 } = {}) {
    const s = ctx.createBufferSource();
    const f = ctx.createBiquadFilter();
    const g = ctx.createGain();
    s.buffer = noiseBuf;
    f.type = 'highpass'; f.frequency.value = hp;
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f).connect(g).connect(master);
    s.start(t); s.stop(t + dur + 0.02);
  }

  function play(i, t) {
    const s = i % 16;
    const bar = BARS[Math.floor(i / 16) % 4];
    const d = stepDur();
    // kick on the beat, snare on 2 and 4
    if (s % 4 === 0) tone(t, 150, 0.16, { type: 'sine', gain: 0.5, cutoff: 800, slideTo: 45 });
    if (s === 4 || s === 12) noise(t, 0.12, { gain: 0.16, hp: 1800 });
    // hats: off-beats, then every 16th when the race heats up
    if (s % 2 === 1 || (intensity > 0.45 && s % 2 === 0)) noise(t, 0.03, { gain: s % 2 ? 0.05 : 0.025 });
    // driving bass in eighths, octave jump on the "and"
    if (s % 2 === 0) tone(t, hz(bar.root + (s % 4 === 2 ? 12 : 0)), d * 1.8, { type: 'sawtooth', gain: 0.12, cutoff: 520 + 600 * intensity });
    // ticking arpeggio
    tone(t, hz(bar.arp[s % 4] + (Math.floor(s / 4) % 2 ? 12 : 0)), d * 0.9, { type: 'square', gain: 0.028, cutoff: 3200 });
    // hook joins for the final stretch
    if (intensity > 0.7) {
      const n = LEAD[i % 64];
      if (n) tone(t, hz(n), d * 1.7, { type: 'triangle', gain: 0.07, cutoff: 5000 });
    }
  }

  function scheduler() {
    while (nextTime < ctx.currentTime + 0.12) {
      play(step, nextTime);
      nextTime += stepDur();
      step++;
    }
  }

  return {
    get playing() { return playing; },
    async start() {
      ensure();
      if (ctx.state === 'suspended') await ctx.resume();
      if (playing) return;
      playing = true;
      step = 0;
      nextTime = ctx.currentTime + 0.06;
      master.gain.cancelScheduledValues(ctx.currentTime);
      master.gain.setValueAtTime(0.0001, ctx.currentTime);
      master.gain.exponentialRampToValueAtTime(0.55, ctx.currentTime + 1.2);
      timer = setInterval(scheduler, 25);
    },
    stop() {
      if (!playing) return;
      playing = false;
      clearInterval(timer);
      const t = ctx.currentTime;
      master.gain.cancelScheduledValues(t);
      master.gain.setValueAtTime(master.gain.value, t);
      master.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
    },
    setIntensity(x) { intensity = Math.max(0, Math.min(1, x || 0)); },
    // short rising jingle when a team crosses the finish
    async finishJingle() {
      ensure();
      if (ctx.state === 'suspended') return;
      const t = ctx.currentTime + 0.02;
      if (!playing) { master.gain.cancelScheduledValues(t); master.gain.setValueAtTime(0.55, t); }
      [72, 76, 79, 84].forEach((n, k) => tone(t + k * 0.11, hz(n), 0.32, { type: 'square', gain: 0.09, cutoff: 4000 }));
      noise(t + 0.44, 0.4, { gain: 0.1, hp: 4000 });
    },
  };
}
