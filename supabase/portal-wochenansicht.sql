-- =====================================================================
-- Personalportal – Wochenansichten
--   • Zeiten: jeder Tag besteht aus Blöcken (von–bis, Projekt). Ohne
--     Erfassung gelten die Blöcke laut Einsatzplan. Die Tagessumme steht
--     weiterhin in zeit_tage, die Summe pro Projekt in zeit_aufgaben;
--     Soll, Saldo und Monatsfreigabe rechnen damit wie bisher.
--   • Projekte (Tabelle aufgaben) gelten für alle; nur der Admin legt sie
--     an. Ohne Projekt = «Arbeit gemäss Einsatzplan».
--   • Halber Ferientag: gearbeitet wird der verbleibende Block laut Plan
--     (Vormittag oder Nachmittag), nicht mehr pauschal die Hälfte.
--   • Ferien verändern den Saldo nie: Das Soll sinkt um genau die Stunden,
--     die laut Einsatzplan geplant waren (nicht mehr um 8:36 h × Pensum).
--   • Überzeitkompensation: zweite Art von Antrag (Spalte art). Der Tag
--     wird geleert, das Soll bleibt, der Saldo sinkt um die geplanten
--     Stunden. Das Ferienguthaben bleibt unberührt. Wird nicht in die
--     Liste «app-room» aufgenommen.
--   • Krankheit und Militär: weitere Arten von Antrag. Sie senken das Soll
--     wie Ferien um die geplanten Stunden (Saldo unverändert), zählen aber
--     nicht zum Ferienkonto und kommen nicht auf die Liste «app-room».
--     Im Kalender sehen alle die Art der genehmigten Absenzen.
--   • Der Admin kann Absenzen für andere direkt als genehmigt erfassen.
--   • Verkürzte Arbeitstage (24.12., 31.12., Gründonnerstag, Mittwoch vor
--     Auffahrt): Soll 1 h × Pensum tiefer, Einträge enden um 16:00.
--   • Kalender: Arbeitszeiten laut Einsatzplan für die Wochenansicht.
-- Im Supabase SQL Editor nach portal-zeiten.sql ausführen.
-- Kann mehrfach ausgeführt werden. Wird eine frühere
-- portal-Datei erneut ausgeführt, danach auch diese wieder ausführen.
-- =====================================================================

alter table public.ferien_antraege add column if not exists art text not null default 'ferien';
alter table public.ferien_antraege drop constraint if exists ferien_antraege_art_check;
alter table public.ferien_antraege add constraint ferien_antraege_art_check
  check (art in ('ferien', 'kompensation', 'krankheit', 'militaer'));

create table if not exists public.zeit_bloecke (
  id         uuid primary key default gen_random_uuid(),
  person_id  uuid not null references public.personen(id) on delete cascade,
  tag        date not null,
  von        time not null,
  bis        time not null,
  aufgabe_id uuid references public.aufgaben(id) on delete restrict,  -- leer = Arbeit gemäss Einsatzplan
  check (bis > von)
);
create index if not exists zeit_bloecke_tag on public.zeit_bloecke (person_id, tag);
create index if not exists zeit_bloecke_aufgabe on public.zeit_bloecke (aufgabe_id);

-- Projekte gelten für alle, nicht mehr pro Team
alter table public.aufgaben alter column chef_id drop not null;

-- ---------------------------------------------------------------------
-- Blöcke laut Einsatzplan (intern, ohne Zugriffsprüfung, nicht freigegeben)
-- ---------------------------------------------------------------------
create or replace function public._bloecke(v1 time, b1 time, v2 time, b2 time)
returns jsonb language sql immutable as $$
  select case when v1 is null then '[]'::jsonb
              else jsonb_build_array(jsonb_build_object('von', left(v1::text, 5), 'bis', left(b1::text, 5))) end
      || case when v1 is null or v2 is null then '[]'::jsonb
              else jsonb_build_array(jsonb_build_object('von', left(v2::text, 5), 'bis', left(b2::text, 5))) end;
$$;

create or replace function public._bloecke_stunden(b jsonb)
returns numeric language sql immutable as $$
  select coalesce(sum(extract(epoch from ((x ->> 'bis')::time - (x ->> 'von')::time)) / 3600), 0)::numeric from jsonb_array_elements(b) x;
$$;

