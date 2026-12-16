-- =====================================================================
-- Personalportal – Regeln für den Wochenplan (Rhythmen)
--   Der Wochenplan (Versionen mit «gültig ab») ist der Grundplan.
--   Regeln übersteuern ihn an einzelnen Wochentagen:
--     • alle n Wochen (1–4) ab dem Startdatum, oder
--     • monatlich am 1./2./3./4./letzten Wochentag im Monat (mehrere möglich).
--   Art «frei» oder «arbeit» (mit Zeiten). Gelten mehrere Regeln am selben
--   Tag, gewinnt die zuletzt erfasste.
--   Kalender, Ferienzählung und app-room-Liste rechnen damit.
-- Im Supabase SQL Editor nach portal-kalender.sql ausführen.
-- Kann mehrfach ausgeführt werden.
-- =====================================================================

create table if not exists public.wochenplan_regeln (
  id          uuid primary key default gen_random_uuid(),
  person_id   uuid not null references public.personen(id) on delete cascade,
  wochentage  smallint[] not null check (cardinality(wochentage) between 1 and 6 and wochentage <@ array[1,2,3,4,5,6]::smallint[]),
  art         text not null check (art in ('arbeit', 'frei')),
  von1 time, bis1 time, von2 time, bis2 time,
  rhythmus    text not null check (rhythmus in ('wochen', 'monat')),
  alle_n      smallint check (alle_n between 1 and 4),                       -- rhythmus = wochen
  monat_nr    smallint[] check (monat_nr <@ array[1,2,3,4,5]::smallint[]),   -- rhythmus = monat; 5 = letzter
  gueltig_von date not null,
  gueltig_bis date,
  bemerkung   text check (char_length(bemerkung) <= 200),
  erstellt    timestamptz not null default now(),
  check (gueltig_bis is null or gueltig_bis >= gueltig_von),
  check ((rhythmus = 'wochen') = (alle_n is not null)),
  check ((rhythmus = 'monat') = (monat_nr is not null and cardinality(monat_nr) >= 1)),
  check (case when art = 'frei' then von1 is null and von2 is null else von1 is not null end),
  check ((von1 is null) = (bis1 is null) and (von2 is null) = (bis2 is null)),
  check (von1 is null or bis1 > von1),
  check (von2 is null or (von1 is not null and von2 >= bis1 and bis2 > von2))
);
create index if not exists wochenplan_regeln_person on public.wochenplan_regeln (person_id);

-- Trifft eine Regel auf den Tag d? (Wochentag wird separat geprüft)
create or replace function public.regel_trifft(rhythmus text, alle_n int, monat_nr smallint[], start date, d date)
returns boolean language sql immutable as $$
  select case rhythmus
    when 'wochen' then ((date_trunc('week', d)::date - date_trunc('week', start)::date) / 7) % alle_n = 0
    when 'monat' then ((extract(day from d)::int + 6) / 7)::smallint = any(monat_nr)
                      or (5::smallint = any(monat_nr) and extract(month from d + 7) <> extract(month from d))
    else false
  end;
$$;

-- Arbeitet die Person am Tag d? (Feiertage, Eintritt/Austritt und Ferien nicht berücksichtigt)
-- Vor der ersten Wochenplan-Version gilt die erste Version.
create or replace function public.ist_arbeitstag(p uuid, d date)
returns boolean language sql stable security definer set search_path = public as $$
  select case when extract(isodow from d) = 7 then false else coalesce(
    (select r.art = 'arbeit' from wochenplan_regeln r
      where r.person_id = p and extract(isodow from d)::smallint = any(r.wochentage)
        and d >= r.gueltig_von and (r.gueltig_bis is null or d <= r.gueltig_bis)
        and regel_trifft(r.rhythmus, r.alle_n, r.monat_nr, r.gueltig_von, d)
      order by r.erstellt desc limit 1),
    (select case when v.v is null then extract(isodow from d) <= 5
                 else exists (select 1 from wochenmuster w where w.person_id = p and w.gueltig_ab = v.v
                                and w.wochentag = extract(isodow from d) and w.von1 is not null) end
       from (select coalesce(max(gueltig_ab) filter (where gueltig_ab <= d), min(gueltig_ab)) as v from wochenmuster where person_id = p) v)
  ) end;
$$;

-- ---------------------------------------------------------------------
-- Ferienzählung: Arbeitstage laut Wochenplan und Regeln, ohne Feiertage
-- ---------------------------------------------------------------------
create or replace function public.ferien_tage_detail(p uuid, d_von date, d_bis date, hs boolean, he boolean)
returns table (tag date, tage numeric)
language sql stable security definer set search_path = public as $$
  with t as (
    select g::date as d from generate_series(d_von, least(d_bis, d_von + 400), interval '1 day') g
  ),
  ft as (
    select f.datum from generate_series(extract(year from d_von)::int, extract(year from d_bis)::int) y,
         lateral public.feiertage(y) f
  )
  select t.d, (case when (t.d = d_von and hs) or (t.d = d_bis and he) then 0.5 else 1 end)::numeric
  from t
  where (p = public.ich() or public.ist_chef_von(p) or public.ist_admin() or auth.uid() is null)
    and t.d not in (select datum from ft)
    and public.ist_arbeitstag(p, t.d)
  order by 1;
$$;

