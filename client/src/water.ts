/*
 The hydration meter over the map: how much water a body loses sitting in a
 call, and the drink press that starts the count again. It is a panel in the
 corner of the world and not a strip in the header, and a call room draws no map
 and so draws no meter; the node guards below hold for both.
*/

import { $ } from './dom.js';
import { state } from './state.js';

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

// rate is the rate the meter counts at: the constant above, unless a browser
// test lowers it so a step arrives in seconds instead of twelve minutes.
let rate = WATER_ML_PER_HOUR;
// drankAt is the moment of the last drink press, 0 until the first one, so the
// meter counts from the join and after a press counts from the press.
let drankAt = 0;

// waterSince is the stretch the meter measures: from whichever is later, the
// join or the last drink.
function waterSince(now: number): number {
  const from = Math.max(state.callStart || 0, drankAt || 0);
  return from ? Math.max(0, now - from) : 0;
}

// waterMl is the loss over the stretch so far, in whole steps. The step is
// rounded to the nearest, so 78 minutes at the usual rate says 350 ml and not
// the 300 that a floor would print.
export function waterMl(now = Date.now()): number {
  return waterReading(waterSince(now)).ml;
}

// waterText is the readout: millilitres up to a litre, then litres, and the cap
// with a plus above it, so a call that runs a whole day still prints a few
// characters and never a wall of digits.
export function waterText(ml = waterMl()): string {
  if (ml > WATER_CAP_ML) return `${litres(WATER_CAP_ML)} l+`;
  if (ml >= 1000) return `${litres(ml)} l`;
  return `${ml} ml`;
}

// litres keeps two decimals at most, which is the finest a 50 ml step needs.
function litres(ml: number): string {
  return (ml / 1000).toFixed(2).replace(/\.?0+$/, '');
}

// waterTick paints the meter for the length the clock shows now. clock.ts owns
// the timer and the start time and calls this from its tick. A page from an
// older build carries no meter, and the tick still runs.
export function waterTick(now = Date.now()): void {
  const box = $('call-water');
  if (!box) return;
  const ml = waterMl(now);
  const text = waterText(ml);
  const num = $('call-water-num');
  if (num && num.textContent !== text) num.textContent = text;
  // The glass fills as the number rises and holds full at a litre, so a long
  // call leaves a full glass instead of a bar run out of its frame.
  const fill = box.querySelector('.water-fill') as HTMLElement | null;
  if (fill) {
    const height = `${Math.round(Math.min(1, ml / WATER_GLASS_ML) * 100)}%`;
    if (fill.style.height !== height) fill.style.height = height;
  }
}

// waterReading is the meter for a stretch of time, at the rate in force: the
// acceptance numbers (twelve minutes, seventy eight minutes) are read from it
// without a call waiting that long. The step rounding lives here alone.
export function waterReading(ms: number) {
  const raw = (Math.max(0, ms) / HOUR_MS) * rate;
  const ml = Math.round(raw / WATER_STEP_ML) * WATER_STEP_ML;
  return { ml, text: waterText(ml), fill: Math.min(1, ml / WATER_GLASS_ML) };
}

// waterDrink is the drink button: the meter goes back to zero and counts from
// the press. Outside a call there is nothing to reset and the button is off the
// screen anyway.
export function waterDrink(now = Date.now()): void {
  if (!state.callStart) return;
  drankAt = now;
  waterTick(now);
}

// waterReset drops the drink of the call that just ended, so the next call
// counts from its own join.
export function waterReset(): void {
  drankAt = 0;
  waterTick();
}

// waterSetRate is the door a browser test lowers the rate through; a person
// never calls it and the rate is otherwise the constant above.
export function waterSetRate(mlPerHour: number): void {
  const next = Number(mlPerHour);
  if (Number.isFinite(next) && next > 0) rate = next;
  waterTick();
}

// waterState is the reading, the painted text and the moment of the last drink,
// for the hook a browser test reads.
export function waterState() {
  const ml = waterMl();
  return { ml, text: waterText(ml), rate, drankAt, capped: ml > WATER_CAP_ML };
}

// waterWire wires the one button of the meter. The boot calls it once.
export function waterWire(): void {
  const btn = $('call-water-drink');
  if (!btn) return;
  btn.addEventListener('click', () => waterDrink());
}
