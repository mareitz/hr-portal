-- =====================================================================
-- Feedbackgespräche Shop & Werkstatt – Datenbank für Supabase
-- Einmal komplett im Supabase SQL Editor ausführen.
-- Ganz unten die eigene HR-E-Mail-Adresse eintragen.
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- Tabellen
-- ---------------------------------------------------------------------

-- Alle Personen, die die App nutzen dürfen (von HR gepflegt).
create table if not exists public.people (
  id          uuid primary key default gen_random_uuid(),
  email       text not null unique check (email = lower(email)),
  name        text not null,
  is_hr       boolean not null default false,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

-- Ein Feedbackgespräch. Nur HR sieht diese Tabelle direkt.
create table if not exists public.reviews (
  id             uuid primary key default gen_random_uuid(),
  period         text not null,
  emp_id         uuid not null references public.people(id),
  mgr_id         uuid not null references public.people(id),
  hr_id          uuid references public.people(id),
  area           text not null check (area in ('shop','ws','both')),
  level          text not null check (level in ('jun','fk','sr')),
  due            date not null,
  meeting_at     text not null,              -- 'YYYY-MM-DDTHH:MM', lokale Zeit
  sent_emp       date,
  sent_mgr       date,
  reopened_self  timestamptz,
  reopened_mgr   timestamptz,
  work           jsonb not null default '{}'::jsonb,   -- Notizen, finale Bewertungen, Vereinbarungen während des Gesprächs
  protocol       jsonb,                                -- eingefrorenes Protokoll
  hash           text,
  finalized_at   timestamptz,
  bonus          jsonb not null default '{}'::jsonb,
  created_at     timestamptz not null default now(),
  check (emp_id <> mgr_id)
);

-- Formulare: Selbsteinschätzung (self) und Einschätzung Vorgesetzte/r (mgr).
create table if not exists public.forms (
  review_id     uuid not null references public.reviews(id) on delete cascade,
  role          text not null check (role in ('self','mgr')),
  author_id     uuid not null references public.people(id),
  answers       jsonb not null default '{}'::jsonb,
  status        text not null default 'draft' check (status in ('draft','submitted')),
  submitted_at  timestamptz,
  updated_at    timestamptz not null default now(),
  primary key (review_id, role)
);

-- Elektronische Unterschriften unter dem Protokoll.
create table if not exists public.signatures (
  review_id   uuid not null references public.reviews(id) on delete cascade,
  role        text not null check (role in ('emp','mgr','hr')),
  signer_id   uuid not null references public.people(id),
  name        text not null,
  remark      text not null default '',
  hash        text not null,
  signed_at   timestamptz not null default now(),
  primary key (review_id, role)
);

-- ---------------------------------------------------------------------
-- Hilfsfunktionen (laufen mit erhöhten Rechten, liefern nur Ja/Nein)
-- ---------------------------------------------------------------------

create or replace function public.current_person_id()
returns uuid language sql stable security definer set search_path = public as $$
  select id from public.people
  where email = lower(coalesce(auth.jwt() ->> 'email','')) and active
$$;

create or replace function public.is_hr()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select is_hr from public.people
                   where email = lower(coalesce(auth.jwt() ->> 'email','')) and active), false)
$$;

-- Darf die angemeldete Person dieses Formular schreiben?
create or replace function public.can_write_form(p_review uuid, p_role text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.reviews r
    where r.id = p_review and r.protocol is null
      and ((p_role = 'self' and r.emp_id = public.current_person_id())
        or (p_role = 'mgr'  and r.mgr_id = public.current_person_id()))
  )
$$;

-- Darf die angemeldete Person dieses Protokoll in dieser Rolle unterschreiben?
create or replace function public.can_sign(p_review uuid, p_role text, p_hash text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.reviews r
    where r.id = p_review and r.protocol is not null and r.hash = p_hash
      and ((p_role = 'emp' and r.emp_id = public.current_person_id())
        or (p_role = 'mgr' and r.mgr_id = public.current_person_id())
        or (p_role = 'hr'  and public.is_hr()))
  )
