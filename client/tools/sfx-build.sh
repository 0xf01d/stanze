# sfx-build.sh — turn the public-domain source files into the shipped cues.
#
# Two CC0 sets from OpenGameArt, no attribution required, recorded rather than
# synthesised:
#
# UIS    "UI Sounds" by HaelDB            CC0   opengameart.org/content/ui-sounds-0
# UISFX  "UI SFX Set" by Kenney Vleugels   CC0   opengameart.org/content/51-ui-sound-effects-buttons-switches-and-clicks
#
# The mapping is by MEASURED character, not by filename: every source was
# profiled for spectral centroid, attack and decay, and each event took the
# source that fits it. See `docs/SFX.md`.
#
# Loudness is normalised to -18.3 dBFS peak, the same as the cues this
# replaced, because `playSfx` scales by SFX_RATE and a louder file would have
# made the overhaul a volume jump.
#
# Usage:  bash client/tools/sfx-build.sh <dir-with-sources>
# The sources are not vendored: they are 1.4 MB of WAV and CC0, and fetching
# them is one line each.
#

set -eu

SRC="${1:?usage: sfx-build.sh <dir with UIS/ and UISFX/ extracted>}"
OUT="$(dirname "$0")/../../static/sfx"
mkdir -p "$OUT"

# cue:source
MAP="
joined:UIS/#5.wav
left:UIS/#8.wav
unmuted:UISFX/switch16.wav
muted:UISFX/switch24.wav
hammer:UIS/#2.wav
timp:UIS/#7.wav
knock:UIS/#3.wav
raisehand:UIS/#1.wav
msg:UIS/#9.wav
lost:UIS/#6.wav
"

for pair in $MAP; do
  name="${pair%%:*}"
  file="${pair#*:}"
  tmp="$(mktemp -d)"
  # Trim the leading silence some of these recordings carry, so a cue lands on
  # the event rather than a beat after it.
  ffmpeg -y -v error -i "$SRC/$file" \
    -af "silenceremove=start_periods=1:start_silence=0.01:start_threshold=-50dB" \
    -ar 48000 -ac 1 "$tmp/trim.wav"

  # Normalise on the MEASURED peak. A fixed `volume=-18.3dB` is a shift, not a
  # normalisation: it only lands on the target if the source already peaked at
  # 0 dBFS, and these peak anywhere from -1 to -36, so the first pass shipped
  # cues 13 dB apart from each other.
  peak=$(ffmpeg -v info -i "$tmp/trim.wav" -af volumedetect -f null - 2>&1 \
    | grep max_volume | awk -F': ' '{print $2}' | awk '{print $1}')
  gain=$(awk -v p="$peak" 'BEGIN{printf "%.2f", -18.3 - p}')

  ffmpeg -y -v error -i "$tmp/trim.wav" -af "volume=${gain}dB" \
    -c:a libopus -b:a 72k -ar 48000 -ac 1 "$OUT/$name.ogg"
  ffmpeg -y -v error -i "$tmp/trim.wav" -af "volume=${gain}dB" \
    -c:a libopus -b:a 72k -ar 48000 -ac 1 -f webm "$OUT/$name.webm"
  rm -rf "$tmp"
  echo "$name  <- $file  (${gain} dB)"
done

# The loudness pass is per file, so measure what actually landed rather than
# trusting the filter: `volume=-18.3dB` normalises the PEAK only if the source
# peaked at 0 dBFS, and these do not. Loudness is the one thing a guest notices
# as "wrong" without being able to name it, so it is read back here.
echo
echo "measured peak per cue (should all be about -18.3 dB):"
for pair in $MAP; do
  name="${pair%%:*}"
  peak=$(ffmpeg -v info -i "$OUT/$name.ogg" -af volumedetect -f null - 2>&1 | grep max_volume | awk -F': ' '{print $2}')
  echo "  $name $peak"
done
