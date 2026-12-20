/**
 * Milk Run's sounds, synthesized on the kit's audio core. Your float hums: an electric motor's
 * whine rising with speed, never an engine's roar, with tyre scrub under it when the float slides
 * and the clatter of a churn rolling near. Short sounds for bumps and walls, a crate of bottles
 * taken, each pickup used, a splash, a bubble popping, a spin-out, a lap, the final lap, the
 * countdown and the finish.
 */

import { audioOut, isMuted, noiseBurst, tone } from "@warrick/kit/client/audio";
import { ITEM_BOOST, ITEM_CHURN, ITEM_SHIELD, ITEM_SPILL } from "../shared/sim";

export const sfx = {
  /** The countdown's 3, 2, 1. */
  beep: () => tone(660, 0.16, 0.15, "sine"),
  go: () => {
    tone(990, 0.45, 0.18, "triangle");
    tone(1320, 0.38, 0.09, "sine", 1320, 0.04);
  },
  /** Two floats knocked: a hollow thump, louder the harder (0–1) and the nearer (0–1). */
  bump: (power: number, near: number) => {
    const v = near * (0.05 + power * 0.2);
    if (v < 0.01) return;
    tone(130 + power * 50, 0.14, v, "sine", 60);
    noiseBurst(0.09 + power * 0.08, 380 + power * 700, v * 0.7);
  },
  /** A wall (or hedge) knock. */
  wall: (power: number, near: number) => {
    const v = near * (0.04 + power * 0.13);
    if (v < 0.01) return;
    noiseBurst(0.14, 500 + power * 500, v);
    tone(80, 0.12, v * 0.5, "sine", 45);
  },
  /** A crate taken: bottles clinking. */
  pickup: () => {
    [2093, 2637, 2349].forEach((f, i) => tone(f, 0.09, 0.07, "sine", f * 0.98, i * 0.05));
    tone(3136, 0.12, 0.04, "triangle", 3136, 0.16);
  },
  use: (item: number) => {
    if (item === ITEM_BOOST) {
      // Gold Top: a rising whoosh.
      noiseBurst(0.7, 3600, 0.17, "highpass");
      tone(240, 0.6, 0.08, "triangle", 900);
    } else if (item === ITEM_CHURN) {
      // A churn let go: a metal clunk.
      tone(180, 0.18, 0.14, "square", 120);
      noiseBurst(0.2, 2200, 0.1, "bandpass");
    } else if (item === ITEM_SPILL) {
      sfx.splash(0.7);
    } else if (item === ITEM_SHIELD) {
      // Bubble Wrap on: a crinkle.
      for (let i = 0; i < 5; i++) noiseBurst(0.04, 3000 + i * 400, 0.06);
      tone(520, 0.25, 0.06, "sine", 780);
    }
  },
  /** Milk splashing. */
  splash: (near: number) => {
    const v = 0.04 + near * 0.16;
    noiseBurst(0.35, 1500, v, "bandpass");
    tone(420, 0.2, v * 0.4, "sine", 160);
  },
  /** A bubble popping (Bubble Wrap took a hit). */
  pop: () => {
    tone(1400, 0.05, 0.16, "sine", 500);
    noiseBurst(0.06, 4000, 0.12, "highpass");
    tone(900, 0.05, 0.1, "sine", 300, 0.07);
  },
  /** You were spun out. */
  spin: () => {
    tone(700, 0.6, 0.12, "triangle", 160);
    noiseBurst(0.5, 1200, 0.16);
  },
  /** A lap done: a bright chime. */
  lap: () => {
    tone(1047, 0.3, 0.1, "sine");
    tone(1568, 0.4, 0.08, "sine", 1568, 0.09);
  },
  /** The final lap begins: a little fanfare. */
  finalLap: () => {
    [784, 988, 1175, 1568].forEach((f, i) => tone(f, i === 3 ? 0.5 : 0.16, 0.12, "triangle", f, i * 0.11));
  },
  /** You crossed the line for the last time. */
  finish: (first: boolean) => {
    const notes = first ? [523, 659, 784, 1047, 784, 1047, 1319] : [523, 659, 784, 1047];
    notes.forEach((f, i) => tone(f, 0.26, 0.12, "triangle", f, i * 0.1));
  },
  /** The race is over. */
  end: () => {
    tone(1200, 0.4, 0.1, "sine");
    tone(900, 0.6, 0.1, "sine", 900, 0.35);
  },
};