-- Regeln vor Wochenplan; vor der ersten Version gilt die erste; ganz ohne
-- Plan Mo–Fr das Tagessoll ab 08:00 mit einer Stunde Mittag ab 12:00.
create or replace function public._plan_bloecke_roh(p uuid, d date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare wd smallint := extract(isodow from d)::smallint; r record; v date; mi int;
begin
  if wd = 7 then return '[]'::jsonb; end if;
  select q.von1, q.bis1, q.von2, q.bis2 into r from wochenplan_regeln q
   where q.person_id = p and wd = any(q.wochentage)
     and d >= q.gueltig_von and (q.gueltig_bis is null or d <= q.gueltig_bis)
     and regel_trifft(q.rhythmus, q.alle_n, q.monat_nr, q.gueltig_von, d)
   order by q.erstellt desc limit 1;
  if found then return _bloecke(r.von1, r.bis1, r.von2, r.bis2); end if;
  select coalesce(max(w.gueltig_ab) filter (where w.gueltig_ab <= d), min(w.gueltig_ab)) into v from wochenmuster w where w.person_id = p;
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

-- Verkürzte Arbeitstage: Arbeitsschluss und Stunden, um die das Tagessoll bei 100 % sinkt
create or replace function public.kurztage(j int)
returns table (datum date, name text, schluss time, weniger numeric)
language sql immutable set search_path = public as $$
  select v.datum, v.name, time '16:00', 1::numeric from (values
    (ostersonntag(j) - 3,   'Gründonnerstag'),
    (ostersonntag(j) + 38,  'Mittwoch vor Auffahrt'),
    (make_date(j, 12, 24),  'Heiligabend'),
    (make_date(j, 12, 31),  'Silvester')
  ) v(datum, name) order by 1;
$$;

-- Einsatzplan mit früherem Arbeitsschluss an verkürzten Tagen
create or replace function public._plan_bloecke(p uuid, d date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare b jsonb := _plan_bloecke_roh(p, d); s time;
begin
  select k.schluss into s from kurztage(extract(year from d)::int) k where k.datum = d;
  if s is null then return b; end if;
  return coalesce((select jsonb_agg(case when (x ->> 'bis')::time > s then jsonb_set(x, '{bis}', to_jsonb(left(s::text, 5))) else x end order by x ->> 'von')
                     from jsonb_array_elements(b) x where (x ->> 'von')::time < s), '[]'::jsonb);
end $$;

-- Was an einem Tag gilt, wenn nichts erfasst ist: Plan minus Feiertag und genehmigte Ferien
create or replace function public._tag_bloecke(p uuid, d date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare b jsonb; voll boolean; vf boolean; nf boolean; mitte time;
begin
  if exists (select 1 from personen x where x.id = p and (d < x.eintritt or d > x.austritt)) then return '[]'::jsonb; end if;
  if exists (select 1 from feiertage(extract(year from d)::int) f where f.datum = d) then return '[]'::jsonb; end if;
  b := _plan_bloecke(p, d);
  select coalesce(bool_or(h.art = 'FE'), false), coalesce(bool_or(h.art = 'VF'), false), coalesce(bool_or(h.art = 'NF'), false) into voll, vf, nf
    from (select case
                   when a.von = a.bis and (a.halb_start or a.halb_ende) then case when a.halbtag = 'vormittag' then 'VF' else 'NF' end
                   when d = a.von and a.halb_start then 'NF'
                   when d = a.bis and a.halb_ende then 'VF'
                   else 'FE' end as art
            from ferien_antraege a where a.person_id = p and a.status = 'genehmigt' and d between a.von and a.bis) h;
  if voll or (vf and nf) then return '[]'::jsonb; end if;
  if not (vf or nf) or jsonb_array_length(b) = 0 then return b; end if;
  if jsonb_array_length(b) = 2 then return jsonb_build_array(b -> (case when vf then 1 else 0 end)); end if;
  mitte := date_trunc('minute', (b -> 0 ->> 'von')::time + ((b -> 0 ->> 'bis')::time - (b -> 0 ->> 'von')::time) / 2)::time;
  return jsonb_build_array(case when vf then jsonb_build_object('von', left(mitte::text, 5), 'bis', b -> 0 ->> 'bis')
                                else jsonb_build_object('von', b -> 0 ->> 'von', 'bis', left(mitte::text, 5)) end);
end $$;

-- ---------------------------------------------------------------------
-- Tagesliste (wie portal-zeiten.sql, halber Ferientag neu)
-- ---------------------------------------------------------------------
create or replace function public.zeit_tage_detail(p uuid, d_von date, d_bis date)
returns table (tag date, plan numeric, feiertag text, ferien numeric, angestellt boolean, soll numeric, ist numeric, erfasst boolean, bemerkung text)
language sql stable security definer set search_path = public as $$
  with pe as (
    select pr.eintritt, pr.austritt, pr.pensum, (select e.vollzeit_stunden / 5 from einstellungen e where e.id = 1) * pr.pensum / 100 as ts
    from personen pr where pr.id = p
  ),
  t as (select g::date as d from generate_series(d_von, d_bis, interval '1 day') g),
  ft as (
    select f.datum, min(f.name) as name
    from generate_series(extract(year from d_von)::int, extract(year from d_bis)::int) y, lateral public.feiertage(y) f
    group by f.datum
  ),
  fer as (  -- Absenzen, die das Soll senken: Ferien, Krankheit, Militär
    select f.tag, sum(f.tage) as tage
    from ferien_antraege a, lateral public.ferien_tage_detail(a.person_id, a.von, a.bis, a.halb_start, a.halb_ende) f
    where a.person_id = p and a.status = 'genehmigt' and a.art <> 'kompensation' and a.von <= d_bis and a.bis >= d_von
    group by f.tag
  )
  select t.d,
    round(x.pl, 2),
    ft.name,
    coalesce(fer.tage, 0),
    x.ang,
    round(case when not x.ang then 0
               else (case when extract(isodow from t.d) <= 5 and ft.name is null then pe.ts - coalesce(ku.weniger, 0) * pe.pensum / 100 else 0 end) - (case when fer.tage >= 1 then x.pl
                     when fer.tage > 0 then x.pl - public._bloecke_stunden(public._tag_bloecke(p, t.d)) else 0 end) end, 2),
    round(coalesce(zt.stunden, case
        when not x.ang or ft.name is not null or coalesce(fer.tage, 0) >= 1 then 0
        when fer.tage > 0 or x.komp then public._bloecke_stunden(public._tag_bloecke(p, t.d))  -- was vom Plan übrig bleibt
        else x.pl end), 2),
    zt.person_id is not null,
    zt.bemerkung
  from t cross join pe
  left join lateral (select k.weniger from public.kurztage(extract(year from t.d)::int) k where k.datum = t.d) ku on true
  cross join lateral (select case when ku.weniger is null then public.plan_stunden(p, t.d) else public._bloecke_stunden(public._plan_bloecke(p, t.d)) end as pl,
                             (pe.eintritt is null or t.d >= pe.eintritt) and (pe.austritt is null or t.d <= pe.austritt) as ang,
                             exists (select 1 from ferien_antraege k where k.person_id = p and k.status = 'genehmigt'
                                       and k.art = 'kompensation' and t.d between k.von and k.bis) as komp) x
  left join ft on ft.datum = t.d
  left join fer on fer.tag = t.d
  left join zeit_tage zt on zt.person_id = p and zt.tag = t.d
  where p = public.ich() or public.ist_chef_von(p) or public.ist_admin() or auth.uid() is null
  order by 1;
$$;

-- ---------------------------------------------------------------------
-- Monatsansicht (wie portal-zeiten.sql; Projekte für alle, «std» = Stunden laut Plan)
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
                     'zaehlt', z.angestellt and z.tag >= st, 'std', round(_bloecke_stunden(_tag_bloecke(p, z.tag)), 2), 'angestellt', z.angestellt, 'soll', z.soll, 'ist', z.ist, 'erfasst', z.erfasst) order by z.tag)
             from zeit_tage_detail(p, d1, d2) z),
    'buchungen', coalesce((select jsonb_agg(jsonb_build_object('tag', b.tag, 'aufgabe_id', b.aufgabe_id, 'stunden', b.stunden))
                             from zeit_aufgaben b where b.person_id = p and b.tag between d1 and d2), '[]'::jsonb),
    'aufgaben', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'beschreibung', a.beschreibung, 'aktiv', a.aktiv) order by a.name)
                            from aufgaben a
                           where a.aktiv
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
-- Tage mit Blöcken für die Wochenansicht (höchstens 42 Tage)
-- ---------------------------------------------------------------------
create or replace function public.zeit_woche(p uuid, d_von date, d_bis date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare st date; vorg boolean;
begin
  if not (p = ich() or ist_chef_von(p) or ist_admin()) then raise exception 'Dafür fehlt dir die Berechtigung.'; end if;
  if d_bis < d_von or d_bis > d_von + 41 then raise exception 'Ungültiger Zeitraum.'; end if;
  st := zeit_beginn(p); vorg := ist_chef_von(p) or ist_admin();
  return (select jsonb_agg(jsonb_build_object(
      'tag', z.tag, 'feiertag', z.feiertag, 'ferien', z.ferien, 'angestellt', z.angestellt, 'zaehlt', z.angestellt and z.tag >= st,
      'kompensation', z.feiertag is null and ist_arbeitstag(p, z.tag) and exists (select 1 from ferien_antraege k
        where k.person_id = p and k.status = 'genehmigt' and k.art = 'kompensation' and z.tag between k.von and k.bis),
      'absenz', (select k.art from ferien_antraege k where k.person_id = p and k.status = 'genehmigt' and z.tag between k.von and k.bis limit 1),
      'soll', z.soll, 'ist', z.ist, 'erfasst', z.erfasst, 'std', round(_bloecke_stunden(_tag_bloecke(p, z.tag)), 2),
      'status', coalesce(zm.status, 'offen'),
      'bearbeitbar', z.angestellt and z.tag >= st and (coalesce(zm.status, 'offen') in ('offen', 'zurueckgewiesen') or (vorg and zm.status = 'bestaetigt')),
      'bloecke', case when z.erfasst
        then coalesce((select jsonb_agg(jsonb_build_object('von', left(b.von::text, 5), 'bis', left(b.bis::text, 5), 'aufgabe_id', b.aufgabe_id) order by b.von)
                         from zeit_bloecke b where b.person_id = p and b.tag = z.tag), '[]'::jsonb)
        else _tag_bloecke(p, z.tag) end) order by z.tag)
    from zeit_tage_detail(p, d_von, d_bis) z
    left join zeit_monate zm on zm.person_id = p and zm.jahr = extract(year from z.tag) and zm.monat = extract(month from z.tag));
end $$;

-- ---------------------------------------------------------------------
-- Einen Tag speichern: bloecke = [{von, bis, aufgabe_id}], null = wieder laut Einsatzplan
-- ---------------------------------------------------------------------
create or replace function public.zeit_bloecke_speichern(p uuid, d date, bloecke jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare x record; zs text; ende time := '00:00';
begin
  if not (p = ich() or ist_chef_von(p) or ist_admin()) then raise exception 'Dafür fehlt dir die Berechtigung.'; end if;
  if d is null then raise exception 'Das Datum fehlt.'; end if;
  zs := coalesce((select z.status from zeit_monate z where z.person_id = p and z.jahr = extract(year from d) and z.monat = extract(month from d)), 'offen');
  if zs = 'genehmigt' or (zs = 'bestaetigt' and not (ist_chef_von(p) or ist_admin())) then
    raise exception 'Der Monat mit dem % ist bereits bestätigt oder genehmigt und kann nicht mehr geändert werden.', to_char(d, 'DD.MM.YYYY');
  end if;
  if d < zeit_beginn(p) then raise exception 'Die Zeiterfassung zählt erst ab dem %.', to_char(zeit_beginn(p), 'DD.MM.YYYY'); end if;
  if jsonb_typeof(bloecke) = 'null' then bloecke := null; end if;

  if bloecke is not null then
    if jsonb_typeof(bloecke) <> 'array' or jsonb_array_length(bloecke) > 30 then raise exception 'Ungültige Eingabe.'; end if;
    for x in select (e ->> 'von')::time as von, (e ->> 'bis')::time as bis, (e ->> 'aufgabe_id')::uuid as aid
               from jsonb_array_elements(bloecke) e order by 1 loop
      if x.von is null or x.bis is null or x.bis <= x.von then raise exception 'Das Ende muss nach dem Beginn liegen.'; end if;
      if x.von < ende then raise exception 'Die Einträge überschneiden sich.'; end if;
      ende := x.bis;
      if x.aid is not null and not exists (select 1 from aufgaben a where a.id = x.aid and (a.aktiv
           or exists (select 1 from zeit_bloecke b where b.aufgabe_id = a.id and b.person_id = p and b.tag = d))) then
        raise exception 'Dieses Projekt steht nicht zur Auswahl.';
      end if;
    end loop;
  end if;

  delete from zeit_bloecke z where z.person_id = p and z.tag = d;
  delete from zeit_aufgaben z where z.person_id = p and z.tag = d;
  delete from zeit_tage z where z.person_id = p and z.tag = d;
  if bloecke is null then return; end if;
  insert into zeit_bloecke (person_id, tag, von, bis, aufgabe_id)
    select p, d, (e ->> 'von')::time, (e ->> 'bis')::time, (e ->> 'aufgabe_id')::uuid from jsonb_array_elements(bloecke) e;
  insert into zeit_tage (person_id, tag, stunden) values (p, d, round(_bloecke_stunden(bloecke), 2));
  insert into zeit_aufgaben (person_id, tag, aufgabe_id, stunden)
    select p, d, b.aufgabe_id, greatest(0.01, round((sum(extract(epoch from (b.bis - b.von))) / 3600)::numeric, 2))
      from zeit_bloecke b where b.person_id = p and b.tag = d and b.aufgabe_id is not null group by b.aufgabe_id;
end $$;

-- ---------------------------------------------------------------------
-- Bereits erfasste Tage ohne Blöcke: hintereinander ab Arbeitsbeginn eintragen
-- (Tagessumme und Projektstunden bleiben gleich)
-- ---------------------------------------------------------------------
do $$
declare x record; a record; s time; tot numeric; rest numeric; std jsonb;
begin
  for x in select q.person_id, q.tag from (select person_id, tag from zeit_tage union select person_id, tag from zeit_aufgaben) q
            where not exists (select 1 from zeit_bloecke b where b.person_id = q.person_id and b.tag = q.tag) loop
    std := _tag_bloecke(x.person_id, x.tag);
    tot := coalesce((select z.stunden from zeit_tage z where z.person_id = x.person_id and z.tag = x.tag), _bloecke_stunden(std));
    insert into zeit_tage (person_id, tag, stunden) values (x.person_id, x.tag, round(tot, 2)) on conflict do nothing;
    if tot <= 0 then continue; end if;
    s := least(coalesce((std -> 0 ->> 'von')::time, time '08:00'), (interval '24 hours' - make_interval(mins => ceil(tot * 60)::int))::time);
    if tot >= 24 then s := '00:00'; end if;
    rest := tot;
    for a in select z.aufgabe_id, z.stunden from zeit_aufgaben z where z.person_id = x.person_id and z.tag = x.tag order by z.stunden desc loop
      insert into zeit_bloecke (person_id, tag, von, bis, aufgabe_id) values (x.person_id, x.tag, s, s + make_interval(mins => round(a.stunden * 60)::int), a.aufgabe_id);
      s := s + make_interval(mins => round(a.stunden * 60)::int); rest := rest - a.stunden;
    end loop;
    if round(rest * 60) >= 1 then
      insert into zeit_bloecke (person_id, tag, von, bis) values (x.person_id, x.tag, s,
        case when s + make_interval(mins => round(rest * 60)::int) <= s then time '24:00' else s + make_interval(mins => round(rest * 60)::int) end);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- Stunden pro Projekt (Admin: alle, Vorgesetzte: eigenes Team)
-- ---------------------------------------------------------------------
create or replace function public.projekte_auswertung(d_von date, d_bis date)
returns jsonb language sql stable security definer set search_path = public as $$
  with b as (
    select z.aufgabe_id, pr.vorname || ' ' || pr.nachname as name, sum(z.stunden) as h
      from zeit_aufgaben z join personen pr on pr.id = z.person_id
     where z.tag between d_von and d_bis and (public.ist_admin() or pr.vorgesetzt_id = public.ich())
     group by z.aufgabe_id, pr.id, pr.vorname, pr.nachname
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'beschreibung', a.beschreibung, 'aktiv', a.aktiv,
           'stunden', coalesce((select sum(b.h) from b where b.aufgabe_id = a.id), 0),
           'personen', coalesce((select jsonb_agg(jsonb_build_object('name', b.name, 'stunden', b.h) order by b.h desc) from b where b.aufgabe_id = a.id), '[]'::jsonb),
           'gebucht', exists (select 1 from zeit_aufgaben z where z.aufgabe_id = a.id))
         order by a.aktiv desc, a.name), '[]'::jsonb)
  from aufgaben a
  where public.ist_admin() or exists (select 1 from personen x where x.vorgesetzt_id = public.ich());
