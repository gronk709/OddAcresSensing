"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import type { HiveMonitor, HiveReading } from "@/lib/types";
import { clockTime, num, timeAgo } from "@/lib/format";
import TrendChart from "./TrendChart";

const DEPTHS = [10, 20, 30, 40] as const;

type Field = Exclude<keyof HiveReading, "time">;

/** Newest non-null value of a field; each uplink carries only part of a cycle. */
function latest(rows: HiveReading[], field: Field): number | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const value = rows[i][field];
    if (typeof value === "number") return value;
  }
  return null;
}

function points(rows: HiveReading[], field: Field) {
  return rows.flatMap((r) => {
    const value = r[field];
    return typeof value === "number" ? [{ time: new Date(r.time).getTime(), value }] : [];
  });
}

/** One line per probe depth for soil moisture or soil temperature. */
function depthTraces(rows: HiveReading[], kind: "moisture" | "temp") {
  return DEPTHS.map((d) => ({
    points: points(rows, `soil_${kind}_${d}cm`),
    color: `var(--depth-${d})`,
    label: `${d} cm`,
  }));
}

function Hive({ monitor }: { monitor: HiveMonitor }) {
  const [rows, setRows] = useState(monitor.rows);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    const channel = supabase
      .channel(`hive-live-${monitor.id}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT", schema: "public", table: "hive_readings",
          filter: `device_id=eq.${monitor.id}`,
        },
        (payload) => {
          const row = payload.new as HiveReading;
          setRows((prev) =>
            prev.some((r) => r.time === row.time)
              ? prev
              : [...prev, row].sort((a, b) => a.time.localeCompare(b.time)),
          );
          setNow(Date.now());
        },
      )
      .subscribe();
    return () => {
      clearInterval(id);
      void supabase.removeChannel(channel);
    };
  }, [monitor.id]);

  const lastSeen = rows.length ? rows[rows.length - 1].time : null;

  return (
    <section style={{ marginTop: "2rem" }}>
      <header className="masthead">
        <h1>{monitor.name ?? monitor.id}</h1>
        <p className="station-meta">
          {lastSeen ? `updated ${timeAgo(lastSeen, now)} at ${clockTime(lastSeen)}` : "No readings in the last 48 hours"}
        </p>
      </header>

      <div className="grid">
        <section className="tile" style={{ ["--tile-hue" as string]: "var(--solar)" }}>
          <h2>Hive weight</h2>
          <p className="tile-note">As reported by the scale</p>
          <div className="tile-value">{num(latest(rows, "weight_kg"), 1)}<small>kg</small></div>
        </section>

        <section className="tile" style={{ ["--tile-hue" as string]: "var(--temperature)" }}>
          <h2>Inside the hive</h2>
          <p className="tile-note">Temperature</p>
          <div className="tile-value">{num(latest(rows, "hive_temp_c"), 1)}<small>°C</small></div>
        </section>

        <section className="tile" style={{ ["--tile-hue" as string]: "var(--rain)" }}>
          <h2>Soil profile</h2>
          <p className="tile-note">Moisture and temperature by depth</p>
          <table className="readout">
            <tbody>
              {DEPTHS.map((d) => (
                <tr key={d}>
                  <th>{d} cm</th>
                  <td>{num(latest(rows, `soil_moisture_${d}cm`), 1)}%</td>
                  <td>{num(latest(rows, `soil_temp_${d}cm`), 1)}°C</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <TrendChart
          title="Weight trend"
          note="Last 48 hours"
          unit=" kg"
          hue="var(--solar)"
          traces={[{ points: points(rows, "weight_kg"), color: "var(--solar)", label: "Weight" }]}
        />

        <section className="tile" style={{ ["--tile-hue" as string]: "var(--muted)" }}>
          <h2>Monitor power</h2>
          <table className="readout">
            <tbody>
              <tr><th>Battery</th><td>{num(latest(rows, "battery_v"), 2)} V</td></tr>
              <tr><th>Solar</th><td>{num(latest(rows, "solar_v"), 1)} V</td></tr>
            </tbody>
          </table>
        </section>

        <TrendChart
          title="Hive temperature"
          note="Last 48 hours"
          unit="°C"
          hue="var(--temperature)"
          traces={[{ points: points(rows, "hive_temp_c"), color: "var(--temperature)", label: "Inside" }]}
        />

        <TrendChart
          full
          title="Soil moisture by depth"
          note="Last 48 hours"
          unit="%"
          hue="var(--rain)"
          traces={depthTraces(rows, "moisture")}
        />

        <TrendChart
          full
          title="Soil temperature by depth"
          note="Last 48 hours"
          unit="°C"
          hue="var(--temperature)"
          traces={depthTraces(rows, "temp")}
        />
      </div>
    </section>
  );
}

export default function HiveSection({ monitors }: { monitors: HiveMonitor[] }) {
  return <>{monitors.map((m) => <Hive key={m.id} monitor={m} />)}</>;
}