-- ---------------------------------------------------------------------
-- Kalender (wie portal-kalender.sql, Arbeitstag neu über ist_arbeitstag)
-- ---------------------------------------------------------------------
create or replace function public.kalender(j int, m int)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare von date; bis date; ergebnis jsonb;
begin
  if ich() is null then raise exception 'Dafür fehlt dir die Berechtigung.'; end if;
  if j not between 2000 and 2100 or m not between 1 and 12 then raise exception 'Ungültiger Monat.'; end if;
  von := make_date(j, m, 1);
  bis := (von + interval '1 month' - interval '1 day')::date;

  with tage as (
    select g::date as d from generate_series(von, bis, interval '1 day') g
  ),
  ft as (select f.datum, f.name from feiertage(j) f),
  pers as (
    select p.id, p.vorname, p.nachname, p.eintritt, p.austritt
    from personen p
    where (p.eintritt is null or p.eintritt <= bis) and (p.austritt is null or p.austritt >= von)
  ),
  zellen as (
    select p.id as person_id, t.d,
      case
        when (p.eintritt is not null and t.d < p.eintritt) or (p.austritt is not null and t.d > p.austritt) then 'aus'
        when exists (select 1 from ft where ft.datum = t.d) then 'feiertag'
        when ist_arbeitstag(p.id, t.d) then 'arbeit'
        else 'frei'
      end as art,
      fa.ferien, fa.beantragt
    from pers p cross join tage t
    left join lateral (
      select case
               when a.von = a.bis and (a.halb_start or a.halb_ende) then case when a.halbtag = 'vormittag' then 'VF' else 'NF' end
               when t.d = a.von and a.halb_start then 'NF'
               when t.d = a.bis and a.halb_ende then 'VF'
               else 'FE'
             end as ferien,
             a.status = 'beantragt' as beantragt
      from ferien_antraege a
      where a.person_id = p.id and t.d between a.von and a.bis
        and (a.status = 'genehmigt'
             or (a.status = 'beantragt' and (p.id = ich() or ist_chef_von(p.id) or ist_admin())))
      order by (a.status = 'genehmigt') desc
      limit 1
    ) fa on true
  )
  select jsonb_build_object(
    'jahr', j, 'monat', m,
    'feiertage', coalesce((select jsonb_agg(jsonb_build_object('datum', ft.datum, 'name', ft.name) order by ft.datum)
                           from ft where ft.datum between von and bis), '[]'::jsonb),
    'personen', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id, 'name', p.vorname || ' ' || p.nachname, 'ich', p.id = ich(),
               'tage', (select jsonb_agg(jsonb_build_object('a', z.art, 'f', z.ferien, 'b', coalesce(z.beantragt, false)) order by z.d)
                        from zellen z where z.person_id = p.id))
             order by (p.id <> ich()), p.nachname, p.vorname)
      from pers p), '[]'::jsonb)
  ) into ergebnis;
  return ergebnis;
end $$;

-- ---------------------------------------------------------------------
-- Frei-Serien für app-room ab heute
--   Zeitraum ab heute wird an jedem Wechsel (neue Version, Regel beginnt
--   oder endet) unterteilt. Pro Abschnitt und Wochentag:
--   • nur Wochen-Rhythmen: wöchentliche Serien «alle L Wochen»
--     (L = kleinstes gemeinsames Vielfaches), eine pro Startwoche
--   • eine Monatsregel: einzelne freie Tage bis Ende nächsten Jahres
--   Rückgabe: [{art:'FR', von, bis|null, alle_wochen, wochentage:[…]}, …,
--              {art:'FR', einzeltage:['JJJJ-MM-TT', …]}]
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
               where x.person_id = p and wd::smallint = any(x.wochentage)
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

-- Offene Punkte: «ab» darf beim Zusammenfassen früher werden
create or replace function public.approom_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.person_id <> old.person_id or new.antrag_id is distinct from old.antrag_id or new.aktion <> old.aktion
     or (new.ab is distinct from old.ab and not (old.status = 'offen' and new.status = 'offen' and new.ab < old.ab))
     or new.erstellt <> old.erstellt then
    raise exception 'Diese Änderung ist nicht erlaubt.';
  end if;
  new.erledigt_am := case when new.status = 'offen' then null when new.status <> old.status then now() else old.erledigt_am end;
  return new;
end $$;

-- Regel gespeichert oder gelöscht → Frei-Serien in app-room anpassen
create or replace function public.approom_regel() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  if tg_op = 'DELETE' then r := old; else r := new; end if;
  if not exists (select 1 from personen where id = r.person_id) then return null; end if;
  insert into approom_auftraege (person_id, aktion, ab) values (r.person_id, 'wochenplan', r.gueltig_von)
  on conflict (person_id) where aktion = 'wochenplan' and status = 'offen'
  do update set ab = least(approom_auftraege.ab, excluded.ab);
  return null;
end $$;
drop trigger if exists approom_regel on public.wochenplan_regeln;
create trigger approom_regel after insert or update or delete on public.wochenplan_regeln
  for each row execute function public.approom_regel();

-- ---------------------------------------------------------------------
-- Zugriff wie beim Wochenplan
-- ---------------------------------------------------------------------
alter table public.wochenplan_regeln enable row level security;
drop policy if exists wr_lesen on public.wochenplan_regeln;
drop policy if exists wr_schreiben on public.wochenplan_regeln;
create policy wr_lesen on public.wochenplan_regeln for select to authenticated
  using (person_id = public.ich() or public.ist_chef_von(person_id) or public.ist_admin());
create policy wr_schreiben on public.wochenplan_regeln for all to authenticated
  using (public.ist_chef_von(person_id) or public.ist_admin())
  with check (public.ist_chef_von(person_id) or public.ist_admin());

revoke all on public.wochenplan_regeln from anon;
grant select, insert, update, delete on public.wochenplan_regeln to authenticated;
revoke all on function public.approom_regel() from public, anon, authenticated;
revoke all on function public.ist_arbeitstag(uuid, date), public.regel_trifft(text, int, smallint[], date, date) from public, anon;
grant execute on function public.ist_arbeitstag(uuid, date), public.regel_trifft(text, int, smallint[], date, date) to authenticated;
