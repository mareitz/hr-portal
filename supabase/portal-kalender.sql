-- =====================================================================
-- Personalportal – Kalender: Monatsansicht aller Mitarbeitenden
-- (Arbeitstage laut Wochenplan, freie Tage, Feiertage, Ferien).
-- Im Supabase SQL Editor nach portal-approom.sql ausführen.
-- Kann mehrfach ausgeführt werden.
--
-- Sichtbarkeit: Alle Angemeldeten sehen von allen Personen, wann sie
-- arbeiten, frei haben oder genehmigte Ferien haben. Beantragte Ferien
-- sehen nur die Person selbst, ihre vorgesetzte Person und der Admin.
-- Bemerkungen und Antworten zu Anträgen erscheinen hier nie.
-- =====================================================================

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
        when extract(isodow from t.d) = 7 then 'frei'
        when ver.v is null then case when extract(isodow from t.d) <= 5 then 'arbeit' else 'frei' end
        when exists (select 1 from wochenmuster w where w.person_id = p.id and w.gueltig_ab = ver.v
                       and w.wochentag = extract(isodow from t.d) and w.von1 is not null) then 'arbeit'
        else 'frei'
      end as art,
      fa.ferien, fa.beantragt
    from pers p cross join tage t
    left join lateral (
      select max(w.gueltig_ab) as v from wochenmuster w where w.person_id = p.id and w.gueltig_ab <= t.d
    ) ver on true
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

revoke all on function public.kalender(int, int) from public, anon;
grant execute on function public.kalender(int, int) to authenticated;
