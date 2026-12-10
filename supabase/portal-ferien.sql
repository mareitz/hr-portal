-- =====================================================================
-- Personalportal – Etappe 2: Ferien
-- Voraussetzung: supabase/portal.sql (Etappe 1). Im SQL Editor komplett
-- ausführen. Kann mehrfach ausgeführt werden.
-- =====================================================================

create extension if not exists pg_net;

alter table public.einstellungen
  add column if not exists ferien_start_jahr int not null default 2027,  -- ab diesem Jahr wird der Übertrag automatisch berechnet
  add column if not exists mail_webhook_url text;                        -- Adresse der Funktion «ferien-mail»; leer = keine Mails

do $$ begin
  create type public.ferien_status as enum ('beantragt', 'genehmigt', 'abgelehnt', 'zurueckgezogen', 'storniert');
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------
-- Tabellen
-- ---------------------------------------------------------------------
create table if not exists public.ferien_antraege (
  id              uuid primary key default gen_random_uuid(),
  person_id       uuid not null references public.personen(id) on delete cascade,
  von             date not null,
  bis             date not null,
  halb_start      boolean not null default false,  -- erster Tag nur halb
  halb_ende       boolean not null default false,  -- letzter Tag nur halb
  tage            numeric(5,1) not null default 0, -- beim Antrag berechnet
  bemerkung       text check (char_length(bemerkung) <= 1000),
  status          public.ferien_status not null default 'beantragt',
  antwort         text check (char_length(antwort) <= 1000),
  entschieden_von uuid references public.personen(id) on delete set null,
  entschieden_am  timestamptz,
  gemeldet        public.ferien_status,            -- zuletzt per Mail gemeldeter Status
  erstellt        timestamptz not null default now(),
  check (bis >= von)
);
create index if not exists ferien_antraege_person on public.ferien_antraege (person_id, von);

create table if not exists public.ferien_korrekturen (
  id          uuid primary key default gen_random_uuid(),
  person_id   uuid not null references public.personen(id) on delete cascade,
  jahr        int not null check (jahr between 2000 and 2100),
  art         text not null check (art in ('uebertrag', 'korrektur')),  -- Übertrag verfällt Ende Februar, Korrektur nicht
  tage        numeric(5,1) not null check (tage <> 0),
  bemerkung   text not null check (char_length(bemerkung) between 1 and 500),
  erstellt_von uuid references public.personen(id) on delete set null,
  erstellt    timestamptz not null default now()
);
create index if not exists ferien_korrekturen_person on public.ferien_korrekturen (person_id, jahr);

-- ---------------------------------------------------------------------
-- Ferientage eines Zeitraums: nur Arbeitstage laut Wochenplan (gültige
-- Version am jeweiligen Tag), ohne Feiertage. Ohne Wochenplan gilt Mo–Fr.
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
  left join lateral (
    select max(w.gueltig_ab) as v from wochenmuster w where w.person_id = p and w.gueltig_ab <= t.d
  ) ver on true
  where (p = public.ich() or public.ist_chef_von(p) or public.ist_admin() or auth.uid() is null)
    and extract(isodow from t.d) between 1 and 6
    and t.d not in (select datum from ft)
    and case
          when ver.v is null then extract(isodow from t.d) between 1 and 5
          else exists (select 1 from wochenmuster w where w.person_id = p and w.gueltig_ab = ver.v
                         and w.wochentag = extract(isodow from t.d) and w.von1 is not null)
        end
  order by 1;
$$;

create or replace function public.ferien_tage(p uuid, d_von date, d_bis date, hs boolean, he boolean)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(tage), 0) from public.ferien_tage_detail(p, d_von, d_bis, hs, he);
$$;

-- Anspruch im Jahr: Vollzeit-Tage × Pensum (oder eigener Wert), anteilig bei Ein-/Austritt, auf halbe Tage gerundet
create or replace function public.ferien_anspruch(p uuid, j int)
returns numeric language sql stable security definer set search_path = public as $$
  select case when x.bis < x.von then 0
              else round(x.basis * ((x.bis - x.von + 1)::numeric / (make_date(j, 12, 31) - make_date(j, 1, 1) + 1)) * 2) / 2 end
  from (
    select coalesce(pe.ferien_anspruch, e.ferientage_vollzeit * pe.pensum / 100) as basis,
           greatest(make_date(j, 1, 1), coalesce(pe.eintritt, make_date(j, 1, 1))) as von,
           least(make_date(j, 12, 31), coalesce(pe.austritt, make_date(j, 12, 31))) as bis
    from personen pe cross join einstellungen e where pe.id = p and e.id = 1
      and (p = public.ich() or public.ist_chef_von(p) or public.ist_admin() or auth.uid() is null)
  ) x;
$$;

-- ---------------------------------------------------------------------
-- Ferienkonto eines Jahres
--   Übertrag = Rest des Vorjahres (positiv), verfällt Ende Februar, soweit
--   nicht bis dann bezogen. Ein Minus aus dem Vorjahr wird abgezogen und
--   verfällt nicht.
-- ---------------------------------------------------------------------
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
    where a.person_id = p and a.status = 'genehmigt' and extract(year from d.tag) = j;
  select coalesce(sum(d.tage), 0) into beantragt
    from ferien_antraege a, lateral ferien_tage_detail(a.person_id, a.von, a.bis, a.halb_start, a.halb_ende) d
    where a.person_id = p and a.status = 'beantragt' and extract(year from d.tag) = j;
  if current_date > feb_ende then verfallen := greatest(0, ue - bis_feb); end if;
  return jsonb_build_object(
    'jahr', j, 'anspruch', anspruch, 'uebertrag', ue, 'uebertrag_bis', feb_ende,
    'uebertrag_offen', greatest(0, ue - bis_feb), 'verfallen', verfallen,
    'korrektur', korr + minus, 'genommen', genommen, 'beantragt', beantragt,
    'rest', anspruch + ue + korr + minus - verfallen - genommen,
    'verfuegbar', anspruch + ue + korr + minus - verfallen - genommen - beantragt);
