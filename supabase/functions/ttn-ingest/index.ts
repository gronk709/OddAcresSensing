// TTN uplink webhook -> Supabase.
//
// Deploy:  supabase functions deploy ttn-ingest --no-verify-jwt
// Secret:  supabase secrets set TTN_WEBHOOK_SECRET=<a long random string>
//
// --no-verify-jwt is required because TTN cannot send a Supabase JWT. The
// function authenticates the caller with its own shared-secret header instead.

import { createClient } from "npm:@supabase/supabase-js@2";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

/** decoded_payload label -> readings column (weather stations) */
const FIELDS: Record<string, string> = {
  // sdi_0, ATMOS 41
  "air-temperature": "temperature_c",
  "relative-humidity": "humidity_pct",
  "vapour-pressure": "vapour_pressure_kpa",
  "windspeed": "wind_speed_ms",
  "gust-windspeed": "wind_gust_ms",
  "wind-direction": "wind_dir_deg",
  "precipitation": "rain_mm",
  "solar-radiation": "solar_w_m2",
  "strikes": "lightning_strikes",
  "strike-distance": "lightning_km",
  // sdi_1, barometer + tilt
  "atmospheric-pressure": "pressure_kpa",
  "x-orientation": "tilt_x_deg",
  "y-orientation": "tilt_y_deg",
  // logger
  "battery-voltage": "battery_v",
  "solar-voltage": "solar_v",
  "charging-state": "charging_state",
  "fault": "fault",
  "uptime": "uptime_s",
  "command": "sdi_cmd",
};

/**
 * Plausibility limit for rain in a single uplink (about 15 minutes of
 * accumulation). 20 mm per 15 min is roughly 80 mm/h, an extreme but real
 * downpour. A dirty or faulty gauge reports far more, so anything above is
 * stored as null and logged. The original value stays in `raw`.
 */
const MAX_RAIN_MM_PER_UPLINK = 20;

type Item = {
  label: string; value: unknown; unit?: string; source?: string; channelId?: number;
};

const DEPTHS_CM = [10, 20, 30, 40];

/**
 * hive_readings column for one hive-monitor value, or null if it is not stored.
 * The soil probe (EnviroPro EP100, four depths) is read over SDI-12 in blocks of
 * three then one: sdi_1/sdi_2 are moisture, sdi_3/sdi_4 are temperature.
 * Channel 1 is assumed to be the shallowest.
 */
function hiveColumn({ label, source, channelId }: Item): string | null {
  if (label === "weight") return "weight_kg";
  if (label === "battery-voltage") return "battery_v";
  if (label === "solar-voltage") return "solar_v";
  if (label === "temperature" && source === "adc" && channelId === 1) return "hive_temp_c";

  const soil = label === "soil-moisture"
    ? { prefix: "soil_moisture", first: "sdi_1", rest: "sdi_2" }
    : label === "soil-temperature"
      ? { prefix: "soil_temp", first: "sdi_3", rest: "sdi_4" }
      : null;
  if (!soil || !channelId) return null;

  const index = source === soil.first && channelId <= 3 ? channelId - 1
    : source === soil.rest && channelId === 1 ? 3
    : null;
  return index === null ? null : `${soil.prefix}_${DEPTHS_CM[index]}cm`;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return new Response("method not allowed", { status: 405 });
  }

  const secret = Deno.env.get("TTN_WEBHOOK_SECRET") ?? "";
  const given = req.headers.get("x-webhook-secret") ?? "";
  if (!secret || !timingSafeEqual(given, secret)) {
    return new Response("unauthorized", { status: 401 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return new Response("bad json", { status: 400 });
  }

  // The TTN console wraps events in { name, data: { ... } }. The webhook POSTs
  // the inner object directly. Accept either, so you can replay console JSON.
  const env = body.uplink_message ? body : body.data;
  const up = env?.uplink_message;

  // Join accepts, downlink events and the bare events with no payload all land
  // here harmlessly if the webhook is misconfigured. Ignore them.
  if (!up?.decoded_payload) {
    return new Response("no uplink payload, ignored", { status: 200 });
  }

  const items: Item[] = up.decoded_payload.data ?? [];
  if (items.find((d) => d.label === "packet-type")?.value !== "DATA_PACKET") {
    return new Response("not a data packet, ignored", { status: 200 });
  }

  const deviceId: string = env.end_device_ids.device_id;
  const best = (up.rx_metadata ?? [])
    .slice()
    .sort((a: any, b: any) => (b.rssi ?? -999) - (a.rssi ?? -999))[0];

  // Route by the device's registered kind. An unregistered device counts as a
  // hive monitor when its TTN application name ends in "hives".
  const { data: known, error: lookupError } = await supabase
    .from("devices")
    .select("kind")
    .eq("id", deviceId)
    .maybeSingle();
  // Do not guess on a failed lookup; a non-2xx makes TTN retry.
  if (lookupError) return new Response(lookupError.message, { status: 500 });
  const appId: string = env.end_device_ids.application_ids?.application_id ?? "";
  const kind: string = known?.kind ?? (appId.endsWith("hives") ? "hive" : "weather");

  const row: Record<string, unknown> = {
    device_id: deviceId,
    time: up.received_at ?? env.received_at,
    f_cnt: up.f_cnt,
    rssi: best?.rssi ?? null,
    snr: best?.snr ?? null,
    raw: up.decoded_payload,
  };

  for (const item of items) {
    const column = kind === "hive" ? hiveColumn(item) : FIELDS[item.label];
    if (column && typeof item.value === "number") row[column] = item.value;
  }

  if (typeof row.rain_mm === "number" && row.rain_mm > MAX_RAIN_MM_PER_UPLINK) {
    console.warn("implausible rain reading discarded", {
      deviceId, f_cnt: up.f_cnt, rain_mm: row.rain_mm,
    });
    row.rain_mm = null;
  }

  // The sensor reports distance 0 when there were no strikes, which would
  // otherwise plot as "lightning directly overhead".
  if (row.lightning_strikes === 0) row.lightning_km = null;

  await supabase
    .from("devices")
    .upsert({ id: deviceId, kind }, { onConflict: "id", ignoreDuplicates: true });

  // TTN retries on a non-2xx, so inserts must be idempotent.
  const { error } = await supabase
    .from(kind === "hive" ? "hive_readings" : "readings")
    .upsert(row, { onConflict: "device_id,time", ignoreDuplicates: true });

  if (error) {
    console.error("insert failed", error.message, { deviceId, f_cnt: up.f_cnt });
    return new Response(error.message, { status: 500 });
  }

  return new Response("ok", { status: 200 });
});
