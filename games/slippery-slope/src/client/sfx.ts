/**
 * Slippery Slope's sounds, synthesized on the kit's audio core. No engine: your sled is the wind
 * rising with speed and the runners on the snow under it (a hiss that gets harsher as you carve,
 * thin and glassy on ice, muffled in powder, gone in the air). Short sounds for a hop, a kicker's
 * whoosh, a landing (by how long it was in the air), a wipeout, a bump, a bank, a speed gate's
 * burst, the countdown and GO, and the finish.
 */

import { audioOut, isMuted, noiseBurst, tone } from "@warrick/kit/client/audio";

/** A rising whoosh of filtered noise (the kit's bursts only fall). */
function whoosh(dur: number, from: number, to: number, gain: number): void {
  const o = audioOut();
  if (!o || isMuted() || o.ctx.state !== "running") return;
  const { ctx } = o;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer(ctx);
  const f = ctx.createBiquadFilter();
  f.type = "bandpass";
  f.Q.value = 1.2;
  const t = ctx.currentTime;
  f.frequency.setValueAtTime(from, t);
  f.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + dur * 0.35);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(f).connect(g).connect(o.out);
  src.start();
  src.stop(t + dur);
}

export const sfx = {
  /** The countdown's 3, 2, 1: a soft bell. */
  beep: () => {
    tone(784, 0.22, 0.13, "sine");
    tone(1568, 0.12, 0.03, "sine");
  },
  go: () => {
    tone(1175, 0.5, 0.16, "triangle");
    tone(1568, 0.45, 0.08, "sine", 1568, 0.05);
    whoosh(0.5, 500, 2400, 0.08);
  },
  /** A hop: a little pop off the snow and a swish. */
  hop: () => {
    tone(330, 0.09, 0.08, "sine", 520);
    noiseBurst(0.16, 2600, 0.05, "highpass");
  },
  /** Off a kicker's lip: a long whoosh, bigger the faster (0–1). */
  kicker: (speed: number) => {
    whoosh(0.7 + speed * 0.3, 600, 3200, 0.1 + speed * 0.06);
    tone(220, 0.35, 0.04, "triangle", 440);
  },
  /** Touching down: a thump of snow, heavier the longer the air (seconds); a bright lift for a straight landing. */
  land: (airS: number, straight: boolean) => {
    const v = Math.min(1, airS / 1.2);
    noiseBurst(0.12 + v * 0.18, 700 + v * 500, 0.06 + v * 0.14);
    tone(110 + (1 - v) * 40, 0.16 + v * 0.1, 0.05 + v * 0.1, "sine", 50);
    if (straight) {
      tone(988, 0.16, 0.07, "triangle", 988, 0.04);
      tone(1319, 0.3, 0.07, "triangle", 1319, 0.12);
    }
  },
  /** You wiped out: a crunch, the snow thrown up, a tumble going down. */
  wipeout: () => {
    noiseBurst(0.5, 1600, 0.2);
    tone(260, 0.55, 0.11, "triangle", 70);
    noiseBurst(0.3, 800, 0.1, "bandpass");
  },
  /** Someone else wiped out near you (0–1 near). */
  wipeoutNear: (near: number) => {
    const v = near * 0.12;
    if (v < 0.01) return;
    noiseBurst(0.35, 1200, v);
    tone(200, 0.3, v * 0.5, "triangle", 70);
  },
  /** Two sleds knocked: a padded thud, louder the harder (0–1) and the nearer (0–1). */
  bump: (power: number, near: number) => {
    const v = near * (0.05 + power * 0.18);
    if (v < 0.01) return;
    tone(150 + power * 60, 0.12, v, "sine", 70);
    noiseBurst(0.08 + power * 0.06, 500 + power * 600, v * 0.6);
  },
  /** Into a snow bank: a soft, deep flump. */
  bank: (power: number, near: number) => {
    const v = near * (0.04 + power * 0.14);
    if (v < 0.01) return;
    noiseBurst(0.22, 420 + power * 300, v);
    tone(70, 0.16, v * 0.6, "sine", 40);
  },
  /** Through a speed gate: a bright rising arpeggio and a rush. */
  gate: () => {
    [880, 1109, 1319, 1760].forEach((f, i) => tone(f, 0.14, 0.07, "triangle", f, i * 0.045));
    whoosh(0.6, 900, 4200, 0.09);
  },
  /** Over the line. */
  finish: (first: boolean) => {
    const notes = first ? [523, 659, 784, 1047, 784, 1047, 1319] : [523, 659, 784, 1047];
    notes.forEach((f, i) => tone(f, 0.26, 0.12, "triangle", f, i * 0.1));
  },
  /** Someone else crossed first: 30 seconds left. */
  warn: () => {
    tone(660, 0.18, 0.1, "square", 660);
    tone(660, 0.18, 0.1, "square", 660, 0.24);
  },
  /** The race is over. */
  end: () => {
    tone(1200, 0.4, 0.1, "sine");
    tone(900, 0.6, 0.1, "sine", 900, 0.35);
  },
};

