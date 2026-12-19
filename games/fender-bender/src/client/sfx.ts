/**
 * Fender Bender's sounds, synthesized on the kit's audio core: a buzzy little electric-kart motor
 * for your kart, and short sounds for bumps, pickups taken and used, blasts near and far, a hit on
 * you, a knockout you scored, the countdown and the end.
 */

import { audioOut, isMuted, noiseBurst, tone } from "@warrick/kit/client/audio";
import { ITEM_BOOST, ITEM_MINE, ITEM_ROCKET, ITEM_SHIELD } from "../shared/sim";

export const sfx = {
  beep: () => tone(620, 0.14, 0.16, "sine"),
  go: () => {
    tone(930, 0.42, 0.2, "triangle");
    tone(1240, 0.34, 0.1, "sine", 1240, 0.04);
  },
  /** Two karts knocked: a rubbery thump, louder the harder (0–1) and the nearer (0–1). */
  bump: (power: number, near: number) => {
    const v = near * (0.06 + power * 0.22);
    if (v < 0.01) return;
    tone(140 + power * 60, 0.12, v, "sine", 60);
    noiseBurst(0.08 + power * 0.08, 400 + power * 900, v * 0.8);
  },
  wall: (power: number, near: number) => {
    const v = near * (0.04 + power * 0.14);
    if (v < 0.01) return;
    noiseBurst(0.1, 700 + power * 600, v);
    tone(90, 0.1, v * 0.6, "square", 50);
  },
  pickup: () => {
    tone(740, 0.09, 0.12, "triangle");
    tone(1110, 0.16, 0.12, "triangle", 1480, 0.07);
  },
  refill: (near: number) => tone(880, 0.12, 0.04 * near, "sine", 1320),
  use: (item: number) => {
    if (item === ITEM_ROCKET) {
      noiseBurst(0.45, 2600, 0.2, "bandpass");
      tone(300, 0.4, 0.08, "sawtooth", 1200);
    } else if (item === ITEM_MINE) {
      tone(220, 0.08, 0.14, "square", 160);
      tone(160, 0.1, 0.1, "square", 120, 0.08);
    } else if (item === ITEM_SHIELD) {
      noiseBurst(0.35, 1400, 0.18, "lowpass");
      tone(260, 0.3, 0.1, "sine", 520);
    } else if (item === ITEM_BOOST) {
      noiseBurst(0.6, 3200, 0.16, "highpass");
      tone(200, 0.7, 0.12, "sawtooth", 700);
    }
  },
  /** A blast: a low boom and a crack; far away, quieter and duller. */
  blast: (near: number) => {
    const v = 0.08 + near * 0.32;
    tone(110, 0.6, v, "sine", 30);
    noiseBurst(0.5 + near * 0.3, 500 + near * 2200, v);
  },
  /** You lost a heart. */
  hurt: () => {
    tone(520, 0.22, 0.16, "square", 180);
    noiseBurst(0.18, 900, 0.18);
  },
  /** An Airbag took a hit. */
  saved: () => {
    tone(600, 0.12, 0.12, "sine", 900);
    noiseBurst(0.22, 1800, 0.1);
  },
  /** You were wrecked. */
  wrecked: () => {
    noiseBurst(0.8, 1400, 0.4);
    tone(260, 0.6, 0.16, "sawtooth", 50);
  },
  /** You knocked someone out. */
  knockout: () => {
    [660, 880, 1320].forEach((f, i) => tone(f, 0.2, 0.13, "triangle", f, i * 0.08));
  },
  respawn: () => {
    tone(440, 0.12, 0.1, "sine", 660);
    tone(660, 0.16, 0.1, "sine", 990, 0.08);
  },
  end: () => {
    tone(1400, 0.5, 0.12, "square", 1400);
    tone(1000, 0.7, 0.12, "square", 1000, 0.5);
  },
  win: () => {
    [523, 659, 784, 1046, 784, 1046].forEach((f, i) => tone(f, 0.24, 0.13, "triangle", f, i * 0.11));
  },
};

/**
 * The motor: a square and a detuned saw through a low-pass, with a whine on top, its pitch
 * following the kart's speed. Quiet when idle, louder on the gas, a roar on the Nitro.
 */
export class Engine {
  private nodes: {
    a: OscillatorNode;
    b: OscillatorNode;
    whine: OscillatorNode;
    filter: BiquadFilterNode;
    gain: GainNode;
    wg: GainNode;
  } | null = null;
  private on = false;

  set(speed: number, gas: boolean, boost: boolean, running: boolean): void {
    const out = audioOut();
    if (!out) return;
    const { ctx } = out;
    if (!this.nodes) {
      const a = ctx.createOscillator();
      const b = ctx.createOscillator();
      const whine = ctx.createOscillator();
      a.type = "square";
      b.type = "sawtooth";
      whine.type = "sine";
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.Q.value = 2;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const wg = ctx.createGain();
      wg.gain.value = 0;
      a.connect(filter);
      b.connect(filter);
      filter.connect(gain).connect(out.out);
      whine.connect(wg).connect(out.out);
      a.start();
      b.start();
      whine.start();
      this.nodes = { a, b, whine, filter, gain, wg };
    }
    const n = this.nodes;
    const t = ctx.currentTime;
    const live = running && !isMuted();
    const rev = Math.min(1.4, Math.abs(speed) / 520);
    const f = 55 + rev * 95 + (gas ? 10 : 0) + (boost ? 40 : 0);
    n.a.frequency.setTargetAtTime(f, t, 0.06);
    n.b.frequency.setTargetAtTime(f * 1.5 * 1.01, t, 0.06);
    n.whine.frequency.setTargetAtTime(400 + rev * 900, t, 0.08);
    n.filter.frequency.setTargetAtTime(300 + rev * 900 + (gas ? 500 : 0) + (boost ? 1500 : 0), t, 0.06);
    n.gain.gain.setTargetAtTime(
      live ? 0.03 + (gas ? 0.025 : 0) + rev * 0.025 + (boost ? 0.04 : 0) : 0,
      t,
      live === this.on ? 0.05 : 0.15,
    );
    n.wg.gain.setTargetAtTime(live ? rev * 0.012 + (boost ? 0.015 : 0) : 0, t, 0.08);
    this.on = live;
  }

  stop(): void {
    if (this.on) this.set(0, false, false, false);
  }
}
