-- =====================================================================
-- Personalportal – Wochenpläne im Monatsrhythmus (ersetzt die Regeln)
--   • Spalte alle_monate: 1 = der Plan gilt jeden Monat, 2 = nur jeden
--     2. Monat, gezählt ab dem Monat von gueltig_ab.
--   • Es können mehrere Pläne gleichzeitig laufen, z. B. einer ab Januar
--     und einer ab Februar, beide jeden 2. Monat.
--   • Pro Tag gilt genau ein Plan: der zuletzt begonnene, der in diesem
--     Monat gilt. Ein Plan löst also nur Pläne derselben Monate ab.
--   • Pro Startdatum gibt es höchstens einen Plan. Speichern überschreibt
--     nie einen anderen Plan.
--   • Die Regeln für einzelne Wochentage (wochenplan_regeln) werden nicht
--     mehr gerechnet und lassen sich nicht mehr ändern. Die Tabelle bleibt
--     als Archiv bestehen.
-- Im Supabase SQL Editor nach portal-planregeln.sql ausführen.
-- Kann mehrfach ausgeführt werden. Wird eine frühere
-- portal-Datei erneut ausgeführt, danach auch diese wieder ausführen.
-- =====================================================================

alter table public.wochenmuster add column if not exists alle_monate smallint not null default 1 check (alle_monate in (1, 2));

-- Gilt ein Plan mit Beginn ab im Monat von d?
create or replace function public.plan_im_monat(alle_monate int, ab date, d date)
returns boolean language sql immutable as $$
  select ((extract(year from d) * 12 + extract(month from d)) - (extract(year from ab) * 12 + extract(month from ab)))::int % alle_monate = 0;
$$;

-- Welcher Plan (gueltig_ab) gilt am Tag d?
--   Vor dem ersten Plan gilt der erste, der in diesen Monat fällt.
--   Leer = kein Plan für diesen Monat, dann gilt Mo–Fr nach Pensum.
create or replace function public.plan_version(p uuid, d date)
returns date language sql stable security definer set search_path = public as $$
  select case when d < min(gueltig_ab)
              then coalesce(min(gueltig_ab) filter (where plan_im_monat(alle_monate, gueltig_ab, d)), min(gueltig_ab))
              else max(gueltig_ab) filter (where gueltig_ab <= d and plan_im_monat(alle_monate, gueltig_ab, d)) end
    from wochenmuster where person_id = p;
$$;

-- ---------------------------------------------------------------------
-- Einsatzplan
-- ---------------------------------------------------------------------
create or replace function public.ist_arbeitstag(p uuid, d date)
returns boolean language sql stable security definer set search_path = public as $$
  select case when extract(isodow from d) = 7 then false
              when v.v is null then extract(isodow from d) <= 5
              else exists (select 1 from wochenmuster w where w.person_id = p and w.gueltig_ab = v.v
                             and w.wochentag = extract(isodow from d) and w.von1 is not null) end
    from (select plan_version(p, d) as v) v;
$$;

create or replace function public.plan_stunden(p uuid, d date)
returns numeric language sql stable security definer set search_path = public as $$
  select case when h.wd = 7 then 0::numeric
              when h.v is null
              then case when h.wd <= 5 then (select e.vollzeit_stunden / 5 from einstellungen e where e.id = 1) * pr.pensum / 100 else 0 end
              else coalesce((select extract(epoch from (w.bis1 - w.von1)) / 3600 + coalesce(extract(epoch from (w.bis2 - w.von2)) / 3600, 0)
                               from wochenmuster w where w.person_id = p and w.gueltig_ab = h.v and w.wochentag = h.wd and w.von1 is not null), 0) end
    from personen pr, (select extract(isodow from d)::smallint as wd, plan_version(p, d) as v) h
   where pr.id = p and (p = public.ich() or public.ist_chef_von(p) or public.ist_admin() or auth.uid() is null);
$$;

