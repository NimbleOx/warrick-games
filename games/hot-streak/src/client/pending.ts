/**
 * A roll or bank on its way to the server. Every pick the player makes also comes back as a
 * state, so "a state arrived" doesn't mean the move was heard: the move is answered when the
 * turn moves on (a new throw, or a new stage), when the server refuses it, or after `ms`.
 */
export class Pending {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private key = "";

  constructor(
    private ms: number,
    private onTimeout: () => void,
  ) {}

  get waiting(): boolean {
    return this.timer !== null;
  }

  /** A move was sent while the turn stood at `key`. */
  start(key: string): void {
    this.answered();
    this.key = key;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.onTimeout();
    }, this.ms);
  }

  /** A state arrived with the turn at `key`: if it has moved on, the move was heard. */
  settle(key: string): void {
    if (this.waiting && key !== this.key) this.answered();
  }

  /** The server answered (or there's no longer anything to wait for). */
  answered(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
