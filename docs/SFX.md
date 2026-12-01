# Sound cues

The room's cues are **real recordings**, not synthesised: two CC0 packs from
OpenGameArt. Nobody has to be credited, and nobody's product is being imitated.

| dir | pack | by | licence |
| --- | --- | --- | --- |
| `UIS` | [UI Sounds](https://opengameart.org/content/ui-sounds-0) | HaelDB | CC0 |
| `UISFX` | [UI SFX Set](https://opengameart.org/content/51-ui-sound-effects-buttons-switches-and-clicks) | Kenney Vleugels (kenney.nl) | CC0 |

Neither pack is vendored: they are a few MB of WAV and one `curl` each.

## Rebuilding

```sh
# fetch and unpack the two packs into one directory as UIS/ and UISFX/
bash client/tools/sfx-build.sh /path/to/sources
```

The script trims leading silence, normalises each cue on its **measured** peak,
and encodes Ogg and WebM Opus. `client/tools/sfx-loudness-test.mjs` holds the
result.

## The mapping

Each event took the source whose *measured* character fits it, not the source
whose filename sounded right. Every candidate was profiled for spectral
centroid, attack time and decay:

| cue | source | centroid | why |
| --- | --- | --- | --- |
| `joined` | UIS #5 | 873 Hz | warm, mid, rises into the room |
| `left` | UIS #8 | 847 Hz | the same family, lower energy |
| `unmuted` | UISFX switch16 | bright | a switch: it should read as a click, not a chime |
| `muted` | UISFX switch24 | bright | and its partner, duller |
| `hammer` | UIS #2 | 546 Hz | the lowest of the pack: closing |
| `timp` | UIS #7 | 658 Hz | opening again |
| `knock` | UIS #3 | 755 Hz | a soft body, no tick |
| `raisehand` | UIS #1 | 1493 Hz | the only one that rings on |
| `msg` | UIS #9 | 2197 Hz | small and high, the quietest thing in the room |
| `lost` | UIS #6 | 1055 Hz | loops as a bed under an outage |

The microphone pair is the one deliberate exception to "one palette": a mic
toggle is a switch, and a switch that chimes like a doorbell reads as broken.
They come from the crisp set and are the only bright cues in the room.

## Loudness

Every cue peaks at **-18.3 dBFS**, which is what the cues this replaced peaked
at. `playSfx` scales by `SFX_RATE` (0.35), so a cue normalised to -1 dBFS would
play 17 dB louder than the room ever was — the overhaul would have been a volume
jump rather than a change of sound.

`sfx-loudness-test.mjs` pins it: every shipped cue must land within 1.5 dB of
that peak, so a re-encode from a hotter master is caught rather than shipped.
