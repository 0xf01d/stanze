/*
 The drawing half of the map loader: the canvases a map is painted onto, the one
 lookup from a gid to the rectangle it copies, the stack every painted cell keeps
 and the clock that repairs an animated one.

 It is split from `map.ts` so neither module has to be held whole at once: the
 loader decides *what* a map is, this file decides *how a cell looks*. `map.ts`
 still owns the layer walk and the order of the paint; everything here is called
 from inside that walk, with the map's own canvases already sized.
*/

import { clamp } from '../state/util.js';

// TileSet is one sheet of the map as the draw reads it: where it starts in the
// gid space, its cells, its picture, how many tiles it holds and which of them
// animate.
export type TileSet = {
  firstgid: number;
  columns: number;
  tileWidth: number;
  tileHeight: number;
  margin: number;
  spacing: number;
  image: HTMLImageElement;
  // tiles is how many tiles the sheet holds; a gid past it has no picture.
  tiles: number;
  // anim is the frame list of a tile that carries one, keyed by the tile's id
  // inside this sheet (never by gid): the same sheet under a second firstgid
  // would otherwise need the table twice. A tile with no list never animates.
  anim: Map<number, { tileid: number; duration: number }[]>;
};

// AnimOp is one paint of one cell: the rectangle of a sheet it copies, the alpha
// it copies it at, and, when the gid animates, the cycle of rectangles the cell
// moves through. A cell that changes is repaired by clearing it and replaying
// every op of its stack in paint order, so the floor under an animated tile is
// not punched out of the map.
export type AnimOp = {
  image: HTMLImageElement;
  sx: number;
  sy: number;
  w: number;
  h: number;
  alpha: number;
  frames?: { sx: number; sy: number }[];
  // runs is the end of each frame in ms; its last entry is the cycle length.
  runs?: number[];
};

// AnimCell is one map cell that changes: where it is, on which canvas, and the
// stack of paints that made it, in map order.
export type AnimCell = {
  ctx: CanvasRenderingContext2D;
  x: number;
  y: number;
  ops: AnimOp[];
};

// Anim is the clock of a map's tile animation. The loader has already painted
// the first frame of every animated cell and kept the stack that made it; the
// view asks this once a frame and a cell is repaired only when its frame moved.
export type Anim = {
  // cells is how many cells of the map animate, which is what a browser test
  // reads to prove the tileset's frames were found at all.
  cells: number;
  // tick advances the clock to a time in ms and repairs every cell whose frame
  // moved. True means the map changed and the window on screen is stale.
  tick(time: number): boolean;
};

// gidOf is the tile id of one map cell: the flip bits live in the top three
// bits and are not part of the tileset index.
export function gidOf(cell: number): number {
  return cell & 0x1fffffff;
}

// A Surface is one prerendered canvas of the map and the scroll factor it is
// copied at.
export type Surface = {
  sx: number;
  sy: number;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
};

// PaintKit is everything that draws one map: the canvases, the one lookup from a
// gid to what it looks like, and the stack of paints each animated cell keeps.
export type PaintKit = {
  paints: Surface[];
  paintFor(factor: { sx: number; sy: number }): Surface;
  blit(
    target: CanvasRenderingContext2D,
    gid: number,
    dx: number,
    dy: number,
    alpha: number,
  ): AnimOp | null;
  paint(target: CanvasRenderingContext2D, layer: any, data: number[]): void;
  layerNames: Map<string, { ctx: CanvasRenderingContext2D }>;
  cells: Map<string, AnimCell>;
  animated: Set<string>;
};

// lookupOf is the one lookup per gid, built before the draw: the atlas frame of
// a cell, or the tileset that holds it and its place in that sheet. A floor of a
// thousand cells asks once per gid instead of scanning the atlas and the tilesets
// per cell. A gid this map can not draw is left out of the table.
function lookupOf(
  atlas: { image: string; frames: Map<number, any> } | null,
  atlasImage: HTMLImageElement | null,
  sets: TileSet[],
): (gid: number) => { frame: any; set: TileSet | null } | null {
  const draw: ({ frame: any; set: TileSet | null } | null)[] = [];
  return (gid: number) => {
    if (draw[gid]) return draw[gid];
    const frame = atlasImage && atlas ? atlas.frames.get(gid) || null : null;
    let set: TileSet | null = null;
    if (!frame)
      for (const one of sets)
        if (gid >= one.firstgid && (!set || one.firstgid > set.firstgid)) set = one;
    const hit = frame || set ? { frame, set } : null;
    draw[gid] = hit;
    return hit;
  };
}

