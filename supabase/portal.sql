-- =====================================================================
-- Personalportal – Etappe 1: Personen, Rollen, Wochenmuster, Feiertage
-- Im Supabase SQL Editor komplett ausführen. Kann mehrfach ausgeführt
-- werden (bestehende Daten bleiben erhalten).
-- Die Tabellen der ersten Feedback-Version (people, reviews, forms,
-- signatures) werden hier nicht verwendet und nicht verändert.
-- =====================================================================

create extension if not exists citext;

do $$ begin
  create type public.rolle as enum ('admin', 'vorgesetzt', 'mitarbeitend');
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------
-- Einstellungen (genau eine Zeile)
-- ---------------------------------------------------------------------
create table if not exists public.einstellungen (
  id                  int primary key default 1 check (id = 1),
  vollzeit_stunden    numeric(4,1) not null default 43,   -- Wochenstunden bei 100 %
  ferientage_vollzeit numeric(4,1) not null default 20,   -- Ferientage pro Jahr bei 100 %
  sperre_von          text not null default '03-01',      -- Feriensperre (MM-TT), nur Hinweis
  sperre_bis          text not null default '06-30'
);
insert into public.einstellungen (id) values (1) on conflict do nothing;

-- ---------------------------------------------------------------------
-- Personen
-- ---------------------------------------------------------------------
create table if not exists public.personen (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid unique references auth.users(id) on delete set null,
  email           citext not null unique,
  vorname         text not null,
  nachname        text not null,
  rolle           public.rolle not null default 'mitarbeitend',
  vorgesetzt_id   uuid references public.personen(id) on delete set null,
  pensum          numeric(5,2) not null default 100 check (pensum > 0 and pensum <= 100),
  eintritt        date,
  austritt        date,
  ferien_anspruch numeric(4,1) check (ferien_anspruch is null or ferien_anspruch >= 0), -- leer = Vollzeit-Anspruch × Pensum
  erstellt        timestamptz not null default now(),
  check (vorgesetzt_id is distinct from id),
  check (austritt is null or eintritt is null or austritt >= eintritt)
);
create index if not exists personen_vorgesetzt on public.personen (vorgesetzt_id);

-- ---------------------------------------------------------------------
-- Wochenmuster: pro Version (gueltig_ab) eine Zeile je Wochentag Mo–Sa.
-- Tag ohne Zeiten = frei. Zwei Blöcke (z. B. Vormittag / Nachmittag).
-- ---------------------------------------------------------------------
create table if not exists public.wochenmuster (
  id         uuid primary key default gen_random_uuid(),
  person_id  uuid not null references public.personen(id) on delete cascade,
  gueltig_ab date not null,
  wochentag  smallint not null check (wochentag between 1 and 6),  -- 1 = Montag … 6 = Samstag
  von1 time, bis1 time, von2 time, bis2 time,
  unique (person_id, gueltig_ab, wochentag),
  check ((von1 is null) = (bis1 is null) and (von2 is null) = (bis2 is null)),
  check (von1 is null or bis1 > von1),
  check (von2 is null or (von1 is not null and von2 >= bis1 and bis2 > von2))
);

-- ---------------------------------------------------------------------
-- Feiertage Kanton Thurgau
-- ---------------------------------------------------------------------
create or replace function public.ostersonntag(j int) returns date
language plpgsql immutable as $$
declare a int; b int; c int; d int; e int; f int; g int; h int; i int; k int; l int; m int;
begin
  a := j % 19; b := j / 100; c := j % 100; d := b / 4; e := b % 4;
  f := (b + 8) / 25; g := (b - f + 1) / 3; h := (19*a + b - d - g + 15) % 30;
  i := c / 4; k := c % 4; l := (32 + 2*e + 2*i - h - k) % 7; m := (a + 11*h + 22*l) / 451;
  return make_date(j, (h + l - 7*m + 114) / 31, ((h + l - 7*m + 114) % 31) + 1);
end $$;

create or replace function public.feiertage(j int) returns table (datum date, name text)
language sql immutable as $$
  select v.datum, v.name from (values
    (make_date(j, 1, 1),            'Neujahr'),
    (make_date(j, 1, 2),            'Berchtoldstag'),
    (public.ostersonntag(j) - 2,    'Karfreitag'),
    (public.ostersonntag(j) + 1,    'Ostermontag'),
    (make_date(j, 5, 1),            'Tag der Arbeit'),
    (public.ostersonntag(j) + 39,   'Auffahrt'),
    (public.ostersonntag(j) + 50,   'Pfingstmontag'),
    (make_date(j, 8, 1),            'Bundesfeier'),
    (make_date(j, 12, 25),          'Weihnachten'),
    (make_date(j, 12, 26),          'Stephanstag')
  ) v(datum, name) order by 1;
$$;

