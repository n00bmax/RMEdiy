/* Channel lists and names, and which two channels are one stereo pair. */

/* A converter's channels are not in TotalMix's channel list, because they do
 * not come from TotalMix at all - RMEdiy polls the unit over MIDI-over-MADI
 * and folds the result into the same meter map. They still have to be
 * channels here, or they are meter keys nothing can name, pick or draw: the
 * picker lists channels, the walls resolve a key through one, and the strips
 * are built from them.
 *
 * So they are synthesised from whatever meter keys are present, on the same
 * "create it when you see it" rule TotalMix channels follow. The bus is its
 * own value rather than in/pb/out, so a bus filter cannot sweep a converter
 * input in with a TotalMix one - they are different desks.
 */
function madiChannelsFromMeters() {
  const out = [];
  for (const key of Object.keys(state.meters || {})) {
    if (!key.startsWith("madi/")) continue;
    const parts = key.split("/");          // madi/<model>/<device>/<ad|da>/<n>
    if (parts.length !== 5) continue;
    const [, model, device, side, n] = parts;
    // gr/<n> is an A/D channel's limiter gain reduction, published beside
    // the levels; it is not a channel, and as one it came out as a second
    // "Out N" carrying a gain-reduction figure as its level.
    if (side !== "ad" && side !== "da") continue;
    // The MADI channel this one replaces in the stream, where the server
    // worked it out. Carrying it in the name is what lets somebody match a
    // converter input against the desk strip it arrives on - "ADI-8 QS In 1"
    // and "MADI 33" are the same signal, and nothing on screen said so.
    const unit = madiUnitFor(`${model}/${device}`);
    const first = unit?.madi_first || 0;
    const ch = Number(n) + 1;
    out.push({
      key,
      name: `${unit?.model || `MADI ${model}/${device}`} ` +
        (unit?.report?.[`${side}_names`]?.[Number(n)] || `${side === "ad" ? "In" : "Out"} ${ch}`) +
        (first ? ` \u00b7 MADI ${first + Number(n)}` : ""),
      bus: "madi",
      type: side === "ad" ? "input" : "output",
      index: Number(n),
      level: 0, pan: 0, mute: false, solo: false,
      // There is no fader behind these: the unit reports a meter and nothing
      // that moves it, so nothing should offer one.
      readonly: true,
    });
  }
  out.sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
  return out;
}
/* What names a converter in meter keys, and in the device list. The server adds
 * the MIDI port when two units share a model and a device id. */
const madiKeyOf = (unit) => unit?.key || `${unit?.model_id}/${unit?.device_id}`;
const madiDeviceID = (unit) => `madi-${madiKeyOf(unit).replace("/", "-")}`;
const madiUnitByID = (id) => (state.madi?.devices || []).find((m) => madiDeviceID(m) === id) || null;
const madiUnitFor = (key) => (state.madi?.devices || []).find((d) => madiKeyOf(d) === key) || null;
/* The one channel list: TotalMix's, plus any converter's. Everything that
 * lists, picks or resolves a channel reads this, so adding a transport adds
 * its channels everywhere at once instead of in each of the four places that
 * read state.channels directly. */
function allChannels() {
  const madi = madiChannelsFromMeters();
  return madi.length ? (state.channels || []).concat(madi) : (state.channels || []);
}
/* The channels TotalMix sends a level for, without the converters' own. */
function totalMixMeters() {
  return Object.keys(state.meters || {}).filter((key) => !key.startsWith("madi/")).length;
}
function busLabel(bus) {
  return { in: "Hardware inputs", pb: "Software playback", out: "Hardware outputs" }[bus] || bus;
}
function shortName(ch) {
  // "Input 12" rather than a truncated "Input …": the column is sized for it.
  return ch.name.replace(/^Playback /, "PB ").replace(/^Input /, "IN ").replace(/^Output /, "OUT ");
}
/* TotalMix does tell us which channels are stereo - in the matrix, not in a
 * flag.
 *
 * TotalMix sends `/stereo` for each channel. Until it has arrived the
 * first version of this guessed from channel names and got two of them
 * wrong. The real signal is how TotalMix *addresses* a channel: a stereo
 * pair is one strip, so it appears only at its even index, while two mono
 * channels are each addressed on their own.
 *
 *   /mix/pb/62/.../fader   present      Spotify, left half
 *   /mix/pb/63/.../fader   never sent   because 62+63 are one stereo strip
 *   out as destination 0   present  }   Front(TV) L and R are two discrete
 *   out as destination 1   present  }   mono speaker feeds, so both exist
 *
 * Checked against every pairing the user confirmed - Front L/R, Center and
 * Subwoofer mono; Spotify, Main, Phones 1 and 2 stereo - and it agrees with
 * all eight, which the name heuristic did not. It also covers all 196
 * channels on this desk, because the matrix mentions every one of them.
 *
 * Names are kept only as a fallback for a pair the matrix has not mentioned
 * yet, which happens in the seconds before TotalMix's dump arrives. */

