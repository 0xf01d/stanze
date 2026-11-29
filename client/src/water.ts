/*
 The hydration meter over the map: how much water a body loses sitting in a
 call, and the drink press that starts the count again. It is a panel in the
 corner of the world and not a strip in the header, and a call room draws no map
 and so draws no meter; the node guards below hold for both.

 The meter is one object per page: the rate, the drink it counts from and the
 join it counts from are fields of `WaterMeter`, so a second meter (a test's, a
 lab's) shares nothing with this one.
*/

import { $ } from './dom.js';

// A body awake and at rest loses about 250 ml of water an hour, and a call is
// sitting still, so the meter counts from that figure. The readout moves in
// 50 ml steps, one every twelve minutes: a number that moves every second reads
// as noise while a guest talks, and one that never moves reads as decoration.
export const WATER_ML_PER_HOUR = 250;
export const WATER_STEP_ML = 50;
// Three litres is where the meter stops being a nudge about one afternoon, so
// the readout holds there and carries a plus. It is a nudge, never advice.
export const WATER_CAP_ML = 3000;
// The glass is full at a litre and stays full above it. A drawing 15 px tall
// cannot show the difference between one litre and three, and a glass that is
// still a sliver after an hour reads as broken instead of as a nudge.
export const WATER_GLASS_ML = 1000;

const HOUR_MS = 3600000;

// The card the meter draws on: the box, its number and the fill of its glass.
type MeterNodes = { box: HTMLElement; num: HTMLElement | null; fill: HTMLElement | null };

export class WaterMeter {
  // The rate the meter counts at: the constant above, unless a browser test
  // lowers it so a step arrives in seconds instead of twelve minutes.
  rate = WATER_ML_PER_HOUR;
  // When the last drink was pressed, 0 until the first one, so the meter counts
  // from the join and after a press counts from the press.
  drankAt = 0;
  // The moment of the join this meter belongs to, 0 while there is no call. The
  // call clock writes it when a call starts and clears it when one ends, which
  // is the one place a page learns both.
  joinedAt = 0;

  // since is the stretch the meter measures: from whichever is later, the join
  // or the last drink.
  since(now: number): number {
    const from = Math.max(this.joinedAt || 0, this.drankAt || 0);
    return from ? Math.max(0, now - from) : 0;
  }

  // ml is the loss over the stretch so far, in whole steps. The step is rounded
  // to the nearest, so 78 minutes at the usual rate says 350 ml and not the 300
  // that a floor would print.
  ml(now = Date.now()): number {
    return this.reading(this.since(now)).ml;
  }

  // reading is the meter for a stretch of time, at the rate in force: the
  // acceptance numbers (twelve minutes, seventy eight minutes) are read from it
  // without a call waiting that long. The step rounding lives here alone.
  reading(ms: number): { ml: number; text: string; fill: number } {
    const raw = (Math.max(0, ms) / HOUR_MS) * this.rate;
    const ml = Math.round(raw / WATER_STEP_ML) * WATER_STEP_ML;
    return { ml, text: this.text(ml), fill: Math.min(1, ml / WATER_GLASS_ML) };
  }

  // text is the readout: millilitres up to a litre, then litres, and the cap
  // with a plus above it, so a call that runs a whole day still prints a few
  // characters and never a wall of digits.
  text(ml = this.ml()): string {
    if (ml > WATER_CAP_ML) return `${litres(WATER_CAP_ML)} l+`;
    if (ml >= 1000) return `${litres(ml)} l`;
    return `${ml} ml`;
  }

  // join starts the count of one call.
  join(now = Date.now()): void {
    this.joinedAt = now;
    this.drankAt = 0;
    this.tick(now);
  }

  // end drops the count and the drink of the call that just ended, so the next
  // call counts from its own join.
  end(): void {
    this.joinedAt = 0;
    this.drankAt = 0;
    this.tick();
  }

  // drink is the drink button: the meter goes back to zero and counts from the
  // press. Outside a call there is nothing to reset and the button is off the
  // screen anyway.
  drink(now = Date.now()): void {
    if (!this.joinedAt) return;
    this.drankAt = now;
    this.tick(now);
  }

  // setRate is the door a browser test lowers the rate through; a person never
  // calls it and the rate is otherwise the constant above.
  setRate(mlPerHour: number): void {
    const next = Number(mlPerHour);
    if (Number.isFinite(next) && next > 0) this.rate = next;
    this.tick();
  }

  // state is the reading, the painted text and the moment of the last drink,
  // for the hook a browser test reads.
  state(): { ml: number; text: string; rate: number; drankAt: number; capped: boolean } {
    const ml = this.ml();
    return {
      ml,
      text: this.text(ml),
      rate: this.rate,
      drankAt: this.drankAt,
      capped: ml > WATER_CAP_ML,
    };
  }

  // nodes is the card as the markup draws it, looked up once per paint: a page
  // from an older build carries no meter, and every guard below holds for it.
  private nodes(): MeterNodes | null {
    const box = $('call-water');
    if (!box) return null;
    return {
      box,
      num: $('call-water-num'),
      fill: box.querySelector('.water-fill') as HTMLElement | null,
    };
  }

  // tick paints the meter for the length the clock shows now. The call clock
  // owns the timer and the start time and calls this from its tick.
  tick(now = Date.now()): void {
    const nodes = this.nodes();
    if (!nodes) return;
    const reading = this.reading(this.since(now));
    if (nodes.num && nodes.num.textContent !== reading.text) {
      nodes.num.textContent = reading.text;
    }
    // The glass fills as the number rises and holds full at a litre, so a long
    // call leaves a full glass instead of a bar run out of its frame.
    if (nodes.fill) {
      const height = `${Math.round(reading.fill * 100)}%`;
      if (nodes.fill.style.height !== height) nodes.fill.style.height = height;
    }
  }

  // wire wires the one button of the meter. The boot calls it once.
  wire(): void {
    const btn = $('call-water-drink');
    if (!btn) return;
    btn.addEventListener('click', () => this.drink());
  }
}

// litres keeps two decimals at most, which is the finest a 50 ml step needs.
function litres(ml: number): string {
  return (ml / 1000).toFixed(2).replace(/\.?0+$/, '');
}

// The page's one meter: the call clock starts and ends it, the boot wires its
// button and the hook reads it, and nothing else holds a meter.
export const water = new WaterMeter();
