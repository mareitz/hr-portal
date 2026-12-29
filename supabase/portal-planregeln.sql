-- =====================================================================
-- Personalportal – Regeln (Rhythmen) gehören zu einer Wochenplan-Version
--   • Spalte plan_ab = Startdatum (gueltig_ab) der Version. Die Regel gilt
--     nur an Tagen, an denen diese Version gilt, innerhalb von
--     gueltig_von/gueltig_bis. gueltig_von bleibt die 1. Woche im Rhythmus.
--   • Bisher galten Regeln über alle Versionen. Sie werden auf jede Version
--     kopiert, in deren Zeit sie fallen; am Einsatzplan ändert sich dadurch
--     kein einziger Tag.
--   • plan_ab leer = gilt immer (nur solange es keine Version gibt).
--   • Version und Regeln werden gemeinsam gespeichert und gelöscht.
-- Im Supabase SQL Editor nach portal-wochenansicht.sql ausführen.
-- Kann mehrfach ausgeführt werden. Wird eine frühere
-- portal-Datei erneut ausgeführt, danach auch diese wieder ausführen.
-- =====================================================================

alter table public.wochenplan_regeln add column if not exists plan_ab date;

-- Welche Version gilt am Tag d? Vor der ersten Version gilt die erste.
create or replace function public.plan_version(p uuid, d date)
returns date language sql stable security definer set search_path = public as $$
  select coalesce(max(gueltig_ab) filter (where gueltig_ab <= d), min(gueltig_ab)) from wochenmuster where person_id = p;
$$;

-- ---------------------------------------------------------------------
-- Übergreifende Regeln auf die Versionen verteilen (ohne app-room-Auftrag,
-- weil sich am Plan nichts ändert)
-- ---------------------------------------------------------------------
do $$
begin
  alter table public.wochenplan_regeln disable trigger approom_regel;
  insert into public.wochenplan_regeln (person_id, wochentage, art, von1, bis1, von2, bis2, rhythmus, alle_n, monat_nr, gueltig_von, gueltig_bis, bemerkung, erstellt, plan_ab)
  select r.person_id, r.wochentage, r.art, r.von1, r.bis1, r.von2, r.bis2, r.rhythmus, r.alle_n, r.monat_nr, r.gueltig_von, r.gueltig_bis, r.bemerkung, r.erstellt, v.ab
  from public.wochenplan_regeln r
  join (select x.person_id, x.gueltig_ab as ab,
               lag(x.gueltig_ab) over w is null as erste, lead(x.gueltig_ab) over w as naechste
          from (select distinct person_id, gueltig_ab from public.wochenmuster) x
        window w as (partition by x.person_id order by x.gueltig_ab)) v on v.person_id = r.person_id
  where r.plan_ab is null
    and (v.naechste is null or r.gueltig_von < v.naechste)
    and (v.erste or r.gueltig_bis is null or r.gueltig_bis >= v.ab);
  delete from public.wochenplan_regeln r
  where r.plan_ab is null and exists (select 1 from public.wochenmuster w where w.person_id = r.person_id);
  alter table public.wochenplan_regeln enable trigger approom_regel;
end $$;

-- Regel ohne Angabe der Version (z. B. aus einem noch offenen, älteren Browserfenster):
-- gehört zur Version, die an ihrem ersten Tag ab heute gilt
create or replace function public.regel_version() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.plan_ab is null then new.plan_ab := plan_version(new.person_id, greatest(new.gueltig_von, current_date)); end if;
  return new;
end $$;
drop trigger if exists regel_version on public.wochenplan_regeln;
create trigger regel_version before insert or update on public.wochenplan_regeln
  for each row execute function public.regel_version();