// paintKit builds the drawing half of a load. The canvases come one per distinct
// scroll factor, the factor 1 canvas first: a map that names no parallax layer
// asks for exactly one, so the usual map pays one canvas and one copy. The
// canvases are padded to the whole map rather than to the window: a factor below
// 1 moves slower than the camera, so a slow layer runs out of paint at the far
// edge unless the paint is held at the map's own size and the copy is clamped to
// it, so the edge of a slow layer never shows a band the map does not have.
export function paintKit(opts: {
  px: number;
  py: number;
  width: number;
  height: number;
  tw: number;
  th: number;
  atlas: { image: string; frames: Map<number, any> } | null;
  atlasImage: HTMLImageElement | null;
  sets: TileSet[];
}): PaintKit {
  const { px, py, width, height, tw, th, atlas, atlasImage, sets } = opts;
  const paints: Surface[] = [];
  const paintFor = (factor: { sx: number; sy: number }) => {
    let one = paints.find((p) => p.sx === factor.sx && p.sy === factor.sy);
    if (one) return one;
    const canvas = document.createElement('canvas');
    canvas.width = px;
    canvas.height = py;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no 2d context');
    ctx.imageSmoothingEnabled = false;
    one = { sx: factor.sx, sy: factor.sy, canvas, ctx };
    paints.push(one);
    return one;
  };
  // The canvas of each named layer, so a script's repaint reaches the layer it
  // named and not whichever canvas happened to be the floor. A canvas is made
  // the first time a layer asks for it, so a map whose backdrop comes first gets
  // its canvases in that order and the backdrop is drawn under the floor rather
  // than over it.
  const layerNames = new Map<string, { ctx: CanvasRenderingContext2D }>();
  const lookup = lookupOf(atlas, atlasImage, sets);

  // Every painted cell of a canvas keeps the stack of paints that made it, in
  // paint order, and a cell some layer animates is marked. A repair clears the
  // cell and replays its stack with the animation's current frame, so the floor
  // under a torch comes back and a second animated layer over it is not lost.
  // The stack is built whether or not the map animates, because an animated
  // layer may be painted after a still one; only the marked cells are handed to
  // the clock, and an unmarked cell is dropped once the map is painted.
  // A map whose tilesets carry no animation is painted as it always was: the
  // table is only built when some gid of some sheet can change frame.
  const animates = sets.some((set) => set.anim.size > 0);
  const cells = new Map<string, AnimCell>();
  const animated = new Set<string>();
  // The key of a cell names its canvas, so a cell of the floor and a cell of the
  // overhead band are the same coordinates and never the same entry.
  const canvasName = new Map<CanvasRenderingContext2D, string>();
  const cellKey = (target: CanvasRenderingContext2D, i: number) => {
    let name = canvasName.get(target);
    if (!name) {
      name = 'c' + canvasName.size;
      canvasName.set(target, name);
    }
    return name + ':' + i;
  };

  // blit draws one cell at a pixel: the one copy of "what a tile looks like", used
  // by the whole-layer paint and by `repaint`, so a script's cell cannot be drawn
  // by a second renderer that disagrees.
  const blit = (
    target: CanvasRenderingContext2D,
    gid: number,
    dx: number,
    dy: number,
    alpha: number,
  ): AnimOp | null => {
    const { frame, set } = lookup(gid) || { frame: null, set: null };
    if (!frame && !set) return null;
    target.globalAlpha = alpha;
    if (frame) {
      const op: AnimOp = { image: atlasImage as HTMLImageElement, ...frame, alpha };
      target.drawImage(op.image, op.sx, op.sy, op.w, op.h, dx, dy, tw, th);
      return op;
    }
    const index = gid - set.firstgid;
    // A gid past the end of the sheet has no picture; the loader has always drawn
    // one blank, and a repaint must not read past the tileset either.
    if (set.tiles && index >= set.tiles) return null;
    const sx = set.margin + (index % set.columns) * (set.tileWidth + set.spacing);
    const sy = set.margin + Math.floor(index / set.columns) * (set.tileHeight + set.spacing);
    const op: AnimOp = { image: set.image, sx, sy, w: set.tileWidth, h: set.tileHeight, alpha };
    target.drawImage(set.image, sx, sy, set.tileWidth, set.tileHeight, dx, dy, tw, th);
    const list = set.anim.get(index);
    if (list) {
      // The cycle of rectangles, resolved once, so a repair or a repaint is a
      // drawImage and never another read of the sheet.
      op.frames = list.map((one) => ({
        sx: set.margin + (one.tileid % set.columns) * (set.tileWidth + set.spacing),
        sy: set.margin + Math.floor(one.tileid / set.columns) * (set.tileHeight + set.spacing),
      }));
      op.runs = list.reduce((runs: number[], one) => {
        runs.push((runs[runs.length - 1] || 0) + one.duration);
        return runs;
      }, []);
    }
    return op;
  };

  const paint = (target: CanvasRenderingContext2D, layer: any, data: number[]) => {
    const opacity = layer.opacity === undefined ? 1 : Number(layer.opacity);
    const alpha = Number.isFinite(opacity) ? clamp(opacity, 0, 1) : 1;
    const count = Math.min(data.length, width * height);
    for (let i = 0; i < count; i++) {
      const gid = gidOf(Number(data[i]) || 0);
      if (!gid) continue;
      const dx = (i % width) * tw;
      const dy = Math.floor(i / width) * th;
      const op = blit(target, gid, dx, dy, alpha);
      target.globalAlpha = 1;
      if (!op || !animates) continue;
      const at = cellKey(target, i);
      const cell = cells.get(at);
      if (cell) cell.ops.push(op);
      else cells.set(at, { ctx: target, x: dx, y: dy, ops: [op] });
      // The gid animates: its cell is marked and this paint is the op the
      // clock keeps replacing. The frame list was resolved in `blit`, so a
      // repair is a drawImage and never a second read of the tileset.
      if (op.frames && op.runs) animated.add(at);
    }
    target.globalAlpha = 1;
  };

  return { paints, paintFor, blit, paint, layerNames, cells, animated };
}

