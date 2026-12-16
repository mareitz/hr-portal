-- =====================================================================
-- Personalportal – Zeiterfassung (Über- und Minusstunden)
--   • Gearbeitet = standardmässig die Stunden laut Wochenplan und Regeln.
--     Nur Abweichungen werden erfasst (zeit_tage).
--   • Stunden können freiwillig Aufgaben zugeordnet werden (zeit_aufgaben);
--     der Rest gilt als «Allgemein». Aufgaben legt die vorgesetzte Person
--     für ihr ganzes Team fest (aufgaben).
--   • Soll: jeder Montag–Freitag zählt 43 h ÷ 5 × Pensum. Feiertage Mo–Fr
--     senken das Soll für alle (egal ob Arbeitstag), genehmigte Ferientage
--     ebenso (halber Tag = halb).
--   • Pro Monat: Mitarbeitende bestätigen, die vorgesetzte Person
--     genehmigt oder weist zurück. Beim Bestätigen und Genehmigen wird der
--     Stand (Soll/Ist) festgehalten; genehmigte Monate ändern sich nicht mehr.
--   • Saldo = Summe (Ist − Soll) ab «zeit_start» bzw. Eintritt
--     + Stunden-Korrekturen (z. B. Übertrag) durch den Admin.
-- Im Supabase SQL Editor nach portal-regeln.sql ausführen.
-- Kann mehrfach ausgeführt werden.
-- =====================================================================

alter table public.einstellungen
  add column if not exists zeit_start date not null default '2027-01-01';  -- ab hier zählt der Stundensaldo

-- ---------------------------------------------------------------------
-- Tabellen
-- ---------------------------------------------------------------------
create table if not exists public.aufgaben (
  id           uuid primary key default gen_random_uuid(),
  chef_id      uuid not null references public.personen(id) on delete cascade,
  name         text not null check (char_length(name) between 1 and 80),
  beschreibung text check (char_length(beschreibung) <= 300),
  aktiv        boolean not null default true,
  erstellt     timestamptz not null default now()
);
create index if not exists aufgaben_chef on public.aufgaben (chef_id);

-- Abweichung vom Plan: tatsächlich gearbeitete Stunden an einem Tag
create table if not exists public.zeit_tage (
  person_id uuid not null references public.personen(id) on delete cascade,
  tag       date not null,
  stunden   numeric(5,2) not null check (stunden between 0 and 24),
  bemerkung text check (char_length(bemerkung) <= 300),
  geaendert timestamptz not null default now(),
  primary key (person_id, tag)
);

-- Stunden auf Aufgaben (Rest des Tages = «Allgemein»)
create table if not exists public.zeit_aufgaben (
  person_id  uuid not null references public.personen(id) on delete cascade,
  tag        date not null,
  aufgabe_id uuid not null references public.aufgaben(id) on delete restrict,
  stunden    numeric(5,2) not null check (stunden > 0 and stunden <= 24),
  primary key (person_id, tag, aufgabe_id)
);
create index if not exists zeit_aufgaben_aufgabe on public.zeit_aufgaben (aufgabe_id, tag);

create table if not exists public.zeit_monate (
  person_id       uuid not null references public.personen(id) on delete cascade,
  jahr            int not null check (jahr between 2000 and 2100),
  monat           int not null check (monat between 1 and 12),
  status          text not null default 'offen' check (status in ('offen', 'bestaetigt', 'genehmigt', 'zurueckgewiesen')),
  soll            numeric(7,2),   -- Stand beim Bestätigen / Genehmigen
  ist             numeric(7,2),
  bestaetigt_am   timestamptz,
  entschieden_von uuid references public.personen(id) on delete set null,
  entschieden_am  timestamptz,
  kommentar       text check (char_length(kommentar) <= 1000),
  primary key (person_id, jahr, monat)
);

create table if not exists public.zeit_korrekturen (
  id           uuid primary key default gen_random_uuid(),
  person_id    uuid not null references public.personen(id) on delete cascade,
  datum        date not null,
  stunden      numeric(6,2) not null check (stunden <> 0),
  bemerkung    text not null check (char_length(bemerkung) between 1 and 500),
  erstellt_von uuid references public.personen(id) on delete set null,
  erstellt     timestamptz not null default now()
);
create index if not exists zeit_korrekturen_person on public.zeit_korrekturen (person_id, datum);