/** A second of noise, looped, for the sounds that keep going. */
function noiseLoop(ctx: AudioContext): AudioBufferSourceNode {
  const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  return src;
}

/**
 * The sounds that keep going while you race: the motor (a sine and a soft triangle an octave and
 * a fifth up, through a low-pass, their pitch following the speed), tyre scrub (band-passed noise
 * while sliding) and a churn's clatter (noise chopped by a square wave, louder the nearer).
 */
export class Engine {
  private nodes: {
    hum: OscillatorNode;
    whine: OscillatorNode;
    filter: BiquadFilterNode;
    gain: GainNode;
    scrub: GainNode;
    clatter: GainNode;
    chop: OscillatorNode;
  } | null = null;
  private on = false;

  /**
   * `speed` forwards (units/s), `gas` on, `boost` (a Gold Top), `slide` (0–1: how hard it's
   * sliding), `churn` (0–1: how near the nearest churn is), `running` (racing on the game screen).
   */
  set(speed: number, gas: boolean, boost: boolean, slide: number, churn: number, running: boolean): void {
    const out = audioOut();
    if (!out) return;
    const { ctx } = out;
    if (!this.nodes) {
      const hum = ctx.createOscillator();
      const whine = ctx.createOscillator();
      hum.type = "sine";
      whine.type = "triangle";
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.Q.value = 3;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      hum.connect(filter);
      whine.connect(filter);
      filter.connect(gain).connect(out.out);

      const scrubSrc = noiseLoop(ctx);
      const scrubBand = ctx.createBiquadFilter();
      scrubBand.type = "bandpass";
      scrubBand.frequency.value = 1800;
      scrubBand.Q.value = 0.8;
      const scrub = ctx.createGain();
      scrub.gain.value = 0;
      scrubSrc.connect(scrubBand).connect(scrub).connect(out.out);

      const clatSrc = noiseLoop(ctx);
      const clatBand = ctx.createBiquadFilter();
      clatBand.type = "bandpass";
      clatBand.frequency.value = 2600;
      clatBand.Q.value = 2;
      const chopper = ctx.createGain();
      // The square swings the chopper's gain between 0 and 1: a rattle.
      chopper.gain.value = 0.5;
      const chop = ctx.createOscillator();
      chop.type = "square";
      chop.frequency.value = 14;
      const depth = ctx.createGain();
      depth.gain.value = 0.5;
      chop.connect(depth).connect(chopper.gain);
      const clatter = ctx.createGain();
      clatter.gain.value = 0;
      clatSrc.connect(clatBand).connect(chopper).connect(clatter).connect(out.out);

      hum.start();
      whine.start();
      scrubSrc.start();
      clatSrc.start();
      chop.start();
      this.nodes = { hum, whine, filter, gain, scrub, clatter, chop };
    }
    const n = this.nodes;
    const t = ctx.currentTime;
    const live = running && !isMuted();
    const rev = Math.min(1.5, Math.abs(speed) / 600);
    const f = 140 + rev * 520 + (boost ? 120 : 0);
    n.hum.frequency.setTargetAtTime(f, t, 0.08);
    n.whine.frequency.setTargetAtTime(f * 3, t, 0.08);
    n.filter.frequency.setTargetAtTime(600 + rev * 1400 + (gas ? 400 : 0) + (boost ? 1200 : 0), t, 0.08);
    n.gain.gain.setTargetAtTime(
      live ? 0.012 + (gas ? 0.012 : 0) + rev * 0.02 + (boost ? 0.025 : 0) : 0,
      t,
      live === this.on ? 0.06 : 0.15,
    );
    n.scrub.gain.setTargetAtTime(live ? Math.min(1, slide) * 0.07 : 0, t, 0.05);
    n.clatter.gain.setTargetAtTime(live ? churn * churn * 0.12 : 0, t, 0.05);
    n.chop.frequency.setTargetAtTime(10 + churn * 8, t, 0.1);
    this.on = live;
  }

  stop(): void {
    if (this.on) this.set(0, false, false, 0, 0, false);
  }
}