-- ---------------------------------------------------------------------
-- Hilfsfunktionen für die Zugriffsregeln
-- ---------------------------------------------------------------------
create or replace function public.ich() returns uuid
language sql stable security definer set search_path = public as $$
  select id from personen where user_id = auth.uid();
$$;

create or replace function public.ist_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from personen where user_id = auth.uid() and rolle = 'admin');
$$;

create or replace function public.ist_chef_von(p uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from personen where id = p and vorgesetzt_id = public.ich() and public.ich() is not null);
$$;

create or replace function public.mein_chef() returns uuid
language sql stable security definer set search_path = public as $$
  select vorgesetzt_id from personen where user_id = auth.uid();
$$;

-- ---------------------------------------------------------------------
-- Anmeldung nur für erfasste Personen: neuer Login wird mit der Person
-- verknüpft, unbekannte E-Mail-Adressen werden abgewiesen.
-- ---------------------------------------------------------------------
create or replace function public.auth_user_neu() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update personen set user_id = new.id where email = new.email::citext and user_id is null;
  if not found then
    raise exception 'Diese E-Mail-Adresse ist für das Personalportal nicht freigeschaltet.';
  end if;
  return new;
end $$;
drop trigger if exists personalportal_user_neu on auth.users;
create trigger personalportal_user_neu after insert on auth.users
  for each row execute function public.auth_user_neu();

-- Bestehende Logins (z. B. aus der ersten Version) nachträglich verknüpfen.
update public.personen p set user_id = u.id
  from auth.users u where p.user_id is null and u.email::citext = p.email;

-- Rolle, E-Mail-Verknüpfung usw. darf nur der Admin ändern; der eigene
-- Admin-Zugang kann nicht versehentlich entfernt werden.
create or replace function public.personen_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and old.user_id = auth.uid() and old.rolle = 'admin' and new.rolle <> 'admin' then
    raise exception 'Du kannst dir die Admin-Rolle nicht selbst entziehen.';
  end if;
  if tg_op = 'DELETE' and old.user_id = auth.uid() then
    raise exception 'Du kannst dich nicht selbst löschen.';
  end if;
  if tg_op = 'INSERT' then
    -- bereits vorhandenen Login (z. B. aus der ersten Version) gleich verknüpfen
    new.user_id := (select u.id from auth.users u where u.email::citext = new.email limit 1);
    return new;
  end if;
  if tg_op = 'UPDATE' and new.email <> old.email then
    -- neue Adresse: mit bestehendem Login verknüpfen oder beim nächsten Login neu
    new.user_id := (select u.id from auth.users u where u.email::citext = new.email limit 1);
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists personen_guard on public.personen;
create trigger personen_guard before insert or update or delete on public.personen
  for each row execute function public.personen_guard();

-- ---------------------------------------------------------------------
-- Zugriffsregeln (Row Level Security)
-- ---------------------------------------------------------------------
alter table public.einstellungen enable row level security;
alter table public.personen      enable row level security;
alter table public.wochenmuster  enable row level security;

drop policy if exists einst_lesen   on public.einstellungen;
drop policy if exists einst_admin   on public.einstellungen;
create policy einst_lesen on public.einstellungen for select to authenticated using (true);
create policy einst_admin on public.einstellungen for update to authenticated using (public.ist_admin()) with check (public.ist_admin());

drop policy if exists pers_lesen  on public.personen;
drop policy if exists pers_admin  on public.personen;
create policy pers_lesen on public.personen for select to authenticated
  using (user_id = auth.uid() or vorgesetzt_id = public.ich() or id = public.mein_chef() or public.ist_admin());
create policy pers_admin on public.personen for all to authenticated
  using (public.ist_admin()) with check (public.ist_admin());

drop policy if exists wm_lesen     on public.wochenmuster;
drop policy if exists wm_schreiben on public.wochenmuster;
create policy wm_lesen on public.wochenmuster for select to authenticated
  using (person_id = public.ich() or public.ist_chef_von(person_id) or public.ist_admin());
create policy wm_schreiben on public.wochenmuster for all to authenticated
  using (public.ist_chef_von(person_id) or public.ist_admin())
  with check (public.ist_chef_von(person_id) or public.ist_admin());

revoke all on public.einstellungen, public.personen, public.wochenmuster from anon;
grant select, insert, update, delete on public.personen, public.wochenmuster to authenticated;
grant select, update on public.einstellungen to authenticated;

revoke all on function public.ich(), public.ist_admin(), public.ist_chef_von(uuid), public.mein_chef(), public.auth_user_neu(), public.personen_guard() from public, anon;
grant execute on function public.ich(), public.ist_admin(), public.ist_chef_von(uuid), public.mein_chef() to authenticated;
grant execute on function public.feiertage(int), public.ostersonntag(int) to authenticated;
