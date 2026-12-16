-- =====================================================================
-- Personalportal – Übertrag genehmigter Ferien in den app-room-
-- Abwesenheitskalender (Personalplanung).
-- app-room hat keine Schnittstelle: Eingetragen wird über den Browser.
-- Übertragen werden genehmigte Ferien (FE, VF, NF) und die freien Tage
-- laut Wochenplan als Terminserie «Frei».
-- Das Portal führt dafür eine Liste «Offen für app-room» (Seite
-- Admin → app-room). Nach dem Eintragen wird der Punkt abgehakt.
-- Im Supabase SQL Editor nach portal.sql und portal-ferien.sql
-- ausführen. Kann mehrfach ausgeführt werden.
-- =====================================================================

-- Nummer der Person in app-room (usr_id, z. B. 58)
alter table public.personen add column if not exists approom_nr int check (approom_nr is null or approom_nr > 0);

-- Bei einem einzelnen halben Tag: Vormittag oder Nachmittag frei.
-- Mehrere Tage: erster Tag halb = Nachmittag frei, letzter Tag halb = Vormittag frei.
alter table public.ferien_antraege add column if not exists halbtag text
  check (halbtag is null or halbtag in ('vormittag', 'nachmittag'));

create or replace function public.ferien_halbtag_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    if new.halbtag is distinct from old.halbtag then
      raise exception 'Ein Antrag kann nicht geändert werden. Zieh ihn zurück und stell einen neuen.';
    end if;
    return new;
  end if;
  if new.von = new.bis and (new.halb_start or new.halb_ende) then
    if new.halbtag is null then raise exception 'Bitte wähle, ob du am Vormittag oder am Nachmittag frei nimmst.'; end if;
  else
    new.halbtag := null;
  end if;
  return new;
end $$;
drop trigger if exists ferien_halbtag_guard on public.ferien_antraege;
create trigger ferien_halbtag_guard before insert or update on public.ferien_antraege
  for each row execute function public.ferien_halbtag_guard();

-- ---------------------------------------------------------------------
-- Einträge, die ein Antrag in app-room ergibt
--   FE = Ferien (Zeitraum), VF = Vormittag Frei, NF = Nachmittag Frei.
--   Halbe Tage immer mit 4 Stunden (sonst stimmt das Auftragsbuch nicht).
-- ---------------------------------------------------------------------
create or replace function public.approom_eintraege(a public.ferien_antraege)
returns jsonb language plpgsql stable set search_path = public as $$
declare r jsonb := '[]'::jsonb; fe_von date; fe_bis date;
begin
  if a.von = a.bis then
    if a.halb_start or a.halb_ende then
      return jsonb_build_array(jsonb_build_object('art', case when a.halbtag = 'vormittag' then 'VF' else 'NF' end,
        'von', a.von, 'bis', a.bis, 'stunden', 4));
    end if;
    return jsonb_build_array(jsonb_build_object('art', 'FE', 'von', a.von, 'bis', a.bis));
  end if;
  fe_von := a.von + case when a.halb_start then 1 else 0 end;
  fe_bis := a.bis - case when a.halb_ende then 1 else 0 end;
  if a.halb_start then r := r || jsonb_build_object('art', 'NF', 'von', a.von, 'bis', a.von, 'stunden', 4); end if;
  if fe_von <= fe_bis then r := r || jsonb_build_object('art', 'FE', 'von', fe_von, 'bis', fe_bis); end if;
  if a.halb_ende then r := r || jsonb_build_object('art', 'VF', 'von', a.bis, 'bis', a.bis, 'stunden', 4); end if;
  return r;
end $$;

-- ---------------------------------------------------------------------
-- Freie Tage laut Wochenplan als Terminserien «Frei» (FR), wöchentlich.
--   Eine Serie pro Version des Wochenplans, die heute oder später gilt:
--   von = gültig ab, bis = Tag vor der nächsten Version (leer = offen).
--   Frei = Wochentag Mo–Sa ohne Arbeitszeit. Sonntag ist nie Arbeitstag.
-- ---------------------------------------------------------------------
create or replace function public.approom_serien(p uuid)
returns jsonb language sql stable set search_path = public as $$
  with v as (
    select gueltig_ab, lead(gueltig_ab) over (order by gueltig_ab) - 1 as bis
    from (select distinct gueltig_ab from wochenmuster where person_id = p) x
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'art', 'FR', 'von', v.gueltig_ab, 'bis', v.bis,
           'wochentage', (select coalesce(jsonb_agg((array['Mo','Di','Mi','Do','Fr','Sa'])[w.wochentag] order by w.wochentag), '[]'::jsonb)
                          from wochenmuster w where w.person_id = p and w.gueltig_ab = v.gueltig_ab and w.von1 is null))
         order by v.gueltig_ab), '[]'::jsonb)
  from v where v.bis is null or v.bis >= current_date;
$$;

