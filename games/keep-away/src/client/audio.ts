// Keep Away's sounds, made from the kit's synthesized tones and noise bursts.
import { noiseBurst, tone } from "@warrick/kit/client/audio";

export const sfx = {
  wall(): void {
    tone(300 + Math.random() * 40, 0.04, 0.05, "triangle", 220);
  },
  paddle(): void {
    tone(620, 0.07, 0.16, "square", 880);
  },
  brick(): void {
    noiseBurst(0.12, 2600, 0.3);
    tone(420 + Math.random() * 120, 0.09, 0.12, "square", 180);
  },
  fall(): void {
    noiseBurst(0.9, 1100, 0.85);
    tone(160, 0.7, 0.5, "sawtooth", 32);
    tone(90, 0.9, 0.5, "sine", 28);
  },
  catch(): void {
    tone(880, 0.06, 0.12, "sine", 1320);
  },
  launch(): void {
    tone(330, 0.16, 0.2, "sawtooth", 990);
    noiseBurst(0.1, 5000, 0.12, "highpass");
  },
  /** Catch was pressed while it's still recharging. */
  notYet(): void {
    tone(170, 0.06, 0.1, "square", 140);
  },
  shrink(): void {
    tone(740, 0.14, 0.14, "square", 370);
    tone(740, 0.14, 0.14, "square", 370, 0.2);
  },
  beep(): void {
    tone(660, 0.1, 0.14, "square");
  },
  go(): void {
    tone(990, 0.22, 0.16, "square");
  },
  win(): void {
    tone(523, 0.12, 0.14, "square");
    tone(659, 0.12, 0.14, "square", 659, 0.12);
    tone(784, 0.24, 0.14, "square", 784, 0.24);
  },
};