$$;

-- ---------------------------------------------------------------------
-- Kalender: Arbeitszeiten laut Einsatzplan (ohne Feiertage und genehmigte
-- Ferien) für alle Mitarbeitenden, höchstens 14 Tage
-- ---------------------------------------------------------------------
create or replace function public.kalender_bloecke(d_von date, d_bis date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if ich() is null then raise exception 'Dafür fehlt dir die Berechtigung.'; end if;
  if d_bis < d_von or d_bis > d_von + 13 then raise exception 'Ungültiger Zeitraum.'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('person_id', p.id, 'tag', g::date, 'bloecke', _tag_bloecke(p.id, g::date)))
    from personen p, generate_series(d_von, d_bis, interval '1 day') g
    where (p.eintritt is null or p.eintritt <= d_bis) and (p.austritt is null or p.austritt >= d_von)), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------
-- Überzeitkompensation: Antrag, Ferienkonto, Kalender, app-room
-- ---------------------------------------------------------------------
create or replace function public.ferien_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare me uuid := ich(); adm boolean := ist_admin(); chef boolean;
begin
  if tg_op = 'INSERT' then
    if new.person_id is distinct from me and not adm then
      raise exception 'Du kannst nur für dich selbst eine Absenz anfragen.';
    end if;
    if new.bis < new.von then raise exception 'Das Enddatum liegt vor dem Startdatum.'; end if;
    if new.bis - new.von > 366 then raise exception 'Ein Antrag kann höchstens ein Jahr umfassen.'; end if;
    new.tage := ferien_tage(new.person_id, new.von, new.bis, new.halb_start, new.halb_ende);
    if new.tage <= 0 then raise exception 'Im gewählten Zeitraum gibt es keine Arbeitstage.'; end if;
    if exists (select 1 from ferien_antraege a where a.person_id = new.person_id
                 and a.status in ('beantragt', 'genehmigt') and a.von <= new.bis and a.bis >= new.von) then
      raise exception 'Für diesen Zeitraum gibt es bereits einen Antrag.';
    end if;
    if new.art = 'kompensation' and new.von < zeit_beginn(new.person_id) then
      raise exception 'Überzeit lässt sich erst ab dem % kompensieren.', to_char(zeit_beginn(new.person_id), 'DD.MM.YYYY');
    end if;
    new.erstellt := now(); new.gemeldet := null; new.antwort := null;
    if adm and new.status = 'genehmigt' then  -- vom Admin direkt erfasst, ohne Antrag
      new.entschieden_von := me; new.entschieden_am := now();
    else
      new.status := 'beantragt'; new.entschieden_von := null; new.entschieden_am := null;
    end if;
    return new;
  end if;

  if new.art <> old.art or new.person_id <> old.person_id or new.von <> old.von or new.bis <> old.bis or new.halb_start <> old.halb_start
     or new.halb_ende <> old.halb_ende or new.tage <> old.tage or new.bemerkung is distinct from old.bemerkung
     or new.erstellt <> old.erstellt then
    raise exception 'Ein Antrag kann nicht geändert werden. Zieh ihn zurück und stell einen neuen.';
  end if;
  if new.status = old.status then
    -- nur «gemeldet» (Mail-Funktion) darf ohne Statuswechsel geändert werden
    if new.antwort is distinct from old.antwort or new.entschieden_von is distinct from old.entschieden_von
       or new.entschieden_am is distinct from old.entschieden_am then
      raise exception 'Diese Änderung ist nicht erlaubt.';
    end if;
    return new;
  end if;
  chef := ist_chef_von(new.person_id);
  if old.status = 'beantragt' and new.status = 'zurueckgezogen' and old.person_id = me then
    new.antwort := old.antwort; new.entschieden_von := old.entschieden_von; new.entschieden_am := old.entschieden_am;
  elsif old.status = 'beantragt' and new.status in ('genehmigt', 'abgelehnt') and (chef or adm) then
    new.entschieden_von := me; new.entschieden_am := now();
  elsif old.status = 'genehmigt' and new.status = 'storniert' and (chef or adm) then
    new.entschieden_von := me; new.entschieden_am := now();
  else
    raise exception 'Diese Änderung ist nicht erlaubt.';
  end if;
  return new;