create or replace function public.zeit_korrektur_von() returns trigger
language plpgsql security definer set search_path = public as $$
begin new.erstellt_von := public.ich(); return new; end $$;
drop trigger if exists zeit_korrektur_von on public.zeit_korrekturen;
create trigger zeit_korrektur_von before insert on public.zeit_korrekturen
  for each row execute function public.zeit_korrektur_von();

-- ---------------------------------------------------------------------
-- Geplante Stunden an einem Tag (Regeln vor Wochenplan; vor der ersten
-- Version gilt die erste Version; ganz ohne Plan Mo–Fr
-- das Tagessoll). Feiertage, Ferien, Eintritt/Austritt nicht berücksichtigt.
-- ---------------------------------------------------------------------
create or replace function public.plan_stunden(p uuid, d date)
returns numeric language sql stable security definer set search_path = public as $$
  with h as (select extract(isodow from d)::smallint as wd)
  select case when h.wd = 7 then 0::numeric else coalesce(
    (select case when r.art = 'frei' then 0::numeric
                 else extract(epoch from (r.bis1 - r.von1)) / 3600 + coalesce(extract(epoch from (r.bis2 - r.von2)) / 3600, 0) end
       from wochenplan_regeln r
      where r.person_id = p and h.wd = any(r.wochentage)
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

-- ---------------------------------------------------------------------
-- Tagesliste: Plan, Feiertag, Ferien, Soll, Ist (erfasst oder laut Plan)
-- ---------------------------------------------------------------------
create or replace function public.zeit_tage_detail(p uuid, d_von date, d_bis date)
returns table (tag date, plan numeric, feiertag text, ferien numeric, angestellt boolean, soll numeric, ist numeric, erfasst boolean, bemerkung text)
language sql stable security definer set search_path = public as $$
  with pe as (
    select pr.eintritt, pr.austritt, (select e.vollzeit_stunden / 5 from einstellungen e where e.id = 1) * pr.pensum / 100 as ts
    from personen pr where pr.id = p
  ),
  t as (select g::date as d from generate_series(d_von, d_bis, interval '1 day') g),
  ft as (
    select f.datum, min(f.name) as name
    from generate_series(extract(year from d_von)::int, extract(year from d_bis)::int) y, lateral public.feiertage(y) f
    group by f.datum
  ),
  fer as (
    select f.tag, sum(f.tage) as tage
    from ferien_antraege a, lateral public.ferien_tage_detail(a.person_id, a.von, a.bis, a.halb_start, a.halb_ende) f
    where a.person_id = p and a.status = 'genehmigt' and a.von <= d_bis and a.bis >= d_von
    group by f.tag
  )
  select t.d,
    round(x.pl, 2),
    ft.name,
    coalesce(fer.tage, 0),
    x.ang,
    round(case when not x.ang then 0
               else (case when extract(isodow from t.d) <= 5 and ft.name is null then pe.ts else 0 end) - coalesce(fer.tage, 0) * pe.ts end, 2),
    round(coalesce(zt.stunden, case when x.ang and ft.name is null then x.pl * (1 - least(coalesce(fer.tage, 0), 1)) else 0 end), 2),
    zt.person_id is not null,
    zt.bemerkung
  from t cross join pe
  cross join lateral (select public.plan_stunden(p, t.d) as pl,
                             (pe.eintritt is null or t.d >= pe.eintritt) and (pe.austritt is null or t.d <= pe.austritt) as ang) x
  left join ft on ft.datum = t.d
  left join fer on fer.tag = t.d
  left join zeit_tage zt on zt.person_id = p and zt.tag = t.d
  where p = public.ich() or public.ist_chef_von(p) or public.ist_admin() or auth.uid() is null
  order by 1;
$$;

-- Ab wann zählt der Saldo für die Person?
create or replace function public.zeit_beginn(p uuid)
returns date language sql stable security definer set search_path = public as $$
  select greatest((select zeit_start from einstellungen where id = 1), coalesce(eintritt, date '1900-01-01')) from personen
  where id = p and (p = public.ich() or public.ist_chef_von(p) or public.ist_admin() or auth.uid() is null);
$$;

-- Stundensaldo bis und mit Tag «bis» (genehmigte Monate mit festgehaltenem Stand)
create or replace function public.zeit_saldo(p uuid, bis date)
returns numeric language sql stable security definer set search_path = public as $$
  with m as (
    select extract(year from z.tag)::int as j, extract(month from z.tag)::int as mo, sum(z.ist - z.soll) as diff
    from public.zeit_tage_detail(p, public.zeit_beginn(p), bis) z
    group by 1, 2
  )
  select round(
      coalesce((select sum(case when zm.status = 'genehmigt' and zm.ist is not null then zm.ist - zm.soll else m.diff end)
                  from m left join zeit_monate zm on zm.person_id = p and zm.jahr = m.j and zm.monat = m.mo), 0)
    + coalesce((select sum(k.stunden) from zeit_korrekturen k where k.person_id = p and k.datum <= bis), 0), 2)
  where p = public.ich() or public.ist_chef_von(p) or public.ist_admin() or auth.uid() is null;
$$;

-- ---------------------------------------------------------------------
-- Monatsansicht einer Person
-- ---------------------------------------------------------------------
create or replace function public.zeit_monat(p uuid, j int, m int)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  d1 date := make_date(j, m, 1);
  d2 date := (make_date(j, m, 1) + interval '1 month - 1 day')::date;
  pe personen; zm zeit_monate; st date; v_status text; selbst boolean; chef boolean; adm boolean; letzter date;
begin
  if not (p = ich() or ist_chef_von(p) or ist_admin()) then raise exception 'Dafür fehlt dir die Berechtigung.'; end if;
  select * into pe from personen where id = p;
  select * into zm from zeit_monate z where z.person_id = p and z.jahr = j and z.monat = m;
  st := zeit_beginn(p);
  v_status := coalesce(zm.status, 'offen');
  selbst := p = ich(); chef := ist_chef_von(p); adm := ist_admin();
  letzter := d2 - case extract(isodow from d2)::int when 6 then 1 when 7 then 2 else 0 end;
  return jsonb_build_object(
    'person', jsonb_build_object('id', pe.id, 'name', pe.vorname || ' ' || pe.nachname, 'pensum', pe.pensum, 'vorgesetzt_id', pe.vorgesetzt_id),
    'beginn', st,
    'tagessoll', round((select e.vollzeit_stunden / 5 from einstellungen e where e.id = 1) * pe.pensum / 100, 2),
    'status', v_status, 'kommentar', zm.kommentar, 'bestaetigt_am', zm.bestaetigt_am, 'entschieden_am', zm.entschieden_am,
    'entschieden_von', (select x.vorname || ' ' || x.nachname from personen x where x.id = zm.entschieden_von),
    'tage', (select jsonb_agg(jsonb_build_object('tag', z.tag, 'plan', z.plan, 'feiertag', z.feiertag, 'ferien', z.ferien,
                     'zaehlt', z.angestellt and z.tag >= st, 'angestellt', z.angestellt, 'soll', z.soll, 'ist', z.ist, 'erfasst', z.erfasst) order by z.tag)
             from zeit_tage_detail(p, d1, d2) z),
    'buchungen', coalesce((select jsonb_agg(jsonb_build_object('tag', b.tag, 'aufgabe_id', b.aufgabe_id, 'stunden', b.stunden))
                             from zeit_aufgaben b where b.person_id = p and b.tag between d1 and d2), '[]'::jsonb),
    'aufgaben', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'beschreibung', a.beschreibung, 'aktiv', a.aktiv) order by a.name)
                            from aufgaben a
                           where (a.chef_id = pe.vorgesetzt_id and a.aktiv)
                              or a.id in (select b.aufgabe_id from zeit_aufgaben b where b.person_id = p and b.tag between d1 and d2)), '[]'::jsonb),
    'soll', (select coalesce(sum(z.soll), 0) from zeit_tage_detail(p, greatest(d1, st), d2) z),
    'ist',  (select coalesce(sum(z.ist), 0)  from zeit_tage_detail(p, greatest(d1, st), d2) z),
    'saldo_vorher', zeit_saldo(p, d1 - 1),
    'saldo_heute', zeit_saldo(p, least(d2, current_date)),
    'jahr', (select jsonb_build_object('soll', coalesce(sum(z.soll), 0),
                                       'soll_bis_heute', coalesce(sum(z.soll) filter (where z.tag <= current_date), 0),
                                       'ist_bis_heute', coalesce(sum(z.ist) filter (where z.tag <= current_date), 0))
             from zeit_tage_detail(p, greatest(make_date(j, 1, 1), st), make_date(j, 12, 31)) z),
    'darf_bearbeiten', (selbst and v_status in ('offen', 'zurueckgewiesen')) or ((chef or adm) and v_status <> 'genehmigt'),
    'darf_bestaetigen', (selbst or adm) and v_status in ('offen', 'zurueckgewiesen') and (current_date >= letzter or adm),
    'bestaetigen_ab', letzter,
    'darf_zuruecknehmen', (selbst or adm) and v_status = 'bestaetigt',
    'darf_genehmigen', (chef or adm) and v_status = 'bestaetigt',
    'darf_oeffnen', adm and v_status = 'genehmigt'
  );