// frameAt is the index of the frame an animation is on at a time in ms: the
// cycle of the op's own runs, with runs being the end of each frame.
function frameAt(op: AnimOp, time: number): number {
  if (!op.runs || !op.runs.length) return 0;
  const total = op.runs[op.runs.length - 1];
  const phase = ((time % total) + total) % total;
  let frame = 0;
  while (frame < op.runs.length - 1 && phase >= op.runs[frame]) frame++;
  return frame;
}

// repaintCell clears one cell and replays the stack that made it, with every
// animated op on the frame it is due: the floor under a torch comes back and a
// second animated layer over it is not lost.
function repaintCell(cell: AnimCell, time: number, drawW: number, drawH: number): void {
  cell.ctx.clearRect(cell.x, cell.y, drawW, drawH);
  for (const op of cell.ops) {
    cell.ctx.globalAlpha = op.alpha;
    let sx = op.sx;
    let sy = op.sy;
    if (op.frames && op.runs) {
      const frame = frameAt(op, time);
      sx = op.frames[frame].sx;
      sy = op.frames[frame].sy;
    }
    cell.ctx.drawImage(op.image, sx, sy, op.w, op.h, cell.x, cell.y, drawW, drawH);
  }
  cell.ctx.globalAlpha = 1;
}

// animClock is the animation of one map: the cells that change, the frame each
// one showed last, and the cycle of the op that moves. A cell with a stacked
// still paint is replayed whole, so the repair never leaves a hole.
export function animClock(cells: AnimCell[], drawW: number, drawH: number): Anim {
  const shown = new Map<AnimCell, number>();
  return {
    cells: cells.length,
    tick(time: number): boolean {
      if (!cells.length) return false;
      let moved = false;
      for (const cell of cells) {
        // The frame each animated op is on, and the cell's paint is the stack
        // with every animated op on its current frame.
        let frameOf = 0;
        for (const op of cell.ops) {
          if (!op.runs) continue;
          frameOf = frameOf * 64 + frameAt(op, time);
        }
        if (shown.get(cell) === frameOf) continue;
        shown.set(cell, frameOf);
        repaintCell(cell, time, drawW, drawH);
        moved = true;
      }
      return moved;
    },
  };
}