end $$;

create or replace function public._ferien_konto(p uuid, j int)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  e einstellungen; anspruch numeric; ue numeric := 0; minus numeric := 0; korr numeric; korr_ue numeric;
  genommen numeric; bis_feb numeric; beantragt numeric; verfallen numeric := 0; vor jsonb; rest_vor numeric;
  feb_ende date := make_date(j, 3, 1) - 1;
begin
  select * into e from einstellungen where id = 1;
  anspruch := coalesce(ferien_anspruch(p, j), 0);
  if j > e.ferien_start_jahr then
    vor := _ferien_konto(p, j - 1);
    rest_vor := (vor ->> 'rest')::numeric;
    if rest_vor >= 0 then ue := rest_vor; else minus := rest_vor; end if;
  end if;
  select coalesce(sum(k.tage) filter (where k.art = 'korrektur'), 0), coalesce(sum(k.tage) filter (where k.art = 'uebertrag'), 0)
    into korr, korr_ue from ferien_korrekturen k where k.person_id = p and k.jahr = j;
  ue := ue + korr_ue;
  select coalesce(sum(d.tage), 0), coalesce(sum(d.tage) filter (where d.tag <= feb_ende), 0) into genommen, bis_feb
    from ferien_antraege a, lateral ferien_tage_detail(a.person_id, a.von, a.bis, a.halb_start, a.halb_ende) d
    where a.person_id = p and a.status = 'genehmigt' and a.art = 'ferien' and extract(year from d.tag) = j;
  select coalesce(sum(d.tage), 0) into beantragt
    from ferien_antraege a, lateral ferien_tage_detail(a.person_id, a.von, a.bis, a.halb_start, a.halb_ende) d
    where a.person_id = p and a.status = 'beantragt' and a.art = 'ferien' and extract(year from d.tag) = j;
  if current_date > feb_ende then verfallen := greatest(0, ue - bis_feb); end if;
  return jsonb_build_object(
    'jahr', j, 'anspruch', anspruch, 'uebertrag', ue, 'uebertrag_bis', feb_ende,
    'uebertrag_offen', greatest(0, ue - bis_feb), 'verfallen', verfallen,
    'korrektur', korr + minus, 'genommen', genommen, 'beantragt', beantragt,
    'rest', anspruch + ue + korr + minus - verfallen - genommen,
    'verfuegbar', anspruch + ue + korr + minus - verfallen - genommen - beantragt);
