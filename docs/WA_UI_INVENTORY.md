# WA.ui: what the scripting host exposes today (#9)

Written before any feature code, as the issue asks: the inventory first, then
only the subset that can be defended. Line numbers are against `30f549d`.

The bridge is a closed set. `static/script-host.js:474` builds `WA` from the
members under it and `:711` hands it to the map script. There is no `ui` key
anywhere in that object, so every member below is a `TypeError` in the frame the
moment a ported map calls one. The page's end of the same channel is the closed
table `ScriptSink` in `client/src/scripthost.ts:284` and the closed ladder
`HANDLERS` at `client/src/scripthost.ts:401`; a kind that is not in `HANDLERS`
is dropped at `:562` after an `Object.hasOwn` check.

Members are named as the WorkAdventure map-scripting UI reference names them.

| member | verdict | where it stands today |
|---|---|---|
| `WA.ui.openPopup(target, message, buttons)` | missing | no `ui` key (`static/script-host.js:474`). The nearest thing a map has is the nav offer, `client/src/roomworld.ts:156` `paintNav`, which is one link and never a message. The map-side anchor a WA popup needs (a named Tiled rectangle) is not carried either: `client/src/world.ts:118` `World` holds no object list, and `zoneObjects` at `:487` keeps only the objects whose properties make them zones |
| `WA.ui.registerMenuCommand(descriptor, options)` | missing | the menu bar is a fixed table of five slots, `client/src/menu.ts:11` `MENUS`, painted by `menuSet` at `:40` and wired once by `wireMenuBar` at `:129` (called from `client/src/boot.ts:743`). No row can be added and none can be taken away |
| `WA.ui.getMenuCommand(key)` | missing | same table: a `Promise<Menu>` over a UI this tree does not hold would resolve to nothing |
| `WA.ui.modal.openModal({src,...})` / `closeModal()` | missing, and refused | the frame it names is a third-party document. That is the `frame-src` decision (`main.go:658` `frame-src 'self'`, pinned by `csp_test.go:22`) and the beacon argument #145 already recorded in `NAV_CONTROLS.md:79` |
| `WA.ui.website.open/close/getAll/getById` | missing, and refused | the same third-party frame, the same decision |
| `WA.ui.displayActionMessage({message, callback})` | missing, and refused | it is a global space-bar callback, and space is a walk key here (`client/src/keys.ts:41` `MOVE_DEFAULT`, `:50` `NAMED_MOVE` holds `' '`). A page that ate the guest's space bar for a map callback would be taking a walking key, which is the one thing `WA.controls` refuses to do (`NAV_CONTROLS.md:52`) |
| `WA.ui.banner.openBanner` / `closeBanner` | missing | no banner surface. `client/src/roomworld.ts:179` `paintHold` is the one status line over the map and it belongs to the walk-key hold |
| `WA.ui.actionBar.addButton` / `removeButton` | missing | the status line's buttons are this page's own (`static/index.html:264`); there is no map-button surface to add to |
| `WA.ui.playVideo(videoUrl, config)` | missing | no video-as-avatar: the stage draws camera tracks and the map draws avatars |
| `WA.iframeId` | missing, and refused | it names the id of a ui iframe, and the iframes are refused above |

## What this build can take, and why

The test a UI member has to pass here is the one the rest of the scripting API
passes: the page builds it from DOM of its own making (never markup a map
chose), the page owns its lifetime, and a map that does not use it costs
nothing at all.

TAKE: a message box and one menu row.

- `WA.ui.openPopup(message, {buttons, link})` becomes a panel this page
  constructs: a text node, page-made buttons, and at most one link held to the
  existing scheme allowlist. WorkAdventure's first argument is a Tiled
  rectangle the popup is anchored to; this tree does not carry object geometry
  into the client, so the panel is placed over the map and not on a rectangle,
  and a map that passes one keeps working with the argument ignored.
- `WA.ui.registerMenuCommand(text, {callback})` becomes one row under a slot
  this page already has, returning a handle whose `remove()` drops it. The
  callback stays inside the frame: a click posts a message and the frame calls
  the map's function, so a map's code never runs in this page.
- Both live and die with the frame: `host.close()` on a reload takes the row
  and the panel with it, which is what "exists only until the map is unloaded"
  means in WA.

REFUSE: every iframe member (the modal, the websites). Same reasons as #145 and
`NAV_CONTROLS.md:79`; nothing here changes that.

REFUSE: `displayActionMessage`, because space bar is a walk key and the walk is
the product.

NOT APPLICABLE: `actionBar`, `banner`, `playVideo`, `WA.iframeId`. There is no
surface to attach them to, and a silent no-op would be a lie about a UI this
tree does not have. They stay absent, and a map that calls one gets a TypeError
in its own frame's console, which is where a broken bridge already reports.

## The subset the implementation commit adds

`WA.ui.openPopup`, `WA.ui.closePopup` and `WA.ui.registerMenuCommand`, in one
page-side module (`client/src/uiapi.ts`), carrying the same wire discipline as
`WA.nav`: a bounded message kind at each end, a URL through the one allowlist
`navUrl` in `client/src/bounds.ts:237` (imported, never copied a third time),
and a cap on how many panels and rows one map may hold at once.