end $$;

-- ---------------------------------------------------------------------
-- Speichern: tage = [{tag, stunden (null = laut Plan), bemerkung, aufgaben: [{id, stunden}]}]
-- Ersetzt für jeden genannten Tag die erfassten Werte.
-- ---------------------------------------------------------------------
create or replace function public.zeit_speichern(p uuid, tage jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare e jsonb; a jsonb; t date; h numeric; summe numeric; eff numeric; zs text; chef uuid; aid uuid;
begin
  if not (p = ich() or ist_chef_von(p) or ist_admin()) then raise exception 'Dafür fehlt dir die Berechtigung.'; end if;
  select vorgesetzt_id into chef from personen where id = p;
  for e in select value from jsonb_array_elements(tage) loop
    t := (e ->> 'tag')::date;
    zs := coalesce((select z.status from zeit_monate z where z.person_id = p and z.jahr = extract(year from t) and z.monat = extract(month from t)), 'offen');
    if zs = 'genehmigt' or (zs = 'bestaetigt' and not (ist_chef_von(p) or ist_admin())) then
      raise exception 'Der Monat mit dem % ist bereits bestätigt oder genehmigt und kann nicht mehr geändert werden.', to_char(t, 'DD.MM.YYYY');
    end if;
    delete from zeit_aufgaben z where z.person_id = p and z.tag = t;
    delete from zeit_tage z where z.person_id = p and z.tag = t;
    if e ->> 'stunden' is not null then
      h := round((e ->> 'stunden')::numeric, 2);
      if h < 0 or h > 24 then raise exception 'Am %: Die Stunden müssen zwischen 0 und 24 liegen.', to_char(t, 'DD.MM.YYYY'); end if;
      insert into zeit_tage (person_id, tag, stunden, bemerkung) values (p, t, h, nullif(trim(e ->> 'bemerkung'), ''));
    end if;
    summe := 0;
    for a in select value from jsonb_array_elements(coalesce(e -> 'aufgaben', '[]'::jsonb)) loop
      aid := (a ->> 'id')::uuid; h := round((a ->> 'stunden')::numeric, 2);
      if h is null or h <= 0 then continue; end if;
      if not exists (select 1 from aufgaben x where x.id = aid and x.chef_id = chef) then
        raise exception 'Diese Aufgabe gehört nicht zu deinem Team.';
      end if;
      insert into zeit_aufgaben (person_id, tag, aufgabe_id, stunden) values (p, t, aid, h);
      summe := summe + h;
    end loop;
    select z.ist into eff from zeit_tage_detail(p, t, t) z;
    if summe > coalesce(eff, 0) + 0.005 then
      raise exception 'Am %: Auf Aufgaben sind % h verbucht, gearbeitet aber nur % h.', to_char(t, 'DD.MM.YYYY'), summe, coalesce(eff, 0);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- Monat bestätigen, zurücknehmen, genehmigen, zurückweisen, wieder öffnen
-- ---------------------------------------------------------------------
create or replace function public.zeit_status(p uuid, j int, m int, aktion text, grund text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  d1 date := make_date(j, m, 1);
  d2 date := (make_date(j, m, 1) + interval '1 month - 1 day')::date;
  zs text; s_soll numeric; s_ist numeric; letzter date;
begin
  if not (p = ich() or ist_chef_von(p) or ist_admin()) then raise exception 'Dafür fehlt dir die Berechtigung.'; end if;
  zs := coalesce((select z.status from zeit_monate z where z.person_id = p and z.jahr = j and z.monat = m), 'offen');
  select coalesce(sum(z.soll), 0), coalesce(sum(z.ist), 0) into s_soll, s_ist
    from zeit_tage_detail(p, greatest(d1, zeit_beginn(p)), d2) z;
  letzter := d2 - case extract(isodow from d2)::int when 6 then 1 when 7 then 2 else 0 end;

  if aktion = 'bestaetigen' then
    if not (p = ich() or ist_admin()) then raise exception 'Bestätigen kann nur die Person selbst.'; end if;
    if zs not in ('offen', 'zurueckgewiesen') then raise exception 'Dieser Monat ist bereits bestätigt.'; end if;
    if current_date < letzter and not ist_admin() then
      raise exception 'Der Monat kann erst ab dem % bestätigt werden.', to_char(letzter, 'DD.MM.YYYY');
    end if;
    insert into zeit_monate as z (person_id, jahr, monat, status, soll, ist, bestaetigt_am)
      values (p, j, m, 'bestaetigt', s_soll, s_ist, now())
      on conflict (person_id, jahr, monat) do update
        set status = 'bestaetigt', soll = excluded.soll, ist = excluded.ist, bestaetigt_am = now(),
            entschieden_von = null, entschieden_am = null;
  elsif aktion = 'zuruecknehmen' then
    if not (p = ich() or ist_admin()) then raise exception 'Dafür fehlt dir die Berechtigung.'; end if;
    if zs <> 'bestaetigt' then raise exception 'Nur ein bestätigter, noch nicht genehmigter Monat kann zurückgenommen werden.'; end if;
    update zeit_monate z set status = 'offen', soll = null, ist = null, bestaetigt_am = null
      where z.person_id = p and z.jahr = j and z.monat = m;
  elsif aktion in ('genehmigen', 'zurueckweisen') then
    if not (ist_chef_von(p) or ist_admin()) then raise exception 'Genehmigen kann nur die vorgesetzte Person oder der Admin.'; end if;
    if zs <> 'bestaetigt' then raise exception 'Der Monat ist noch nicht bestätigt.'; end if;
    if aktion = 'zurueckweisen' and coalesce(trim(grund), '') = '' then raise exception 'Bitte einen Grund für die Zurückweisung angeben.'; end if;
    update zeit_monate z
       set status = case when aktion = 'genehmigen' then 'genehmigt' else 'zurueckgewiesen' end,
           soll = case when aktion = 'genehmigen' then s_soll end,
           ist  = case when aktion = 'genehmigen' then s_ist end,
           entschieden_von = ich(), entschieden_am = now(), kommentar = nullif(trim(grund), '')
     where z.person_id = p and z.jahr = j and z.monat = m;
  elsif aktion = 'oeffnen' then
    if not ist_admin() then raise exception 'Wieder öffnen kann nur der Admin.'; end if;
    if zs <> 'genehmigt' then raise exception 'Der Monat ist nicht genehmigt.'; end if;
    update zeit_monate z set status = 'offen', soll = null, ist = null, bestaetigt_am = null,
           entschieden_von = ich(), entschieden_am = now(), kommentar = nullif(trim(grund), '')
     where z.person_id = p and z.jahr = j and z.monat = m;
  else
    raise exception 'Unbekannte Aktion.';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Übersicht für Vorgesetzte (eigenes Team) und Admin (alle)
-- ---------------------------------------------------------------------
create or replace function public.zeit_team(j int, m int)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  d1 date := make_date(j, m, 1);
  d2 date := (make_date(j, m, 1) + interval '1 month - 1 day')::date;
  r jsonb := '[]'::jsonb; x record; s_soll numeric; s_ist numeric; zm zeit_monate;
begin
  for x in
    select pr.id, pr.vorname, pr.nachname, pr.vorgesetzt_id from personen pr
     where (pr.vorgesetzt_id = ich() or ist_admin()) and ich() is not null
       and (pr.eintritt is null or pr.eintritt <= d2) and (pr.austritt is null or pr.austritt >= d1)
     order by pr.nachname, pr.vorname
  loop
    select coalesce(sum(z.soll), 0), coalesce(sum(z.ist), 0) into s_soll, s_ist
      from zeit_tage_detail(x.id, greatest(d1, zeit_beginn(x.id)), d2) z;
    zm := null;
    select * into zm from zeit_monate z where z.person_id = x.id and z.jahr = j and z.monat = m;
    r := r || jsonb_build_object('id', x.id, 'name', x.vorname || ' ' || x.nachname, 'vorgesetzt_id', x.vorgesetzt_id,
      'status', coalesce(zm.status, 'offen'), 'bestaetigt_am', zm.bestaetigt_am, 'kommentar', zm.kommentar,
      'soll', coalesce(zm.soll, s_soll), 'ist', coalesce(zm.ist, s_ist),
      'saldo', zeit_saldo(x.id, least(d2, current_date)));
  end loop;
  return r;
end $$;

-- Stunden pro Aufgabe eines Teams im Zeitraum (mit Aufteilung nach Person)
create or replace function public.aufgaben_auswertung(c uuid, d_von date, d_bis date)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'beschreibung', a.beschreibung, 'aktiv', a.aktiv,
           'stunden', coalesce((select sum(b.stunden) from zeit_aufgaben b where b.aufgabe_id = a.id and b.tag between d_von and d_bis), 0),
           'personen', coalesce((select jsonb_agg(jsonb_build_object('name', q.name, 'stunden', q.h) order by q.h desc)
                                   from (select pr.vorname || ' ' || pr.nachname as name, sum(b.stunden) as h
                                           from zeit_aufgaben b join personen pr on pr.id = b.person_id
                                          where b.aufgabe_id = a.id and b.tag between d_von and d_bis
                                          group by 1) q), '[]'::jsonb),
           'gebucht', exists (select 1 from zeit_aufgaben b where b.aufgabe_id = a.id))
         order by a.aktiv desc, a.name), '[]'::jsonb)
  from aufgaben a
  where a.chef_id = c and (c = public.ich() or public.ist_admin());