create or replace function public._plan_bloecke_roh(p uuid, d date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare wd smallint := extract(isodow from d)::smallint; r record; v date; mi int;
begin
  if wd = 7 then return '[]'::jsonb; end if;
  v := plan_version(p, d);
  if v is not null then
    select w.von1, w.bis1, w.von2, w.bis2 into r from wochenmuster w where w.person_id = p and w.gueltig_ab = v and w.wochentag = wd;
    if not found then return '[]'::jsonb; end if;
    return _bloecke(r.von1, r.bis1, r.von2, r.bis2);
  end if;
  if wd > 5 then return '[]'::jsonb; end if;
  select round(e.vollzeit_stunden / 5 * pr.pensum / 100 * 60)::int into mi from personen pr, einstellungen e where pr.id = p and e.id = 1;
  if mi <= 240 then return _bloecke('08:00', time '08:00' + make_interval(mins => mi), null, null); end if;
  return _bloecke('08:00', '12:00', '13:00', time '13:00' + make_interval(mins => mi - 240));
end $$;

-- ---------------------------------------------------------------------
-- Frei-Serien für app-room ab heute, immer wöchentlich
--   Die Zeit ab heute wird bei jedem neuen Plan unterteilt, mit Plänen für
--   jeden 2. Monat auch bei jedem Monatswechsel (bis Ende nächsten Jahres).
--   Pro Wochentag werden aufeinanderfolgende freie Abschnitte zu einer Serie
--   zusammengefasst. Ein Tag, der nur jeden 2. Monat frei ist, ergibt so eine
--   Serie pro Monat; ein immer freier Tag eine einzige ohne Ende.
--   Rückgabe: [{art:'FR', von, bis|null, alle_wochen:1, wochentage:[…]}, …]
-- ---------------------------------------------------------------------
create or replace function public.approom_serien(p uuid)
returns jsonb language plpgsql stable set search_path = public as $$
declare
  heute date := current_date;
  wechsel boolean; letzter date; horizont date; erg jsonb;
begin
  select bool_or(alle_monate = 2), max(gueltig_ab) into wechsel, letzter from wochenmuster where person_id = p;
  if letzter is null then return '[]'::jsonb; end if;
  -- Nach dem letzten Planbeginn müssen mindestens zwei volle Monate folgen, damit beide Monatsarten vorkommen
  horizont := greatest(make_date(extract(year from heute)::int + 1, 12, 31),
                       (date_trunc('month', letzter) + interval '3 months')::date - 1);

  with g as (
    select heute as a
    union select gueltig_ab from wochenmuster where person_id = p and gueltig_ab > heute
    union select m::date from generate_series(date_trunc('month', heute) + interval '1 month', horizont::timestamp, interval '1 month') m where wechsel
  ),
  abschnitt as (
    select a, lead(a) over (order by a) - 1 as b, row_number() over (order by a) as nr, count(*) over () as anzahl, plan_version(p, a) as v from g
  ),
  frei as (
    select t.wd, s.nr, s.a, s.b, s.anzahl, s.nr - row_number() over (partition by t.wd order by s.nr) as insel
      from abschnitt s cross join generate_series(1, 6) t(wd)
     where case when s.v is null then t.wd > 5
                else not exists (select 1 from wochenmuster w where w.person_id = p and w.gueltig_ab = s.v and w.wochentag = t.wd and w.von1 is not null) end
  ),
  serie as (
    select wd, min(a) as von,
           -- bis zum Schluss frei: ohne Ende, ausser der Tag ist nur im letzten Monat frei
           case when max(nr) < max(anzahl) then max(b) when wechsel and count(*) = 1 then horizont end as bis
      from frei group by wd, insel
  )
  select coalesce(jsonb_agg(jsonb_build_object('art', 'FR', 'von', x.von, 'bis', x.bis, 'alle_wochen', 1, 'wochentage', x.tage)
                            order by x.von, x.bis nulls last), '[]'::jsonb) into erg
    from (select von, bis, jsonb_agg((array['Mo','Di','Mi','Do','Fr','Sa'])[wd] order by wd) as tage
            from serie
           where bis is null or von + (wd - extract(isodow from von)::int + 7) % 7 <= bis  -- der Wochentag kommt im Abschnitt vor
           group by von, bis) x;
  return erg;
end $$;

-- ---------------------------------------------------------------------
-- Plan speichern: alles oder nichts.
--   ab   Startdatum, alt = bisheriges Startdatum beim Bearbeiten (sonst leer)
--   tage [{wochentag, von1, bis1, von2, bis2}]
--   takt 1 = jeden Monat, 2 = jeden 2. Monat ab dem Monat von ab
-- Läuft mit den Rechten der angemeldeten Person (RLS).
-- ---------------------------------------------------------------------
drop function if exists public.wochenplan_speichern(uuid, date, date, jsonb, jsonb);
create or replace function public.wochenplan_speichern(p uuid, ab date, alt date, tage jsonb, takt smallint)
returns void language plpgsql set search_path = public as $$
begin
  if not (ist_chef_von(p) or ist_admin()) then raise exception 'Dafür fehlt dir die Berechtigung.'; end if;
  if ab is null or takt is null or coalesce(jsonb_array_length(tage), 0) = 0 then raise exception 'Der Wochenplan ist unvollständig.'; end if;
  if ab is distinct from alt and exists (select 1 from wochenmuster w where w.person_id = p and w.gueltig_ab = ab) then
    raise exception 'Mit diesem Startdatum gibt es schon einen Wochenplan. Bearbeite ihn oder wähle ein anderes Datum.';
  end if;
  delete from wochenmuster w where w.person_id = p and w.gueltig_ab = alt;
  insert into wochenmuster (person_id, gueltig_ab, wochentag, von1, bis1, von2, bis2, alle_monate)
  select p, ab, t.wochentag, t.von1, t.bis1, t.von2, t.bis2, takt
    from jsonb_to_recordset(tage) t(wochentag smallint, von1 time, bis1 time, von2 time, bis2 time);
end $$;

create or replace function public.wochenplan_loeschen(p uuid, ab date)
returns void language plpgsql set search_path = public as $$
begin
  if not (ist_chef_von(p) or ist_admin()) then raise exception 'Dafür fehlt dir die Berechtigung.'; end if;
  delete from wochenmuster w where w.person_id = p and w.gueltig_ab = ab;
end $$;

-- ---------------------------------------------------------------------
-- Zugriff
-- ---------------------------------------------------------------------
revoke insert, update, delete on public.wochenplan_regeln from authenticated;
revoke all on function public._plan_bloecke_roh(uuid, date) from public, anon, authenticated;
revoke all on function public.plan_im_monat(int, date, date), public.plan_version(uuid, date), public.wochenplan_speichern(uuid, date, date, jsonb, smallint), public.wochenplan_loeschen(uuid, date) from public, anon;
grant execute on function public.plan_im_monat(int, date, date), public.plan_version(uuid, date), public.wochenplan_speichern(uuid, date, date, jsonb, smallint), public.wochenplan_loeschen(uuid, date) to authenticated;

notify pgrst, 'reload schema';
