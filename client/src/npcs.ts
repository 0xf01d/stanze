/*
 The figures a map's script asks for, placed on the map.

 `WA.room.addNpc(id, name, x, y)` is a request, not an authority: the script is a
 file a map names and can be wrong, and the coordinates it writes are its own
 opinion. This module is the second half of that request — the point where a
 recorded request becomes a place on the map — and it is pure number and string
 work so the bounds can be checked without a canvas.

 The bounds, in the order they are applied:

 - a place that is not a finite number drops the figure: a script that writes
   `NaN` asked for no place at all, and a guess would put a figure somewhere the
   author never named;
 - a place is rounded and clamped to the map, so no script can draw a figure off
   the edge of the room or in the void past it;
 - at most `NPC_MAX` figures, and one figure per id and per square: two on one
   square draw as one, so the second is dropped rather than hidden;
 - a square a guest is standing on is never claimed. The caller passes the cells
   the guests occupy and a figure that lands on one is dropped, so a script can
   not stand a figure inside a person;
 - the id is slugged to `[a-z0-9-]` exactly as the host slugs it, so one figure
   is one record on both sides of the channel;
 - the name is script-supplied text and is cleaned the way a chat line is:
   control characters out, trimmed, cut to the host's own size, and the id when
   nothing is left.

 The key a figure is drawn under carries NPC_KEY. Guest ids are twelve hex
 characters and the own avatar is `self`, so no figure can take a guest's key,
 no guest's frame can overwrite a figure, and a figure is never mistaken for a
 person by the proximity rule.
*/

// NPC_MAX is the host's ceiling, imported rather than written again: the record
// and the draw read one script's request and must agree on it, or a figure the
// host kept is one the draw refuses without either side saying so. It is
// re-exported because this module is the one that names a figure's bounds.
import { NPC_MAX } from './scripthost.js';
export { NPC_MAX };

// NPC_KEY is the prefix of every figure's avatar key. It holds a character no
// guest id can carry, so the two namespaces can not meet.
export const NPC_KEY = 'npc:';

// NPC_ID_MAX and NPC_NAME_MAX are the host's sizes (src/scripthost.ts): a
// figure's id and name are the same strings on both sides of the channel or a
// test can not tell one from the other.
const NPC_ID_MAX = 24;
const NPC_NAME_MAX = 24;

// One figure, as the view draws it: a fixed place on the map, the name a script
// gave it, and the avatar key it is drawn under.
export type NpcSpot = {
  key: string;
  id: string;
  name: string;
  x: number;
  y: number;
};

// npcCell is the square a place is on, rounded the way the draw rounds it. It is
// the key a guest's own square is held under, so the two tests agree.
export function npcCell(x: number, y: number): string {
  return Math.round(Number(x) || 0) + ',' + Math.round(Number(y) || 0);
}

// npcSlug is the id normalisation of the host, repeated: lowercase, everything
// outside `[a-z0-9-]` collapsed to one dash, the dashes at either end dropped so
// two spellings of one name do not become two keys, and cut to the host's size.
function npcSlug(raw: unknown): string {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, NPC_ID_MAX);
}

// npcName cleans a script-supplied name: control characters out, trimmed, cut
// to the host's size, and the id when nothing readable is left.
function npcName(raw: unknown, id: string): string {
  if (typeof raw !== 'string') return id;
  const clean = raw
    .replace(/[\p{C}]/gu, '')
    .trim()
    .slice(0, NPC_NAME_MAX)
    .trim();
  return clean || id;
}

// npcSpots turns what the host recorded into the list the view draws.
//
// `asked` is `host.npcs()`: untrusted in shape as well as in content, because a
// host that is replaced or a record that is edited is not this module's
// business to trust. `map` is the map's size in pixels; `held` is the set of
// cells (npcCell) a guest stands on.
export function npcSpots(
  asked: unknown,
  map: { width: number; height: number },
  held: Set<string>,
): NpcSpot[] {
  const out: NpcSpot[] = [];
  if (!Array.isArray(asked)) return out;
  const width = Number(map && map.width);
  const height = Number(map && map.height);
  // A map with no size is a map that is not loaded: nothing is drawn, rather
  // than everything piled on the origin.
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return out;
  const ids = new Set<string>();
  const cells = new Set<string>();
  for (const one of asked) {
    if (out.length >= NPC_MAX) break;
    if (!one || typeof one !== 'object') continue;
    const record = one as Record<string, unknown>;
    const id = npcSlug(record.id);
    // An id that slugs to nothing is a figure with no name to draw under and no
    // key to keep it apart from the next one.
    if (!id || ids.has(id)) continue;
    // The host records a number or refuses the message, so a record whose place
    // is anything else did not come from the host: `[]` and `''` both coerce to
    // a number, and neither is a place a script named.
    if (typeof record.x !== 'number' || typeof record.y !== 'number') continue;
    const x = record.x;
    const y = record.y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const px = Math.round(Math.max(0, Math.min(width, x)));
    const py = Math.round(Math.max(0, Math.min(height, y)));
    const cell = npcCell(px, py);
    // Two figures on one square draw as one, and a square a guest holds is the
    // guest's: a script can not stand a figure on either.
    if (cells.has(cell) || (held && held.has(cell))) continue;
    ids.add(id);
    cells.add(cell);
    out.push({ key: NPC_KEY + id, id, name: npcName(record.name, id), x: px, y: py });
  }
  return out;
}
