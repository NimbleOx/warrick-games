/**
 * Tee Off's sounds, all synthesized on the kit's audio core (which handles mute): the putter's
 * tock by power, wooden rail knocks and stone block thunks by speed, the bumper's boing, the click
 * of ball on ball, sand's hush, the splash, the boost's zip, tunnels' hollow whoop in and pop out,
 * the jump and the landing, the rattle of a lip-out, the drop into the cup, and the match's beeps
 * and chimes. The viewer's own ball is a little louder than the others'.
 */
import { noiseBurst, tone } from "@warrick/kit/client/audio";
import {
  EV_BACK,
  EV_BALL,
  EV_BLOCK,
  EV_BOOST,
  EV_BUMPER,
  EV_HOLED,
  EV_JUMP,
  EV_LAND,
  EV_LIP,
  EV_MOVER,
  EV_OOB,
  EV_OUT,
  EV_PUTT,
  EV_SAND,
  EV_SPLASH,
  EV_TUNNEL_IN,
  EV_TUNNEL_OUT,
  EV_WALL,
  type SimEvent,
} from "../shared/sim";

/** How loud by speed (units/s): 0 to 1. */
const bySpeed = (v: number, full = 900): number => Math.min(1, Math.max(0, v / full));

/** When each kind last sounded (seconds), so a burst of knocks in one frame doesn't stack up. */
const lastAt = new Map<number, number>();
const GAP = 0.035;
/** At most this many sounds from one call. */
const MAX_PER_CALL = 6;

function allow(kind: number): boolean {
  const now = performance.now() / 1000;
  const t = lastAt.get(kind) ?? -1;
  if (now - t < GAP) return false;
  lastAt.set(kind, now);
  return true;
}

const vary = (f: number, amt = 0.06): number => f * (1 + (Math.random() - 0.5) * amt);