end $$;

create or replace function public.ferien_konto(p uuid, j int)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not (p = ich() or ist_chef_von(p) or ist_admin()) then raise exception 'Dafür fehlt dir die Berechtigung.'; end if;
  return _ferien_konto(p, j);
end $$;

-- ---------------------------------------------------------------------
-- Regeln für Anträge
-- ---------------------------------------------------------------------
create or replace function public.ferien_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare me uuid := ich(); adm boolean := ist_admin(); chef boolean;
begin
  if tg_op = 'INSERT' then
    if new.person_id is distinct from me and not adm then
      raise exception 'Du kannst nur für dich selbst Ferien beantragen.';
    end if;
    if new.bis < new.von then raise exception 'Das Enddatum liegt vor dem Startdatum.'; end if;
    if new.bis - new.von > 366 then raise exception 'Ein Antrag kann höchstens ein Jahr umfassen.'; end if;
    new.tage := ferien_tage(new.person_id, new.von, new.bis, new.halb_start, new.halb_ende);
    if new.tage <= 0 then raise exception 'Im gewählten Zeitraum gibt es keine Arbeitstage.'; end if;
    if exists (select 1 from ferien_antraege a where a.person_id = new.person_id
                 and a.status in ('beantragt', 'genehmigt') and a.von <= new.bis and a.bis >= new.von) then
      raise exception 'Für diesen Zeitraum gibt es bereits einen Ferienantrag.';
    end if;
    new.status := 'beantragt'; new.erstellt := now(); new.gemeldet := null;
    new.entschieden_von := null; new.entschieden_am := null; new.antwort := null;
    return new;
  end if;

  if new.person_id <> old.person_id or new.von <> old.von or new.bis <> old.bis or new.halb_start <> old.halb_start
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
drop trigger if exists ferien_guard on public.ferien_antraege;
create trigger ferien_guard before insert or update on public.ferien_antraege
  for each row execute function public.ferien_guard();

-- Mail auslösen (nur wenn die Adresse der Mail-Funktion eingetragen ist)
create or replace function public.ferien_mail() returns trigger
language plpgsql security definer set search_path = public as $$
declare url text;
begin
  select mail_webhook_url into url from einstellungen where id = 1;
  if url is not null and url <> '' and (tg_op = 'INSERT' or new.status <> old.status) then
    perform net.http_post(url := url, body := jsonb_build_object('id', new.id),
                          headers := jsonb_build_object('Content-Type', 'application/json'));
  end if;
  return new;
end $$;
drop trigger if exists ferien_mail on public.ferien_antraege;
create trigger ferien_mail after insert or update on public.ferien_antraege
  for each row execute function public.ferien_mail();

create or replace function public.korrektur_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.erstellt_von := ich(); new.erstellt := now();
  return new;
end $$;
drop trigger if exists korrektur_guard on public.ferien_korrekturen;
create trigger korrektur_guard before insert on public.ferien_korrekturen
  for each row execute function public.korrektur_guard();

-- ---------------------------------------------------------------------
-- Zugriffsregeln
-- ---------------------------------------------------------------------
alter table public.ferien_antraege    enable row level security;
alter table public.ferien_korrekturen enable row level security;

drop policy if exists fa_lesen    on public.ferien_antraege;
drop policy if exists fa_anlegen  on public.ferien_antraege;
drop policy if exists fa_aendern  on public.ferien_antraege;
create policy fa_lesen on public.ferien_antraege for select to authenticated
  using (person_id = public.ich() or public.ist_chef_von(person_id) or public.ist_admin());
create policy fa_anlegen on public.ferien_antraege for insert to authenticated
  with check (person_id = public.ich() or public.ist_admin());
create policy fa_aendern on public.ferien_antraege for update to authenticated
  using (person_id = public.ich() or public.ist_chef_von(person_id) or public.ist_admin())
  with check (person_id = public.ich() or public.ist_chef_von(person_id) or public.ist_admin());

drop policy if exists fk_lesen  on public.ferien_korrekturen;
drop policy if exists fk_admin  on public.ferien_korrekturen;
create policy fk_lesen on public.ferien_korrekturen for select to authenticated
  using (person_id = public.ich() or public.ist_chef_von(person_id) or public.ist_admin());
create policy fk_admin on public.ferien_korrekturen for all to authenticated
  using (public.ist_admin()) with check (public.ist_admin());

revoke all on public.ferien_antraege, public.ferien_korrekturen from anon;
grant select, insert, update on public.ferien_antraege to authenticated;
grant select, insert, delete on public.ferien_korrekturen to authenticated;

revoke all on function public._ferien_konto(uuid, int), public.ferien_guard(), public.ferien_mail(), public.korrektur_guard() from public, anon, authenticated;
revoke all on function public.ferien_tage_detail(uuid, date, date, boolean, boolean), public.ferien_tage(uuid, date, date, boolean, boolean),
  public.ferien_anspruch(uuid, int), public.ferien_konto(uuid, int) from public, anon;
grant execute on function public.ferien_tage_detail(uuid, date, date, boolean, boolean), public.ferien_tage(uuid, date, date, boolean, boolean),
  public.ferien_anspruch(uuid, int), public.ferien_konto(uuid, int) to authenticated;
