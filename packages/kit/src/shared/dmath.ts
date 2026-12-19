/**
 * Deterministic maths: sine, cosine and arctangent that give the same bits in every JavaScript
 * engine. `Math.sin`, `Math.cos`, `Math.atan2` and their kin aren't specified to the last bit, so
 * a sim that the browser and the worker both step (and compare by hash) must not use them. These
 * are polynomials over + − × ÷ and `Math.round`, which IEEE 754 rounds the same everywhere. They
 * agree with `Math`'s to about 1e-15.
 *
 * A deterministic sim may use, besides these: + − × ÷, `Math.sqrt`, `abs`, `min`, `max`, `floor`,
 * `round` and `imul` (all exactly specified). Never `**` or `Math.pow`, `exp`, `log` or `hypot`.
 */

export const PI = 3.141592653589793;
export const TAU = 6.283185307179586;
const HALF_PI = 1.5707963267948966;
const SIXTH_PI = 0.5235987755982988;
const SQRT3 = 1.7320508075688772;
/** tan(π/12): below this the arctangent's series converges fast. */
const TAN_TWELFTH = 0.2679491924311227;

/** sin x for |x| ≤ π/4: its Taylor series to x^15. */
function sinCore(x: number): number {
  const x2 = x * x;
  return (
    x *
    (1 +
      x2 *
        (-1 / 6 +
          x2 *
            (1 / 120 +
              x2 * (-1 / 5040 + x2 * (1 / 362880 + x2 * (-1 / 39916800 + x2 * (1 / 6227020800 + x2 * (-1 / 1307674368000))))))))
  );
}

/** cos x for |x| ≤ π/4: its Taylor series to x^16. */
function cosCore(x: number): number {
  const x2 = x * x;
  return (
    1 +
    x2 *
      (-1 / 2 +
        x2 *
          (1 / 24 +
            x2 *
              (-1 / 720 +
                x2 * (1 / 40320 + x2 * (-1 / 3628800 + x2 * (1 / 479001600 + x2 * (-1 / 87178291200 + x2 / 20922789888000)))))))
  );
}

/** sin a, for any a (best within a few thousand radians of 0). */
export function dsin(a: number): number {
  const k = Math.round(a / HALF_PI);
  const r = a - k * HALF_PI;
  switch (((k % 4) + 4) % 4) {
    case 0:
      return sinCore(r);
    case 1:
      return cosCore(r);
    case 2:
      return -sinCore(r);
    default:
      return -cosCore(r);
  }
}

/** cos a, for any a (best within a few thousand radians of 0). */
export function dcos(a: number): number {
  const k = Math.round(a / HALF_PI);
  const r = a - k * HALF_PI;
  switch (((k % 4) + 4) % 4) {
    case 0:
      return cosCore(r);
    case 1:
      return -sinCore(r);
    case 2:
      return -cosCore(r);
    default:
      return sinCore(r);
  }
}

/** atan t for 0 ≤ t ≤ tan(π/12): its Taylor series to t^29. */
function atanCore(t: number): number {
  const t2 = t * t;
  // Horner, from the last term in: (−1)^k / (2k + 1) + t² × the rest.
  let sum = 0;
  for (let k = 14; k >= 0; k--) sum = (k % 2 ? -1 : 1) / (2 * k + 1) + t2 * sum;
  return t * sum;
}

/** atan x for any x. */
export function datan(x: number): number {
  if (x !== x) return x;
  const neg = x < 0;
  let t = neg ? -x : x;
  // atan x = π/2 − atan(1/x) for x > 1, then atan x = π/6 + atan((x√3 − 1)/(x + √3)) above tan(π/12).
  const inv = t > 1;
  if (inv) t = 1 / t;
  let r: number;
  if (t > TAN_TWELFTH) r = SIXTH_PI + atanCore((t * SQRT3 - 1) / (t + SQRT3));
  else r = atanCore(t);
  if (inv) r = HALF_PI - r;
  return neg ? -r : r;
}

/** The angle of the point (x, y) from the x axis, in (−π, π], like `Math.atan2(y, x)`. */
export function datan2(y: number, x: number): number {
  if (x === 0) {
    if (y > 0) return HALF_PI;
    if (y < 0) return -HALF_PI;
    return 0;
  }
  const a = datan(y / x);
  if (x > 0) return a;
  return y < 0 ? a - PI : a + PI;
}

/** The angle a, wrapped into (−π, π]. */
export function wrapAngle(a: number): number {
  const r = a - TAU * Math.round(a / TAU);
  return r <= -PI ? r + TAU : r;
}

/** Degrees to radians. */
export const deg = (d: number): number => (d * PI) / 180;