$$;

-- ---------------------------------------------------------------------
-- Zugriffsregeln
-- ---------------------------------------------------------------------
alter table public.aufgaben         enable row level security;
alter table public.zeit_tage        enable row level security;
alter table public.zeit_aufgaben    enable row level security;
alter table public.zeit_monate      enable row level security;
alter table public.zeit_korrekturen enable row level security;

drop policy if exists auf_lesen on public.aufgaben;
drop policy if exists auf_schreiben on public.aufgaben;
create policy auf_lesen on public.aufgaben for select to authenticated
  using (chef_id = public.ich() or chef_id = public.mein_chef() or public.ist_admin());
create policy auf_schreiben on public.aufgaben for all to authenticated
  using ((chef_id = public.ich() and exists (select 1 from public.personen x where x.id = public.ich() and x.rolle in ('vorgesetzt', 'admin'))) or public.ist_admin())
  with check ((chef_id = public.ich() and exists (select 1 from public.personen x where x.id = public.ich() and x.rolle in ('vorgesetzt', 'admin'))) or public.ist_admin());

drop policy if exists zt_lesen on public.zeit_tage;
drop policy if exists za_lesen on public.zeit_aufgaben;
drop policy if exists zm_lesen on public.zeit_monate;
drop policy if exists zk_lesen on public.zeit_korrekturen;
drop policy if exists zk_admin on public.zeit_korrekturen;
create policy zt_lesen on public.zeit_tage for select to authenticated
  using (person_id = public.ich() or public.ist_chef_von(person_id) or public.ist_admin());
