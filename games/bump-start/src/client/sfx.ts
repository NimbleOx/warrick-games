/**
 * Bump Start's sounds, synthesized on the kit's audio core: a little engine whose note follows
 * the wheels and the throttle, and short sounds for the countdown, landings, wrecks, checkpoints,
 * flips and the finish.
 */

import { audioOut, isMuted, noiseBurst, tone } from "@warrick/kit/client/audio";

export const sfx = {
  beep: () => tone(620, 0.14, 0.16, "sine"),
  go: () => {
    tone(930, 0.4, 0.2, "triangle");
    tone(1240, 0.32, 0.1, "sine", 1240, 0.04);
  },
  checkpoint: () => {
    tone(880, 0.12, 0.14, "triangle");
    tone(1320, 0.22, 0.14, "triangle", 1320, 0.09);
  },
  finish: () => {
    [660, 830, 990, 1320].forEach((f, i) => tone(f, 0.26, 0.13, "triangle", f, i * 0.09));
    noiseBurst(0.5, 6000, 0.05, "highpass");
  },
  land: (strength: number) => {
    tone(110, 0.16, 0.18 + strength * 0.2, "sine", 45);
    noiseBurst(0.16 + strength * 0.12, 500 + strength * 700, 0.1 + strength * 0.2);
  },
  wreck: () => {
    noiseBurst(0.7, 1600, 0.45);
    tone(200, 0.5, 0.18, "sawtooth", 38);
    tone(340, 0.12, 0.1, "square", 210, 0.06);
    tone(260, 0.1, 0.08, "square", 150, 0.18);
  },
  fell: () => {
    tone(700, 0.7, 0.12, "triangle", 120);
  },
  respawn: () => {
    tone(440, 0.12, 0.1, "sine", 660);
    tone(660, 0.16, 0.1, "sine", 990, 0.08);
  },
  flip: () => tone(420, 0.3, 0.1, "triangle", 1100),
  stageEnd: () => {
    tone(520, 0.18, 0.12, "triangle");
    tone(780, 0.3, 0.12, "triangle", 780, 0.12);
  },
  win: () => {
    [523, 659, 784, 1046, 784, 1046].forEach((f, i) => tone(f, 0.24, 0.13, "triangle", f, i * 0.11));
  },
};

/**
 * The engine: two detuned saws and a sub, through a low-pass that opens with the throttle. Its
 * pitch follows the driven wheels' spin, so it revs in the air and bogs down on a climb.
 */
export class Engine {
  private nodes: {
    a: OscillatorNode;
    b: OscillatorNode;
    sub: OscillatorNode;
    filter: BiquadFilterNode;
    gain: GainNode;
  } | null = null;
  private on = false;

  /** Set from the car each step: wheel spin (radians/s), gas held, and whether it should sound at all. */
  set(spin: number, gas: boolean, running: boolean): void {
    const out = audioOut();
    if (!out) return;
    const { ctx } = out;
    if (!this.nodes) {
      const a = ctx.createOscillator();
      const b = ctx.createOscillator();
      const sub = ctx.createOscillator();
      a.type = "sawtooth";
      b.type = "sawtooth";
      sub.type = "square";
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.Q.value = 3;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const subGain = ctx.createGain();
      subGain.gain.value = 0.5;
      a.connect(filter);
      b.connect(filter);
      sub.connect(subGain).connect(filter);
      filter.connect(gain).connect(out.out);
      a.start();
      b.start();
      sub.start();
      this.nodes = { a, b, sub, filter, gain };
    }
    const n = this.nodes;
    const t = ctx.currentTime;
    const live = running && !isMuted();
    const rev = Math.min(1, Math.abs(spin) / 80);
    const f = 48 + rev * 120 + (gas ? 14 : 0);
    n.a.frequency.setTargetAtTime(f, t, 0.05);
    n.b.frequency.setTargetAtTime(f * 1.012, t, 0.05);
    n.sub.frequency.setTargetAtTime(f / 2, t, 0.05);
    n.filter.frequency.setTargetAtTime(260 + rev * 700 + (gas ? 900 : 0), t, 0.06);
    n.gain.gain.setTargetAtTime(live ? 0.045 + (gas ? 0.04 : 0) + rev * 0.03 : 0, t, live === this.on ? 0.05 : 0.15);
    this.on = live;
  }

  stop(): void {
    if (!this.on) return;
    this.set(0, false, false);
  }
}
