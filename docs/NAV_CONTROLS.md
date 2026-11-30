# WA.nav and WA.controls: what stands, what this build refuses (#10)

Written before any feature code, per the issue's order: the inventory first,
then only the subset that can be defended. Line numbers are against `244f16c`.

The bridge is a closed set: `static/script-host.js:407` builds `WA` from the
members named under it and hands it to the script at `:559`. A member that is
not there is a `TypeError` in the frame's own console, so "absent" below means
"a map ported from WorkAdventure throws at the call". The page's end of the
same channel is the one closed table `ScriptSink` in `client/src/scripthost.ts:251`
and the one `HANDLERS` table at `:341`.

## WA.nav

| member | verdict | where it stands today |
|---|---|---|
| `WA.nav.openTab(url)` | **absent** | no `nav` key under `static/script-host.js:407`; no page-side module. The nearest thing a map has is a zone's `exitUrl`, which moves the guest to another *map of the room* and never the room (`client/src/room/roomworld.ts` `door`), and never out of this origin |
| `WA.nav.goToRoom(room)` | **present, as the door's own move, part kind only** | a script's id goes to `client/src/worky/navapi.ts` `goToRoom`, bounded by `ROOM_RE`, and on to `client/src/room/roomworld.ts` `walkToPart`: the map it names must be a part of the room the guest is already in, moved by `movePart`. A name the page reads as a room (`conference.tmj`) or as no map at all is a counted refusal, and nothing leaves the room |
| `WA.nav.openCoWebSite` / `closeCoWebSite` / `getCoWebSites` | **absent, and refused** | there is no co-website and there will be none: the policy names one frame and it is this origin's (`main.go:658` `frame-src 'self'`), and the only frame the page makes is the script bridge itself (`client/src/scripthost.ts:308`) |
| `WA.nav.goToPage`, `goToLogin` | **absent, out of scope** | `goToPage` unloads this page for a URL a map chose; `goToLogin` needs an identity provider, which #39 declined. Neither is in this issue's scope and neither is taken |

## WA.controls

| member | verdict | where it stands today |
|---|---|---|
| `disablePlayerControls` / `restorePlayerControls` | **absent; the substrate is there** | the walk keys are one set on the view (`client/src/world.ts:447` `held`), fed by the keyboard at `:721` and the touch pad at `:569`, and spent by `Walker.step` at `:272`. Nothing reads a "movement is off" flag, because there is none |
| `disableWebcam` / `disableMicrophone` / `turnOffWebcam` / `turnOffMicrophone` | **absent** | the guest's own toggles: `client/src/boot.ts:946` and `:951` wire the two buttons, and `client/src/media.ts:106` `ask()` is what actually opens a device |
| `disablePlayerProximityMeeting` / `restore` | **absent** | the talk rule is one function, `client/src/proximity.ts:49` `judge()` |
| `disableScreenSharing` / `restore` | **absent** | `client/src/screen.ts:33` `startShare()`, wired at `client/src/boot.ts:941` |
| `disableMapEditor` / `restore` | **not applicable** | this tree has no map editor to disable |
| `disableInviteButton` / `restore` | **not applicable** | there is no invite button; the room link is copied from `client/src/boot.ts:978` |
| `disableRoomList` / `restore` | **not applicable** | there is no room list; a room is joined by its link |
| `disableWheelZoom` / `disableRightClick` / `restore` | **not applicable** | there is no wheel zoom, and no right-click-to-move: the only pointer gesture on the map is a left drag to look around (`client/src/world.ts:589` `startPan`) |
| `WA.camera.*` (camera lock) | **absent, and refused** | the camera is the follow camera plus a drag, and a walk key is what puts it back (`client/src/world.ts:657` `panTo`, `:670` `panBack`, `:842` the camera of the frame) |

## What this build does with each

The five tests a control has to pass are the issue's: (a) time-bounded,
(b) self-restoring, (c) capped, (d) unable to take away leaving the room or
closing the page, (e) visibly indicated.

**TAKE, with a cap: `disablePlayerControls` / `restorePlayerControls`.** It is
the one control whose whole state is this page's: the walk keys. It is bounded
by a deadline the page owns and enforces from its own frame loop, so it restores
itself even if the script that asked has thrown; a second hold inside the rest
window is refused, so a script can not hold movement off for the whole call; the
leave button, the tab and the page's own frame are untouched, so (d) holds; and
the held state is a banner over the map that counts the seconds down, so (e)
holds. Nobody else can be made to move differently by it: it is this guest's own
keys.

**REFUSE: the device and speech controls** (`disableWebcam`,
`disableMicrophone`, `turnOffWebcam`, `turnOffMicrophone`, `disableScreenSharing`,
`disablePlayerProximityMeeting` and their restores). **(b) fails and that is
fatal.** A camera, a microphone and a screen share are states the guest owns and
can flip themselves at any moment; a page that "restores" one on a timer is
either fighting the guest's own toggle or turning a microphone back on that
someone deliberately muted, and neither is a restore. A hold that is not
self-restoring is a script that can silence a guest for the rest of the call,
which is the shape this tree refuses everywhere else. Proximity meeting is the
sharpest case: it is the product, and a guest cannot tell a script holding their
voice from a broken room. A map that wants a quiet area already has the
author's word for it — a `silent` zone kind, or a meeting zone
(`client/src/zones.ts:24` `ZONE_KINDS`), decided when the map is authored rather
than by a script at run time.