$$;

-- ---------------------------------------------------------------------
-- Schutzregeln (Trigger)
-- ---------------------------------------------------------------------

-- Abgegebene Formulare sind gesperrt, ausser HR hat sie wieder geöffnet.
create or replace function public.forms_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_reopened timestamptz;
begin
  if tg_op = 'UPDATE' then
    if new.review_id <> old.review_id or new.role <> old.role or new.author_id <> old.author_id then
      raise exception 'Zuordnung des Formulars kann nicht geändert werden';
    end if;
    if old.status = 'submitted' then
      select case when old.role = 'self' then reopened_self else reopened_mgr end
        into v_reopened from public.reviews where id = old.review_id;
      if v_reopened is null or v_reopened <= old.submitted_at then
        raise exception 'Das Formular ist bereits abgegeben';
      end if;
    end if;
  end if;
  new.updated_at := now();
  if new.status = 'submitted' then
    new.submitted_at := now();
  else
    new.submitted_at := case when tg_op = 'UPDATE' then old.submitted_at else null end;
  end if;
  return new;
end $$;

drop trigger if exists forms_guard on public.forms;
create trigger forms_guard before insert or update on public.forms
  for each row execute function public.forms_guard();

-- Ein abgeschlossenes Protokoll kann nicht mehr verändert werden.
create or replace function public.reviews_guard()
returns trigger language plpgsql as $$
begin
  if old.protocol is not null then
    if new.protocol is distinct from old.protocol or new.hash is distinct from old.hash
       or new.emp_id <> old.emp_id or new.mgr_id <> old.mgr_id then
      raise exception 'Das Protokoll ist abgeschlossen und kann nicht geändert werden';
    end if;
  end if;
  if new.protocol is not null and old.protocol is null then
    new.finalized_at := now();
  end if;
  return new;
end $$;

drop trigger if exists reviews_guard on public.reviews;
create trigger reviews_guard before update on public.reviews
  for each row execute function public.reviews_guard();

-- Zeitpunkt der Unterschrift setzt immer der Server.
create or replace function public.signatures_guard()
returns trigger language plpgsql as $$
begin
  new.signed_at := now();
  return new;
end $$;

drop trigger if exists signatures_guard on public.signatures;
create trigger signatures_guard before insert on public.signatures
  for each row execute function public.signatures_guard();

-- ---------------------------------------------------------------------
-- Zugriffsregeln (Row Level Security)
-- ---------------------------------------------------------------------

alter table public.people     enable row level security;
alter table public.reviews    enable row level security;
alter table public.forms      enable row level security;
alter table public.signatures enable row level security;

-- people: HR verwaltet alle, jede Person sieht sich selbst.
drop policy if exists people_hr_all  on public.people;
drop policy if exists people_self    on public.people;
create policy people_hr_all on public.people for all to authenticated
  using (public.is_hr()) with check (public.is_hr());
create policy people_self on public.people for select to authenticated
  using (id = public.current_person_id());

-- reviews: nur HR. Gelöscht werden können nur Gespräche ohne Protokoll.
drop policy if exists reviews_hr_select on public.reviews;
drop policy if exists reviews_hr_insert on public.reviews;
drop policy if exists reviews_hr_update on public.reviews;
drop policy if exists reviews_hr_delete on public.reviews;
create policy reviews_hr_select on public.reviews for select to authenticated using (public.is_hr());
create policy reviews_hr_insert on public.reviews for insert to authenticated with check (public.is_hr());
create policy reviews_hr_update on public.reviews for update to authenticated using (public.is_hr()) with check (public.is_hr());
create policy reviews_hr_delete on public.reviews for delete to authenticated using (public.is_hr() and protocol is null);

-- forms: jede Person nur das eigene Formular; HR sieht nur abgegebene, keine Entwürfe.
drop policy if exists forms_select on public.forms;
drop policy if exists forms_insert on public.forms;
drop policy if exists forms_update on public.forms;
create policy forms_select on public.forms for select to authenticated
  using (author_id = public.current_person_id() or (public.is_hr() and status = 'submitted'));