const GENERATED_NAME = /^(Input|Output|Playback|AN|PH|ADAT|AES|SPDIF)\s+\d+$/i;
const SLASH_PAIR = /\d+\s*\/\s*\d+\s*$/;
/* What the pair's own names say, or null where they say nothing.
 *
 * A left-hand name ending "N/M" is TotalMix's label for a stereo pair, and
 * a left-hand name ending in a single number that is this channel's own is
 * its label for a mono one. Both are read back against the indices, so a
 * name only speaks for the channels it actually describes:
 *
 *   index 4,5  "ADAT 5/6"  + anything        -> stereo
 *   index 0,1  "ADAT 1"    + "ADAT 2"        -> mono, two real names
 *   index 4,5  "Mix 1/2"                     -> null, the numbers are not 5/6
 *
 * Returning null rather than false where the names are silent matters: the
 * matrix is the next signal and it is better than a guess. */
function slashPairNames(left, right) {
  const ln = (left.name || "").trim();
  const slash = ln.match(/(\d+)\s*\/\s*(\d+)\s*$/);
  if (slash) {
    const a = Number(slash[1]), b = Number(slash[2]);
    /* Consecutive, odd first - TotalMix's own pair naming. The numbers are
     * NOT checked against the channel index, which is what the first
     * version did and it cost the obvious case: software playback 15/16 is
     * named "ADAT 1/2", because the number is the port within its own
     * block and not the position in the bus. That check rejected the name,
     * fell through to the matrix, and split the pair into "ADAT 1/2" and
     * "Playback 16" - two strips where TotalMix shows one. */
    if (b === a + 1 && a % 2 === 1) return true;
    return null;
  }
  // Two real names, each ending in its own number, is two channels. This is
  // the "ADAT 1" beside "ADAT 2" case, where the matrix can be silent
  // because neither is routed anywhere yet.
  const lone = (ch) => {
    const n = (ch.name || "").trim();
    const m = n.match(/(\d+)\s*$/);
    return Boolean(m) && Number(m[1]) === ch.index + 1 && !/\//.test(n);
  };
  if (lone(left) && lone(right) && !isDefaultName(left) && !isDefaultName(right)) return false;
  return null;
}
/* A name TotalMix or RMEdiy made up, rather than one someone typed. */
function isDefaultName(ch) {
  const n = (ch.name || "").trim();
  if (SLASH_PAIR.test(n)) return false;
  if (!GENERATED_NAME.test(n)) return false;
  const num = Number(n.match(/(\d+)\s*$/)?.[1]);
  return Number.isFinite(num) && Math.abs(num - (ch.index + 1)) <= 1;
}
function pairKey(ch) { return `${ch.bus}/${ch.index}`; }
/* Which indices the matrix addresses, per bus. Inputs and playbacks appear
 * as sources; outputs are the destinations, whatever bus feeds them. */
function addressedIndices() {
  const pools = { in: new Set(), pb: new Set(), out: new Set() };
  for (const send of state.sends || []) {
    if (pools[send.bus]) pools[send.bus].add(send.source);
    pools.out.add(send.destination);
  }
  return pools;
}
/* Can this channel head a pair at all? Only an even index with the next one
 * present, so the badge is hidden where toggling would mean nothing. */
function adjacentTo(ch) {
  if (ch.index % 2 !== 0) return false;
  return state.channels.some((c) => c.bus === ch.bus && c.index === ch.index + 1);
}
/* The guess is exact wherever the matrix has spoken, but a user can still
 * disagree - and before the dump lands there is only the name to go on - so
 * every strip carries an override that is remembered. */
function togglePair(key) {
  const group = channelGroups().groups.find((g) => pairKey(g.members[0]) === key);
  meterOpts.pairOverrides[key] = group && group.stereo ? "mono" : "stereo";
  saveMeterOpts();
  pairCache.signature = "";
  const host = $("#overview-meters");
  if (host) host._keys = "";
  signalCache.signature = "";
  state.dirty.overview = state.dirty.bridge = true;
}
/* The pairing for the current channel list, recomputed only when that list,
 * the matrix or the settings change. */
