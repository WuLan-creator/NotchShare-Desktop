/* eIsland / https://github.com/JNTMTMTM/eIsland
 * Copyright (C) 2026 NotchShare contributors. GPL-3.0-or-later.
 */
/** @file wheelIntent.ts
 * @description Require deliberate continued scrolling at a content boundary.
 * @author 鸡哥
 */
export class WheelIntent {
  private direction = 0;
  private last = -Infinity;
  private ticks = 0;
  private distance = 0;
  private armed = false;
  private turnedAt = -Infinity;
  private atEdge = false;
  private wasScrolling = false;

  reset(): void {
    this.direction = this.ticks = this.distance = 0;
    this.last = -Infinity;
    this.armed = this.atEdge = this.wasScrolling = false;
  }

  /** Resetting the scroll target must never release the tail of a page turn. */
  consumeTail(now: number): boolean {
    if (now - this.turnedAt >= 280) return false;
    this.turnedAt = now;
    return true;
  }

  private turn(now: number): boolean {
    this.reset();
    this.turnedAt = now;
    return true;
  }

  content(now: number): void {
    this.ticks = this.distance = 0;
    this.armed = this.atEdge = false;
    this.wasScrolling = true;
    this.last = now;
  }

  push(delta: number, now: number, short: boolean, discrete: boolean): boolean {
    if (!Number.isFinite(delta) || !delta || this.consumeTail(now)) return false;
    const pause = now - this.last;
    const direction = Math.sign(delta);
    if (this.direction !== direction) {
      this.ticks = this.distance = 0;
      this.armed = this.atEdge = false;
    }
    this.direction = direction;
    this.last = now;
    if (discrete) {
      if (pause > 800) this.ticks = 0;
      this.ticks++;
      if (!short && this.ticks < 2) return false;
      return this.turn(now);
    }
    // A wheel event has no touch-end flag. Treat a quiet interval as a new gesture.
    if (pause >= 170) {
      this.armed = this.atEdge || this.wasScrolling;
      this.distance = 0;
    }
    this.atEdge = true;
    this.wasScrolling = false;
    this.distance += Math.abs(delta);
    if ((!short && !this.armed) || this.distance < 32) return false;
    return this.turn(now);
  }
}