end $$;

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
      fa.ferien, fa.beantragt, fa.komp, fa.absenz
    from pers p cross join tage t
    left join lateral (
      select case
               when a.von = a.bis and (a.halb_start or a.halb_ende) then case when a.halbtag = 'vormittag' then 'VF' else 'NF' end
               when t.d = a.von and a.halb_start then 'NF'
               when t.d = a.bis and a.halb_ende then 'VF'
               else 'FE'
             end as ferien,
             a.status = 'beantragt' as beantragt, a.art = 'kompensation' as komp, a.art as absenz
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
               'tage', (select jsonb_agg(jsonb_build_object('a', z.art, 'f', z.ferien, 'b', coalesce(z.beantragt, false), 'k', coalesce(z.komp, false), 'r', z.absenz) order by z.d)
                        from zellen z where z.person_id = p.id))
             order by (p.id <> ich()), p.nachname, p.vorname)
      from pers p), '[]'::jsonb)
  ) into ergebnis;
  return ergebnis;
end $$;

create or replace function public.approom_merken() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.art <> 'ferien' then return new; end if;
  if tg_op = 'INSERT' then  -- vom Admin direkt als genehmigt erfasst
    if new.status = 'genehmigt' then
      insert into approom_auftraege (person_id, antrag_id, aktion) values (new.person_id, new.id, 'eintragen');
    end if;
    return new;
  end if;
  if new.status = old.status then return new; end if;
  if new.status = 'genehmigt' then
    insert into approom_auftraege (person_id, antrag_id, aktion) values (new.person_id, new.id, 'eintragen');
  elsif old.status = 'genehmigt' and new.status = 'storniert' then
    delete from approom_auftraege where antrag_id = new.id and aktion = 'eintragen' and status = 'offen';
    if found then return new; end if;
    insert into approom_auftraege (person_id, antrag_id, aktion) values (new.person_id, new.id, 'loeschen');
  end if;
  return new;