-- ---------------------------------------------------------------------
-- Einsatzplan: wie bisher, Regeln nur noch aus der geltenden Version
-- ---------------------------------------------------------------------
create or replace function public.ist_arbeitstag(p uuid, d date)
returns boolean language sql stable security definer set search_path = public as $$
  select case when extract(isodow from d) = 7 then false else coalesce(
    (select r.art = 'arbeit' from wochenplan_regeln r
      where r.person_id = p and (r.plan_ab is null or r.plan_ab = (select plan_version(p, d))) and extract(isodow from d)::smallint = any(r.wochentage)
        and d >= r.gueltig_von and (r.gueltig_bis is null or d <= r.gueltig_bis)
        and regel_trifft(r.rhythmus, r.alle_n, r.monat_nr, r.gueltig_von, d)
      order by r.erstellt desc limit 1),
    (select case when v.v is null then extract(isodow from d) <= 5
                 else exists (select 1 from wochenmuster w where w.person_id = p and w.gueltig_ab = v.v
                                and w.wochentag = extract(isodow from d) and w.von1 is not null) end
       from (select coalesce(max(gueltig_ab) filter (where gueltig_ab <= d), min(gueltig_ab)) as v from wochenmuster where person_id = p) v)
  ) end;
$$;

create or replace function public.plan_stunden(p uuid, d date)
returns numeric language sql stable security definer set search_path = public as $$
  with h as (select extract(isodow from d)::smallint as wd)
  select case when h.wd = 7 then 0::numeric else coalesce(
    (select case when r.art = 'frei' then 0::numeric
                 else extract(epoch from (r.bis1 - r.von1)) / 3600 + coalesce(extract(epoch from (r.bis2 - r.von2)) / 3600, 0) end
       from wochenplan_regeln r
      where r.person_id = p and (r.plan_ab is null or r.plan_ab = (select plan_version(p, d))) and h.wd = any(r.wochentage)
        and d >= r.gueltig_von and (r.gueltig_bis is null or d <= r.gueltig_bis)
        and regel_trifft(r.rhythmus, r.alle_n, r.monat_nr, r.gueltig_von, d)
      order by r.erstellt desc limit 1),
    (select case when v.v is null
                 then case when h.wd <= 5 then (select e.vollzeit_stunden / 5 from einstellungen e where e.id = 1) * pr.pensum / 100 else 0 end
                 else coalesce((select extract(epoch from (w.bis1 - w.von1)) / 3600 + coalesce(extract(epoch from (w.bis2 - w.von2)) / 3600, 0)
                                  from wochenmuster w where w.person_id = p and w.gueltig_ab = v.v and w.wochentag = h.wd and w.von1 is not null), 0) end
       from personen pr, (select coalesce(max(gueltig_ab) filter (where gueltig_ab <= d), min(gueltig_ab)) as v from wochenmuster where person_id = p) v
      where pr.id = p)
  ) end from h
  where p = public.ich() or public.ist_chef_von(p) or public.ist_admin() or auth.uid() is null;
$$;