**REFUSE: `WA.camera.*`.** A lock is a camera the guest can not take back, and
the tree already promises the opposite in one line: a walk key is a walk and the
the map comes back under the avatar (#20, `client/src/world.ts:812`). A script that
pinned the camera could point it away from the guest's own avatar — the guest
would lose the one thing that says where they are — and WorkAdventure's camera
API defines no visible indication to make that honest. It also collides head on
with the drag, which is the camera decision this tree already shipped.

**NOT APPLICABLE**: the six members that name a UI this tree does not have (map
editor, invite button, room list, wheel zoom, right-click move). Nothing to
disable, nothing to lie about.

## The iframe, refused in writing

`WA.nav.openCoWebSite` and every area that frames a third-party page are
**refused**, per #145 ("DECLINE the iframe, TAKE the link"). The reasons are the
policy and the beacon: a frame of someone else's page needs `frame-src` widened
past `'self'` (`main.go:658`, and `csp_test.go:22` pins it), and it makes every
guest's browser fetch a URL the operator does not control on entering a room —
a report of who is in the room and when, which is exactly the metadata the relay
is built not to keep. What a map author actually wanted from it (a link on a
zone) is served by `WA.nav.openTab` below, which costs no policy change and no
silent fetch.

## The web page on an area: the shape (#48)

The panel #12's decision left as work is the talk side of one map property. It is
author word to runtime field, once, and it lives in the zone the loader already
builds — no second zone reader, no second allowlist:

| author word | source | runtime field | rule |
| --- | --- | --- | --- |
| `openWebsite` | a Tiled object's property bag (`map.ts` `zoneObjects`), a `.wam` area's bag (`wamZones`), or a sidecar `<room>.zones.json` entry | `Zone.page` | read through `bounds.ts` `navUrl` at load; a URL it refuses is no field at all, silently |
| `openWebsiteTrigger` | the same three | `Zone.pageTrigger` | `onaction` means `'action'`, anything else (including absent) `'enter'` |

```ts
// zones.ts, the two fields the zone carries
page?: string;                       // canonical http(s) URL, the form navUrl answered
pageTrigger?: 'enter' | 'action';    // 'enter' is WorkAdventure's default
```

- **The allowlist is `navUrl` and nothing else.** `http`/`https`, a host, no
  credential, no whitespace, at most `NAV_URL_MAX`. A map ported from
  WorkAdventure usually carries a `{{{ variable }}}` placeholder here, which
  `navUrl` refuses because it has no scheme: those areas stay plain zones, which
  is the degradation the issue asks for, with no console line at all. The same
  rule means a bare path (`/world/board.html`) is refused too — a map must name
  the absolute URL of its page, the way it names the absolute URL of a link.
- **Nothing of another origin is ever framed.** `cspPolicy` keeps
  `frame-src 'self'` and the COEP header keeps `require-corp`, so a panel frame
  is a document of this origin's and nothing else (`sidepanel.ts` `pageOwn`). An
  area naming another site gets the panel's offer row: the host, and a button the
  guest presses, which opens exactly `(url, '_blank', 'noopener,noreferrer')` —
  the same call `navapi.ts` makes. Entry alone opens no window, so a map still
  cannot pop a tab or learn that a guest arrived.
- **The panel is a sibling of the canvas**, inside `#world-view`, and it is
  opened by the zone boundary the door already hangs on (`roomworld.ts`
  `pagesOn`): enter opens, leave closes, a room left empties it, and a map
  reloaded under a running room starts from an empty panel.
- **One page per zone, one zone per page.** A guest standing in two areas that
  both name a page sees both, as tabs, and a zone they walk back into gets the
  page it had: the frames stay mounted and are hidden rather than removed.
- **`onaction` opens nothing by itself.** The URL is kept so the tab bar and the
  map's own script see it, but this build implements the enter trigger only; an
  area that asked for a key press is an area with no panel until that mode is
  built, which is a smaller lie than opening it on a walk.

A map that names no page carries no field, draws no panel node and costs one
lookup per map load.

## What is left to build

1. `WA.nav.openTab(url)`: an allowlist of `http`/`https` and nothing else
   (`javascript:`, `data:`, `file:`, `blob:`, a relative path and a URL carrying
   credentials are all refused, never repaired), `window.open(url, '_blank',
   'noopener,noreferrer')`, and the tab opens **only on a click the guest
   makes**. A script's request arms a visible invitation; it never opens a tab
   by itself and never on load, so a map can not pop a window, or report that a
   guest arrived, without that guest choosing it.
2. `WA.nav.goToRoom(room)`: the id is matched against `config.ts` `ROOM_RE`
   and never repaired, and it goes through the same door a map's `exitUrl` uses:
   the map it names is a part of the room the guest is already in, and the room
   is never left.
3. `WA.controls.disablePlayerControls` / `restorePlayerControls`, capped, with
   the banner above.

Every one of the three is a new message kind, so each is bounded at both ends:
`client/src/bounds.ts` on the page side and the frame's own copy in
`static/script-host.js` (the copy is load-bearing: an opaque origin can not
import a module), with a Go test holding the two copies to one value.

`WA.nav.closeCoWebSite`, `getCoWebSites`, `goToPage` and `goToLogin` stay absent
and are not part of this work: the first three need the co-website this build
refuses, and the last needs the identity provider #39 refused.