end $$;

drop trigger if exists approom_merken on public.ferien_antraege;
create trigger approom_merken after insert or update on public.ferien_antraege
  for each row execute function public.approom_merken();

create or replace function public.approom_soll(p uuid, j int)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not ist_admin() then raise exception 'Dafür fehlt dir die Berechtigung.'; end if;
  return jsonb_build_object(
    'ferien', coalesce((select jsonb_agg(e order by e ->> 'von')
      from ferien_antraege a, lateral jsonb_array_elements(approom_eintraege(a)) e
      where a.person_id = p and a.status = 'genehmigt' and a.art = 'ferien'
        and a.von <= make_date(j, 12, 31) and a.bis >= make_date(j, 1, 1)), '[]'::jsonb),
    'frei_serien', approom_serien(p));
end $$;

-- Stunden laut Einsatzplan, die eine Absenz freigibt (für die Vorschau im Antrag)
create or replace function public.absenz_stunden(p uuid, d_von date, d_bis date, hs boolean, he boolean, ht text)
returns numeric language plpgsql stable security definer set search_path = public as $$
declare d date; b jsonb; h numeric; tot numeric := 0; vf boolean;
begin
  if not (p = ich() or ist_chef_von(p) or ist_admin()) then raise exception 'Dafür fehlt dir die Berechtigung.'; end if;
  if d_bis < d_von or d_bis > d_von + 366 then raise exception 'Ungültiger Zeitraum.'; end if;
  for d in select g::date from generate_series(d_von, d_bis, interval '1 day') g loop
    if exists (select 1 from feiertage(extract(year from d)::int) f where f.datum = d) then continue; end if;
    b := _plan_bloecke(p, d); h := _bloecke_stunden(b);
    if (d = d_von and hs) or (d = d_bis and he) then
      vf := case when d_von = d_bis then coalesce(ht, 'vormittag') = 'vormittag' else d = d_bis and he end;
      h := case when jsonb_array_length(b) = 2 then _bloecke_stunden(jsonb_build_array(b -> (case when vf then 0 else 1 end))) else h / 2 end;
    end if;
    tot := tot + h;
  end loop;
  return round(tot, 2);