let shared: AudioBuffer | null = null;
/** A second of noise, made once per context. */
function noiseBuffer(ctx: AudioContext): AudioBuffer {
  if (shared && shared.sampleRate === ctx.sampleRate) return shared;
  const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  shared = buf;
  return buf;
}

/** What the runners are on. */
export type Surface = "piste" | "powder" | "ice" | "air";

/**
 * The sounds that keep going while you ride: the wind (low-passed noise, louder and brighter with
 * speed) and the runners: band-passed noise on the piste (louder with speed, harsher and higher
 * while carving or braking), a thin high hiss on ice, a low muffled rush in powder, nothing in the
 * air. Each surface is its own gain, so moving between them crossfades.
 */
export class Ride {
  private nodes: {
    wind: GainNode;
    windF: BiquadFilterNode;
    piste: GainNode;
    pisteF: BiquadFilterNode;
    ice: GainNode;
    powder: GainNode;
  } | null = null;
  private on = false;

  /**
   * `speed` (units/s), `carve` (0–1: how hard it's carving or braking), the `surface`, and
   * `running` (racing on the game screen).
   */
  set(speed: number, carve: number, surface: Surface, running: boolean): void {
    const out = audioOut();
    if (!out) return;
    const { ctx } = out;
    if (!this.nodes) {
      const loop = () => {
        const src = ctx.createBufferSource();
        src.buffer = noiseBuffer(ctx);
        src.loop = true;
        src.start();
        return src;
      };
      const chain = (type: BiquadFilterType, freq: number, q: number) => {
        const f = ctx.createBiquadFilter();
        f.type = type;
        f.frequency.value = freq;
        f.Q.value = q;
        const g = ctx.createGain();
        g.gain.value = 0;
        loop().connect(f).connect(g).connect(out.out);
        return { f, g };
      };
      const wind = chain("lowpass", 400, 0.7);
      const piste = chain("bandpass", 1400, 0.9);
      const ice = chain("highpass", 5200, 0.7);
      const powder = chain("lowpass", 320, 0.6);
      this.nodes = { wind: wind.g, windF: wind.f, piste: piste.g, pisteF: piste.f, ice: ice.g, powder: powder.g };
    }
    const n = this.nodes;
    const t = ctx.currentTime;
    const live = running && !isMuted();
    const v = Math.min(1.4, Math.abs(speed) / 700);
    const ease = live === this.on ? 0.08 : 0.2;
    n.wind.gain.setTargetAtTime(live ? 0.01 + v * v * 0.07 : 0, t, ease);
    n.windF.frequency.setTargetAtTime(300 + v * 900, t, 0.1);
    const ground = live && surface !== "air" ? Math.min(1, v * 1.3) : 0;
    n.piste.gain.setTargetAtTime(surface === "piste" ? ground * (0.025 + carve * 0.06) : 0, t, 0.06);
    n.pisteF.frequency.setTargetAtTime(1100 + carve * 1600 + v * 400, t, 0.08);
    n.ice.gain.setTargetAtTime(surface === "ice" ? ground * 0.05 : 0, t, 0.06);
    n.powder.gain.setTargetAtTime(surface === "powder" ? ground * 0.09 : 0, t, 0.08);
    this.on = live;
  }

  stop(): void {
    if (this.on) this.set(0, 0, "air", false);
  }
}