create policy za_lesen on public.zeit_aufgaben for select to authenticated
  using (person_id = public.ich() or public.ist_chef_von(person_id) or public.ist_admin());
create policy zm_lesen on public.zeit_monate for select to authenticated
  using (person_id = public.ich() or public.ist_chef_von(person_id) or public.ist_admin());
create policy zk_lesen on public.zeit_korrekturen for select to authenticated
  using (person_id = public.ich() or public.ist_chef_von(person_id) or public.ist_admin());
create policy zk_admin on public.zeit_korrekturen for all to authenticated
  using (public.ist_admin()) with check (public.ist_admin());

revoke all on public.aufgaben, public.zeit_tage, public.zeit_aufgaben, public.zeit_monate, public.zeit_korrekturen from anon, authenticated;
grant select, insert, update, delete on public.aufgaben, public.zeit_korrekturen to authenticated;
grant select on public.zeit_tage, public.zeit_aufgaben, public.zeit_monate to authenticated;  -- schreiben nur über die Funktionen

revoke all on function public.zeit_korrektur_von() from public, anon, authenticated;
revoke all on function public.plan_stunden(uuid, date), public.zeit_tage_detail(uuid, date, date), public.zeit_beginn(uuid),
  public.zeit_saldo(uuid, date), public.zeit_monat(uuid, int, int), public.zeit_speichern(uuid, jsonb),
  public.zeit_status(uuid, int, int, text, text), public.zeit_team(int, int), public.aufgaben_auswertung(uuid, date, date) from public, anon;
grant execute on function public.plan_stunden(uuid, date), public.zeit_tage_detail(uuid, date, date), public.zeit_beginn(uuid),
  public.zeit_saldo(uuid, date), public.zeit_monat(uuid, int, int), public.zeit_speichern(uuid, jsonb),
  public.zeit_status(uuid, int, int, text, text), public.zeit_team(int, int), public.aufgaben_auswertung(uuid, date, date) to authenticated;