create or replace function public._plan_bloecke_roh(p uuid, d date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare wd smallint := extract(isodow from d)::smallint; r record; v date; mi int;
begin
  if wd = 7 then return '[]'::jsonb; end if;
  v := plan_version(p, d);
  select q.von1, q.bis1, q.von2, q.bis2 into r from wochenplan_regeln q
   where q.person_id = p and (q.plan_ab is null or q.plan_ab = v) and wd = any(q.wochentage)
     and d >= q.gueltig_von and (q.gueltig_bis is null or d <= q.gueltig_bis)
     and regel_trifft(q.rhythmus, q.alle_n, q.monat_nr, q.gueltig_von, d)
   order by q.erstellt desc limit 1;
  if found then return _bloecke(r.von1, r.bis1, r.von2, r.bis2); end if;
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
-- app-room: Frei-Serien und Auftrag
-- ---------------------------------------------------------------------
create or replace function public.approom_serien(p uuid)
returns jsonb language plpgsql stable set search_path = public as $$
declare
  heute date := current_date;
  horizont date := make_date(extract(year from current_date)::int + 1, 12, 31);
  namen text[] := array['Mo','Di','Mi','Do','Fr','Sa'];
  grenzen date[]; a date; b date; mo date; d date; i int; wd int; k int; l int;
  hat_monat boolean; r record; schluessel text;
  serien jsonb := '{}'::jsonb; einzel date[] := '{}'; liste jsonb; erg jsonb := '[]'::jsonb; prev jsonb; cur jsonb;
begin
  if not exists (select 1 from wochenmuster where person_id = p)
     and not exists (select 1 from wochenplan_regeln where person_id = p) then return '[]'::jsonb; end if;

  select array_agg(x order by x) into grenzen from (
    select heute as x
    union select gueltig_ab from wochenmuster where person_id = p and gueltig_ab > heute
    union select gueltig_von from wochenplan_regeln where person_id = p and gueltig_von > heute
    union select gueltig_bis + 1 from wochenplan_regeln where person_id = p and gueltig_bis + 1 > heute
  ) s;

  for i in 1 .. array_length(grenzen, 1) loop
    a := grenzen[i];
    b := case when i < array_length(grenzen, 1) then grenzen[i + 1] - 1 end;
    mo := a - (extract(isodow from a)::int - 1);
    for wd in 1 .. 6 loop
      hat_monat := false; l := 1;
      for r in select x.rhythmus, x.alle_n from wochenplan_regeln x
               where x.person_id = p and (x.plan_ab is null or x.plan_ab = plan_version(p, a)) and wd::smallint = any(x.wochentage)
                 and x.gueltig_von <= a and (x.gueltig_bis is null or x.gueltig_bis >= a) loop
        if r.rhythmus = 'monat' then hat_monat := true; else l := lcm(l, r.alle_n::int); end if;
      end loop;
      if hat_monat then
        d := mo + (wd - 1); if d < a then d := d + 7; end if;
        while d <= least(coalesce(b, horizont), horizont) loop
          if not ist_arbeitstag(p, d) then einzel := einzel || d; end if;
          d := d + 7;
        end loop;
      else
        for k in 0 .. l - 1 loop
          d := mo + 7 * k + (wd - 1);
          if d < a then d := d + 7 * l; end if;
          if b is not null and d > b then continue; end if;
          if not ist_arbeitstag(p, d) then
            schluessel := a || '|' || l || '|' || k;
            if serien ? schluessel then
              serien := jsonb_set(serien, array[schluessel, 'wochentage'], (serien -> schluessel -> 'wochentage') || to_jsonb(namen[wd]));
            else
              serien := serien || jsonb_build_object(schluessel, jsonb_build_object(
                'art', 'FR', 'von', greatest(a, mo + 7 * k), 'bis', b, 'alle_wochen', l,
                'wochentage', jsonb_build_array(namen[wd]), '_a', a));
            end if;
          end if;
        end loop;
      end if;
    end loop;
  end loop;

  -- Aufeinanderfolgende Abschnitte mit gleicher Serie zusammenfassen
  select coalesce(jsonb_agg(v order by v ->> 'von', v ->> 'wochentage'), '[]'::jsonb) into liste from jsonb_each(serien) e(k2, v);
  for cur in select * from jsonb_array_elements(liste) loop
    prev := null;
    for i in 0 .. jsonb_array_length(erg) - 1 loop
      if erg -> i ->> 'bis' is not null
         and (erg -> i ->> 'bis')::date + 1 = (cur ->> '_a')::date
         and erg -> i -> 'alle_wochen' = cur -> 'alle_wochen'
         and erg -> i -> 'wochentage' = cur -> 'wochentage'
         and ((date_trunc('week', (cur ->> 'von')::date)::date - date_trunc('week', (erg -> i ->> 'von')::date)::date) / 7)
             % (cur ->> 'alle_wochen')::int = 0 then
        erg := jsonb_set(erg, array[i::text, 'bis'], cur -> 'bis');
        prev := cur; exit;
      end if;
    end loop;
    if prev is null then erg := erg || jsonb_build_array(cur); end if;
  end loop;
  select coalesce(jsonb_agg(x - '_a'), '[]'::jsonb) into erg from jsonb_array_elements(erg) x;
  if cardinality(einzel) > 0 then
    erg := erg || jsonb_build_array(jsonb_build_object('art', 'FR',
             'einzeltage', (select jsonb_agg(x order by x) from (select distinct unnest(einzel) as x) u)));
  end if;
  return erg;
end $$;

create or replace function public.approom_regel() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  if tg_op = 'DELETE' then r := old; else r := new; end if;
  if not exists (select 1 from personen where id = r.person_id) then return null; end if;
  insert into approom_auftraege (person_id, aktion, ab) values (r.person_id, 'wochenplan', greatest(r.gueltig_von, r.plan_ab))
  on conflict (person_id) where aktion = 'wochenplan' and status = 'offen'
  do update set ab = least(approom_auftraege.ab, excluded.ab);
  return null;
end $$;

-- ---------------------------------------------------------------------
-- Version mit ihren Regeln speichern: alles oder nichts.
--   ab     Startdatum, alt = bisheriges Startdatum beim Bearbeiten (sonst leer)
--   tage   [{wochentag, von1, bis1, von2, bis2}]
--   regeln alle Regeln der Version; mit id = bestehende, ohne = neue.
--          Bestehende Regeln der Version, die fehlen, werden gelöscht.
--          Regeln ohne Version (plan_ab leer) kommen so zur ersten Version.
-- Läuft mit den Rechten der angemeldeten Person (RLS).
-- ---------------------------------------------------------------------
create or replace function public.wochenplan_speichern(p uuid, ab date, alt date, tage jsonb, regeln jsonb)
returns void language plpgsql set search_path = public as $$
declare x jsonb; r wochenplan_regeln;
begin
  if not (ist_chef_von(p) or ist_admin()) then raise exception 'Dafür fehlt dir die Berechtigung.'; end if;
  if ab is null or jsonb_array_length(tage) = 0 then raise exception 'Der Wochenplan ist unvollständig.'; end if;

  delete from wochenmuster w where w.person_id = p and w.gueltig_ab in (ab, coalesce(alt, ab));
  insert into wochenmuster (person_id, gueltig_ab, wochentag, von1, bis1, von2, bis2)
  select p, ab, t.wochentag, t.von1, t.bis1, t.von2, t.bis2
    from jsonb_to_recordset(tage) t(wochentag smallint, von1 time, bis1 time, von2 time, bis2 time);

  delete from wochenplan_regeln q where q.person_id = p and (q.plan_ab is null or q.plan_ab in (ab, coalesce(alt, ab)))
     and not exists (select 1 from jsonb_array_elements(regeln) y where y ->> 'id' = q.id::text);
  for x in select * from jsonb_array_elements(regeln) loop
    r := jsonb_populate_record(null::wochenplan_regeln, x);
    update wochenplan_regeln q set wochentage = r.wochentage, art = r.art, von1 = r.von1, bis1 = r.bis1, von2 = r.von2, bis2 = r.bis2,
           rhythmus = r.rhythmus, alle_n = r.alle_n, monat_nr = r.monat_nr, gueltig_von = r.gueltig_von, gueltig_bis = r.gueltig_bis,
           bemerkung = r.bemerkung, plan_ab = ab
     where q.id = r.id and q.person_id = p and (q.plan_ab is null or q.plan_ab in (ab, coalesce(alt, ab)));
    if not found then
      -- clock_timestamp: Am selben Tag zählt die zuletzt erfasste Regel, die Reihenfolge muss also eindeutig sein
      insert into wochenplan_regeln (person_id, wochentage, art, von1, bis1, von2, bis2, rhythmus, alle_n, monat_nr, gueltig_von, gueltig_bis, bemerkung, erstellt, plan_ab)
      values (p, r.wochentage, r.art, r.von1, r.bis1, r.von2, r.bis2, r.rhythmus, r.alle_n, r.monat_nr, r.gueltig_von, r.gueltig_bis, r.bemerkung, clock_timestamp(), ab);
    end if;
  end loop;
end $$;

create or replace function public.wochenplan_loeschen(p uuid, ab date)
returns void language plpgsql set search_path = public as $$
begin
  if not (ist_chef_von(p) or ist_admin()) then raise exception 'Dafür fehlt dir die Berechtigung.'; end if;
  delete from wochenplan_regeln q where q.person_id = p and q.plan_ab = ab;
  delete from wochenmuster w where w.person_id = p and w.gueltig_ab = ab;
end $$;

-- ---------------------------------------------------------------------
-- Zugriff
-- ---------------------------------------------------------------------
revoke all on function public.approom_regel(), public.regel_version(), public._plan_bloecke_roh(uuid, date) from public, anon, authenticated;
revoke all on function public.plan_version(uuid, date), public.wochenplan_speichern(uuid, date, date, jsonb, jsonb), public.wochenplan_loeschen(uuid, date) from public, anon;
grant execute on function public.plan_version(uuid, date), public.wochenplan_speichern(uuid, date, date, jsonb, jsonb), public.wochenplan_loeschen(uuid, date) to authenticated;

notify pgrst, 'reload schema';