end $$;

-- ---------------------------------------------------------------------
-- Zugriff
-- ---------------------------------------------------------------------
drop function if exists public.zeit_speichern(uuid, jsonb);
drop function if exists public.aufgaben_auswertung(uuid, date, date);

alter table public.zeit_bloecke enable row level security;
drop policy if exists zb_lesen on public.zeit_bloecke;
create policy zb_lesen on public.zeit_bloecke for select to authenticated
  using (person_id = public.ich() or public.ist_chef_von(person_id) or public.ist_admin());
revoke all on public.zeit_bloecke from anon, authenticated;
grant select on public.zeit_bloecke to authenticated;  -- schreiben nur über zeit_bloecke_speichern

drop policy if exists auf_lesen on public.aufgaben;
drop policy if exists auf_schreiben on public.aufgaben;
create policy auf_lesen on public.aufgaben for select to authenticated using (public.ich() is not null);
create policy auf_schreiben on public.aufgaben for all to authenticated
  using (public.ist_admin()) with check (public.ist_admin());

revoke all on function public._bloecke(time, time, time, time), public._bloecke_stunden(jsonb), public._plan_bloecke(uuid, date), public._tag_bloecke(uuid, date),
  public._plan_bloecke_roh(uuid, date) from public, anon, authenticated;
revoke all on function public.kurztage(int) from public, anon;
grant execute on function public.kurztage(int) to authenticated;
revoke all on function public.zeit_woche(uuid, date, date), public.zeit_bloecke_speichern(uuid, date, jsonb),
  public.projekte_auswertung(date, date), public.kalender_bloecke(date, date),
  public.absenz_stunden(uuid, date, date, boolean, boolean, text) from public, anon;
grant execute on function public.zeit_woche(uuid, date, date), public.zeit_bloecke_speichern(uuid, date, jsonb),
  public.projekte_auswertung(date, date), public.kalender_bloecke(date, date),
  public.absenz_stunden(uuid, date, date, boolean, boolean, text) to authenticated;