let pairCache = { signature: "", groups: [], byKey: new Map() };
let pairsOf = [];
function channelGroups() {
  /* Asked many times a frame, so first by what is replaced whole when it changes. */
  const from = [state.channels, state.controls, state.sends, meterOpts.stereo, JSON.stringify(meterOpts.pairOverrides)];
  if (pairCache.signature && from.every((v, i) => v === pairsOf[i])) return pairCache;
  pairsOf = from;
  const signature = [
    state.channels.length,
    (state.sends || []).length,
    meterOpts.stereo,
    JSON.stringify(meterOpts.pairOverrides),
    /* The device's stereo flags. They arrive with the enable dump, after
       the channels do, so a cache keyed only on the channel list would
       keep serving the inferred pairing for the life of the page. */
    state.channels.map((c) => ctlValue(`/${c.type}/${c.index}/stereo`) ?? "").join(""),
    state.channels.map((c) => `${c.key} ${c.name}`).join(),
  ].join("|");
  if (pairCache.signature === signature) return pairCache;

  const pools = addressedIndices();
  const groups = [];
  const byKey = new Map();
  const buses = new Map();
  for (const ch of state.channels) {
    if (!buses.has(ch.bus)) buses.set(ch.bus, []);
    buses.get(ch.bus).push(ch);
  }

  for (const [bus, rows] of buses) {
    const pool = pools[bus] || new Set();
    rows.sort((a, b) => a.index - b.index);
    for (let i = 0; i < rows.length; i += 1) {
      const left = rows[i];
      const right = rows[i + 1];
      const adjacentPair = right && left.index % 2 === 0 && right.index === left.index + 1;
      let stereo = false;
      let name = left.name;

      if (meterOpts.stereo && adjacentPair) {
        /* Three signals, in order of how directly they say it.
         *
         * 1. A slash name on the left - "ADAT 5/6", "MA 33/34", "PH 9/10".
         *    That is TotalMix naming the pair itself, and it is checked
         *    against the indices rather than taken on sight, so a channel
         *    someone called "Mix 1/2" sitting at 7 and 8 does not claim a
         *    pairing it is not. It is not a heuristic and it outranks the
         *    matrix: the recording of a live desk has "ADAT 1" through
         *    "ADAT 4" as four monos beside "ADAT 5/6" and "ADAT 7/8" as
         *    two pairs, which is the distinction the names carry and the
         *    send pool does not always reach.
         *
         * 2. The matrix. A stereo pair is one strip, so TotalMix addresses
         *    it only at its even index; two monos are each addressed.
         *
         * 3. The naming convention, for the seconds before the dump lands:
         *    one real name with the right half left on its default.
         */
        /* 0. The device's own answer, which outranks all three below.
         *
         * `/{bus}/{n}/stereo` is published on every channel of every bus -
         * 39 inputs, 41 playback, 54 outputs on this desk - and it agrees
         * with every pairing Udit has confirmed: Front(TV) L and R, Center
         * and Subwoofer read 0, Main, Phones 1, Phones 2 and Spotify read
         * 1. A note in AGENTS.md said this address does not exist over
         * Global OSC and that the pairing therefore had to be inferred;
         * that was wrong, and the three signals below are what the guess
         * cost. They stay only for the seconds before the dump lands. */
        const flag = ctlValue(`/${left.type}/${left.index}/stereo`);
        const slash = slashPairNames(left, right);
        const leftAddressed = pool.has(left.index);
        const rightAddressed = pool.has(right.index);
        if (flag !== null && flag !== undefined) {
          stereo = Number(flag) === 1;
        } else if (slash !== null) {
          stereo = slash;
        } else if (leftAddressed || rightAddressed) {
          stereo = leftAddressed && !rightAddressed;
        } else {
          stereo = !isDefaultName(left) && isDefaultName(right);
        }
        if (stereo && isDefaultName(right)) name = left.name;
      }

      const override = meterOpts.pairOverrides[pairKey(left)];
      if (override === "mono") stereo = false;
      else if (override === "stereo" && adjacentPair) stereo = true;

      const group = stereo
        ? { key: left.key, name, stereo: true, members: [left, right] }
        : { key: left.key, name: left.name, stereo: false, members: [left] };
      groups.push(group);
      for (const m of group.members) byKey.set(m.key, group);
      if (stereo) i += 1;
    }
  }

  pairCache = { signature, groups, byKey };
  return pairCache;
}
