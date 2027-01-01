-- Hive monitor: soil probe (four depths) and solar voltage.
alter table hive_readings
  add column if not exists soil_moisture_10cm real,
  add column if not exists soil_moisture_20cm real,
  add column if not exists soil_moisture_30cm real,
  add column if not exists soil_moisture_40cm real,
  add column if not exists soil_temp_10cm real,
  add column if not exists soil_temp_20cm real,
  add column if not exists soil_temp_30cm real,
  add column if not exists soil_temp_40cm real,
  add column if not exists solar_v real;

create or replace view latest_hive_readings as
select
  r.device_id,
  d.hive_id,
  d.location_id,
  max(r.time) as last_seen,
  (array_agg(r.weight_kg order by r.time desc) filter (where r.weight_kg is not null))[1] as weight_kg,
  (array_agg(r.hive_temp_c order by r.time desc) filter (where r.hive_temp_c is not null))[1] as hive_temp_c,
  (array_agg(r.hive_humidity_pct order by r.time desc) filter (where r.hive_humidity_pct is not null))[1] as hive_humidity_pct,
  (array_agg(r.ambient_temp_c order by r.time desc) filter (where r.ambient_temp_c is not null))[1] as ambient_temp_c,
  (array_agg(r.battery_v order by r.time desc) filter (where r.battery_v is not null))[1] as battery_v,
  (array_agg(r.soil_moisture_10cm order by r.time desc) filter (where r.soil_moisture_10cm is not null))[1] as soil_moisture_10cm,
  (array_agg(r.soil_moisture_20cm order by r.time desc) filter (where r.soil_moisture_20cm is not null))[1] as soil_moisture_20cm,
  (array_agg(r.soil_moisture_30cm order by r.time desc) filter (where r.soil_moisture_30cm is not null))[1] as soil_moisture_30cm,
  (array_agg(r.soil_moisture_40cm order by r.time desc) filter (where r.soil_moisture_40cm is not null))[1] as soil_moisture_40cm,
  (array_agg(r.soil_temp_10cm order by r.time desc) filter (where r.soil_temp_10cm is not null))[1] as soil_temp_10cm,
  (array_agg(r.soil_temp_20cm order by r.time desc) filter (where r.soil_temp_20cm is not null))[1] as soil_temp_20cm,
  (array_agg(r.soil_temp_30cm order by r.time desc) filter (where r.soil_temp_30cm is not null))[1] as soil_temp_30cm,
  (array_agg(r.soil_temp_40cm order by r.time desc) filter (where r.soil_temp_40cm is not null))[1] as soil_temp_40cm,
  (array_agg(r.solar_v order by r.time desc) filter (where r.solar_v is not null))[1] as solar_v
from hive_readings r
join devices d on d.id = r.device_id
where r.time > now() - interval '24 hours'
group by r.device_id, d.hive_id, d.location_id;

alter view latest_hive_readings set (security_invoker = true);