create policy forms_insert on public.forms for insert to authenticated
  with check (author_id = public.current_person_id() and public.can_write_form(review_id, role));
create policy forms_update on public.forms for update to authenticated
  using (author_id = public.current_person_id())
  with check (author_id = public.current_person_id() and public.can_write_form(review_id, role));

-- signatures: nur die eigene Unterschrift in der eigenen Rolle; lesen: HR und die eigene.
drop policy if exists sig_select on public.signatures;
drop policy if exists sig_insert on public.signatures;
create policy sig_select on public.signatures for select to authenticated
  using (public.is_hr() or signer_id = public.current_person_id());
create policy sig_insert on public.signatures for insert to authenticated
  with check (signer_id = public.current_person_id() and public.can_sign(review_id, role, hash));

-- ---------------------------------------------------------------------
-- Aufgaben der angemeldeten Person (für Mitarbeitende und Vorgesetzte)
-- Gibt nur die eigenen Gespräche zurück, ohne Gesprächsnotizen oder Bonus.
-- ---------------------------------------------------------------------
create or replace function public.my_tasks()
returns table (
  review_id uuid, role text, period text, area text, level text, due date, meeting_at text,
  emp_name text, mgr_name text, hr_name text, reopened timestamptz,
  protocol jsonb, hash text, sig_emp jsonb, sig_mgr jsonb, sig_hr jsonb
) language sql stable security definer set search_path = public as $$
  with me as (select public.current_person_id() as id)
  select r.id, x.role, r.period, r.area, r.level, r.due, r.meeting_at,
         pe.name, pm.name, ph.name,
         case when x.role = 'self' then r.reopened_self else r.reopened_mgr end,
         r.protocol, r.hash,
         (select to_jsonb(s) - 'signer_id' from public.signatures s where s.review_id = r.id and s.role = 'emp'),
         (select to_jsonb(s) - 'signer_id' from public.signatures s where s.review_id = r.id and s.role = 'mgr'),
         (select to_jsonb(s) - 'signer_id' from public.signatures s where s.review_id = r.id and s.role = 'hr')
  from public.reviews r
  cross join lateral (values ('self'), ('mgr')) as x(role)
  join public.people pe on pe.id = r.emp_id
  join public.people pm on pm.id = r.mgr_id
  left join public.people ph on ph.id = r.hr_id
  cross join me
  where me.id is not null
    and ((x.role = 'self' and r.emp_id = me.id) or (x.role = 'mgr' and r.mgr_id = me.id))
  order by r.due
$$;

-- Rechte: nur angemeldete Personen, nie anonym.
revoke all on function public.current_person_id()               from public, anon;
revoke all on function public.is_hr()                           from public, anon;
revoke all on function public.can_write_form(uuid, text)        from public, anon;
revoke all on function public.can_sign(uuid, text, text)        from public, anon;
revoke all on function public.my_tasks()                        from public, anon;
grant execute on function public.current_person_id()            to authenticated;
grant execute on function public.is_hr()                        to authenticated;
grant execute on function public.can_write_form(uuid, text)     to authenticated;
grant execute on function public.can_sign(uuid, text, text)     to authenticated;
grant execute on function public.my_tasks()                     to authenticated;

revoke all on public.people, public.reviews, public.forms, public.signatures from anon;
grant select, insert, update, delete on public.people, public.reviews to authenticated;
grant select, insert, update on public.forms to authenticated;
grant select, insert on public.signatures to authenticated;

-- ---------------------------------------------------------------------
-- Erste HR-Person anlegen: E-Mail-Adresse und Namen anpassen!
-- ---------------------------------------------------------------------
insert into public.people (email, name, is_hr)
values (lower('HR-EMAIL@BEISPIEL.CH'), 'Vorname Nachname', true)
on conflict (email) do update set is_hr = true, active = true;