export const sfx = {
  /** The hole's sounds from the sim's events. `mySlot`: the viewer's ball (−1: watching). */
  events(events: readonly SimEvent[], mySlot: number): void {
    let n = 0;
    for (const ev of events) {
      if (n >= MAX_PER_CALL) break;
      const kind = ev[0];
      const mine = ev[1] === mySlot || (kind === EV_BALL && ev[2] === mySlot);
      const g = mine ? 1 : 0.55;
      if (!allow(kind * 10 + (mine ? 1 : 0))) continue;
      n++;
      switch (kind) {
        case EV_PUTT: {
          const p = ev[2];
          tone(vary(780 - p * 260), 0.06, (0.1 + p * 0.14) * g, "triangle", 420);
          noiseBurst(0.04 + p * 0.03, 3200, (0.08 + p * 0.1) * g, "bandpass");
          break;
        }
        case EV_WALL: {
          const k = bySpeed(ev[2]);
          if (k < 0.05) break;
          tone(vary(260 + k * 80), 0.08, 0.16 * k * g, "triangle", 150);
          noiseBurst(0.05, 1400 + k * 800, 0.1 * k * g, "bandpass");
          break;
        }
        case EV_BLOCK: {
          const k = bySpeed(ev[2]);
          if (k < 0.05) break;
          tone(vary(140), 0.12, 0.2 * k * g, "sine", 80);
          noiseBurst(0.06, 900, 0.1 * k * g, "lowpass");
          break;
        }
        case EV_MOVER: {
          const k = bySpeed(ev[3]);
          tone(vary(420), 0.07, 0.08 * Math.max(0.3, k) * g, "square", 300);
          tone(vary(1260), 0.12, 0.05 * Math.max(0.3, k) * g, "sine", 1100);
          break;
        }
        case EV_BUMPER: {
          const k = 0.5 + bySpeed(ev[3]) * 0.5;
          tone(vary(190), 0.24, 0.16 * k * g, "sine", 620);
          tone(vary(380), 0.16, 0.06 * k * g, "triangle", 900, 0.02);
          break;
        }
        case EV_BALL: {
          const k = bySpeed(ev[3], 700);
          if (k < 0.05) break;
          tone(vary(1900, 0.1), 0.035, 0.12 * k * g, "sine", 1500);
          noiseBurst(0.025, 5000, 0.08 * k * g, "highpass");
          break;
        }
        case EV_SAND:
          noiseBurst(0.22, 1200, 0.09 * g, "lowpass");
          break;
        case EV_SPLASH:
          noiseBurst(0.45, 2200, 0.2 * g, "lowpass");
          tone(vary(500), 0.12, 0.07 * g, "sine", 900, 0.05);
          tone(vary(650), 0.1, 0.05 * g, "sine", 1100, 0.13);
          tone(vary(420), 0.12, 0.04 * g, "sine", 760, 0.22);
          break;
        case EV_OOB:
          tone(170, 0.16, 0.12 * g, "sine", 90);
          noiseBurst(0.15, 700, 0.08 * g);
          tone(330, 0.18, 0.05 * g, "triangle", 220, 0.12);
          break;
        case EV_BOOST:
          tone(260, 0.24, 0.07 * g, "sawtooth", 1200);
          noiseBurst(0.2, 4000, 0.05 * g, "highpass");
          break;
        case EV_TUNNEL_IN:
          tone(520, 0.28, 0.1 * g, "sine", 160);
          noiseBurst(0.22, 600, 0.06 * g, "bandpass");
          break;
        case EV_TUNNEL_OUT:
          tone(200, 0.16, 0.1 * g, "sine", 640);
          tone(900, 0.05, 0.05 * g, "triangle", 900, 0.12);
          break;
        case EV_JUMP:
          tone(300, 0.22, 0.09 * g, "triangle", 900);
          noiseBurst(0.18, 3000, 0.05 * g, "bandpass");
          break;
        case EV_LAND:
          tone(150, 0.12, 0.16 * g, "sine", 70);
          noiseBurst(0.08, 800, 0.08 * g);
          break;
        case EV_LIP:
          for (let i = 0; i < 3; i++) tone(vary(1500 - i * 200), 0.04, 0.07 * g, "triangle", 1200, i * 0.05);
          tone(260, 0.25, 0.05 * g, "sine", 200, 0.15);
          break;
        case EV_HOLED:
          // The rattle round the liner, the plunk, and a chime.
          tone(1300, 0.04, 0.07 * g, "triangle", 1100);
          tone(1100, 0.04, 0.07 * g, "triangle", 950, 0.05);
          tone(240, 0.16, 0.2 * g, "sine", 110, 0.1);
          if (mine) [784, 988, 1175, 1568].forEach((f, i) => tone(f, 0.28, 0.08, "triangle", f, 0.2 + i * 0.08));
          else tone(1175, 0.25, 0.05, "triangle", 1175, 0.2);
          break;
        case EV_OUT:
          if (mine) {
            tone(392, 0.2, 0.08, "triangle", 370);
            tone(330, 0.4, 0.08, "triangle", 247, 0.18);
          }
          break;
        case EV_BACK:
          tone(660, 0.08, 0.05 * g, "sine", 880);
          break;
      }
    }
  },
  /** One beep of the 3-2-1. */
  countdown(): void {
    tone(660, 0.13, 0.13, "sine");
    tone(1320, 0.08, 0.03, "sine");
  },
  /** The hole opens. */
  go(): void {
    tone(990, 0.32, 0.15, "triangle");
    tone(1320, 0.3, 0.09, "sine", 1320, 0.05);
  },
  /** The scorecard comes up: a soft two-note card flip. */
  card(): void {
    noiseBurst(0.06, 3000, 0.05, "bandpass");
    tone(587, 0.16, 0.07, "triangle", 587, 0.02);
    tone(880, 0.22, 0.07, "triangle", 880, 0.12);
  },
  /** The match's end: a bright run up if `won`, a warm resolve if not. */
  fanfare(won: boolean): void {
    if (won) {
      [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, i === 4 ? 0.6 : 0.2, 0.11, "triangle", f, i * 0.1));
      tone(1568, 0.5, 0.05, "sine", 1568, 0.5);
    } else {
      [392, 494, 587, 784].forEach((f, i) => tone(f, i === 3 ? 0.5 : 0.2, 0.09, "triangle", f, i * 0.11));
    }
  },
  /** A soft click. */
  ui(): void {
    tone(1200, 0.03, 0.05, "sine", 900);
  },
};
