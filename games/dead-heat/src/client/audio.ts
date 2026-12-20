// Dead Heat's sounds, synthesized on the kit's audio core (which also does mute): iron and fire.
import { noiseBurst, tone } from "@warrick/kit/client/audio";

export const sfx = {
  /** A tap: a short bellows puff. */
  hop(): void {
    tone(330, 0.07, 0.07, "square", 520);
    noiseBurst(0.05, 2400, 0.04, "highpass");
  },
  /** The jump kept rising (held): a longer rising whoosh. */
  long(): void {
    tone(420, 0.18, 0.05, "triangle", 900);
    noiseBurst(0.16, 1800, 0.035, "bandpass");
  },
  /** Feet on plate. */
  land(): void {
    noiseBurst(0.05, 900, 0.07);
    tone(110, 0.05, 0.05, "square", 80);
  },
  /** A bellows throw: a big wheeze and a spring. */
  spring(): void {
    noiseBurst(0.3, 1200, 0.12, "bandpass");
    tone(180, 0.32, 0.09, "triangle", 760);
  },
  /** Hit something hot: a hiss and a clang. */
  crash(): void {
    noiseBurst(0.45, 3200, 0.3, "highpass");
    tone(240, 0.3, 0.14, "sawtooth", 60);
    tone(1180, 0.12, 0.05, "square", 900, 0.02);
  },
  /** Back on the course, blinking. */
  back(): void {
    tone(520, 0.08, 0.06, "triangle", 780);
    tone(780, 0.1, 0.05, "triangle", 1040, 0.07);
  },
  /** Solid again: can be hurt. */
  solid(): void {
    tone(660, 0.06, 0.04, "square");
  },
  /** Out of lives: the ember going out. */
  out(): void {
    tone(392, 0.25, 0.12, "square", 300);
    tone(294, 0.3, 0.12, "square", 220, 0.22);
    tone(196, 0.6, 0.12, "square", 90, 0.48);
    noiseBurst(0.8, 600, 0.12);
  },
  /** Touched the rivet (it's yours if nobody touched it sooner). */
  touch(): void {
    tone(1318, 0.06, 0.06, "square");
    tone(1760, 0.1, 0.06, "square", 1760, 0.05);
  },
  /** The rivet is yours: something drops on everyone else. */
  took(): void {
    [784, 988, 1175, 1568].forEach((f, i) => tone(f, 0.1, 0.08, "square", f, i * 0.06));
  },
  /** Something's dropping on you: an alarm. */
  warn(): void {
    for (let i = 0; i < 3; i++) {
      tone(880, 0.09, 0.09, "square", 880, i * 0.18);
      tone(660, 0.09, 0.09, "square", 660, i * 0.18 + 0.09);
    }
  },
  /** It landed: a heavy thud. */
  thud(): void {
    tone(90, 0.3, 0.22, "sine", 40);
    noiseBurst(0.25, 500, 0.2);
  },
  count(): void {
    tone(440, 0.12, 0.12, "square");
  },
  go(): void {
    tone(880, 0.3, 0.14, "square");
    tone(1320, 0.3, 0.07, "square");
  },
  finish(): void {
    [659, 784, 988].forEach((f, i) => tone(f, 0.12, 0.1, "square", f, i * 0.08));
  },
  roundWin(): void {
    [523, 659, 784, 1046, 784, 1046].forEach((f, i) => tone(f, 0.15, 0.11, "square", f, i * 0.1));
  },
  matchWin(): void {
    [523, 523, 784, 784, 1046, 988, 1046, 1318].forEach((f, i) => tone(f, 0.2, 0.11, "square", f, i * 0.13));
    tone(262, 1.2, 0.06, "triangle", 262, 0.1);
  },
};