-- ---------------------------------------------------------------------
-- Liste «Offen für app-room»
--   eintragen / loeschen: ein Ferienantrag
--   wochenplan: Frei-Serien der Person an den aktuellen Wochenplan anpassen
-- ---------------------------------------------------------------------
create table if not exists public.approom_auftraege (
  id          uuid primary key default gen_random_uuid(),
  person_id   uuid not null references public.personen(id) on delete cascade,
  antrag_id   uuid references public.ferien_antraege(id) on delete cascade,
  ab          date,                                           -- wochenplan: frühestes geändertes «gültig ab»
  aktion      text not null check (aktion in ('eintragen', 'loeschen', 'wochenplan')),
  status      text not null default 'offen' check (status in ('offen', 'erledigt', 'problem')),
  erstellt    timestamptz not null default now(),
  erledigt_am timestamptz,
  approom_ids text check (char_length(approom_ids) <= 500),  -- Nummern der Einträge in app-room (abs_id)
  notiz       text check (char_length(notiz) <= 4000),       -- z. B. gefundene Abweichungen
  check ((aktion = 'wochenplan') = (antrag_id is null))
);
create index if not exists approom_auftraege_offen on public.approom_auftraege (status, erstellt);
create unique index if not exists approom_wochenplan_offen on public.approom_auftraege (person_id)
  where aktion = 'wochenplan' and status = 'offen';

-- Genehmigt → eintragen; Stornierung → löschen (oder noch offenes Eintragen streichen)
create or replace function public.approom_merken() returns trigger
language plpgsql security definer set search_path = public as $$
begin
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
create trigger approom_merken after update on public.ferien_antraege
  for each row execute function public.approom_merken();

-- Wochenplan gespeichert oder gelöscht → Frei-Serien anpassen (ein offener Punkt pro Person)
create or replace function public.approom_wochenplan() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  if tg_op = 'DELETE' then r := old; else r := new; end if;
  if not exists (select 1 from personen where id = r.person_id) then return null; end if; -- Person wird gelöscht
  insert into approom_auftraege (person_id, aktion, ab) values (r.person_id, 'wochenplan', r.gueltig_ab)
  on conflict (person_id) where aktion = 'wochenplan' and status = 'offen'
  do update set ab = least(approom_auftraege.ab, excluded.ab);
  return null;
end $$;
drop trigger if exists approom_wochenplan on public.wochenmuster;
create trigger approom_wochenplan after insert or update or delete on public.wochenmuster
  for each row execute function public.approom_wochenplan();

-- Beim Abhaken: Zeitpunkt setzen, sonst nichts ändern lassen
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
drop trigger if exists approom_guard on public.approom_auftraege;
create trigger approom_guard before update on public.approom_auftraege
  for each row execute function public.approom_guard();

-- Offene Punkte mit allem, was es zum Eintragen braucht
drop view if exists public.approom_liste;
create view public.approom_liste with (security_invoker = true) as
select o.id, o.aktion, o.status, o.erstellt, o.erledigt_am, o.approom_ids, o.notiz, o.ab,
       a.id as antrag_id, a.von, a.bis, a.halb_start, a.halb_ende, a.halbtag, a.status as antrag_status,
       p.id as person_id, p.vorname, p.nachname, p.approom_nr,
       case when o.aktion = 'wochenplan' then public.approom_serien(p.id) else public.approom_eintraege(a) end as eintraege,
       (select x.approom_ids from public.approom_auftraege x
         where x.antrag_id = a.id and x.aktion = 'eintragen' and x.status = 'erledigt'
         order by x.erledigt_am desc limit 1) as eingetragen_ids
from public.approom_auftraege o
join public.personen p on p.id = o.person_id
left join public.ferien_antraege a on a.id = o.antrag_id;

-- Soll-Stand einer Person für den Abgleich: genehmigte Ferien im Jahr und Frei-Serien
create or replace function public.approom_soll(p uuid, j int)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not ist_admin() then raise exception 'Dafür fehlt dir die Berechtigung.'; end if;
  return jsonb_build_object(
    'ferien', coalesce((select jsonb_agg(e order by e ->> 'von')
      from ferien_antraege a, lateral jsonb_array_elements(approom_eintraege(a)) e
      where a.person_id = p and a.status = 'genehmigt'
        and a.von <= make_date(j, 12, 31) and a.bis >= make_date(j, 1, 1)), '[]'::jsonb),
    'frei_serien', approom_serien(p));
end $$;

-- ---------------------------------------------------------------------
-- Zugriff: nur Admin
-- ---------------------------------------------------------------------
alter table public.approom_auftraege enable row level security;
drop policy if exists ar_admin_lesen on public.approom_auftraege;
drop policy if exists ar_admin_aendern on public.approom_auftraege;
create policy ar_admin_lesen on public.approom_auftraege for select to authenticated using (public.ist_admin());
create policy ar_admin_aendern on public.approom_auftraege for update to authenticated
  using (public.ist_admin()) with check (public.ist_admin());

revoke all on public.approom_auftraege, public.approom_liste from anon;
grant select, update on public.approom_auftraege to authenticated;
grant select on public.approom_liste to authenticated;

revoke all on function public.approom_merken(), public.approom_guard(), public.ferien_halbtag_guard(), public.approom_wochenplan() from public, anon, authenticated;
revoke all on function public.approom_eintraege(public.ferien_antraege), public.approom_serien(uuid), public.approom_soll(uuid, int) from public, anon;
grant execute on function public.approom_eintraege(public.ferien_antraege), public.approom_serien(uuid), public.approom_soll(uuid, int) to authenticated;
