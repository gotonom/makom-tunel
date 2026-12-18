-- MAKOM üretim veritabanı (Supabase / Postgres). Sunucu her açılışta çalıştırır; tekrar çalıştırmak zararsızdır.
-- Yalnız bulut sunucusu (server.js) yazar; makom_ml (en altta) yalnız okur. Tablolarda RLS açık: Supabase'in herkese açık
-- API anahtarlarıyla bu tablolara erişilemez.

-- Üretim kayıtları: parti, hareket (dolum/boşaltma), analiz, hasat, gözlem, iptal. Kayıt değişmez; düzeltme = iptal + yeni kayıt.
create table if not exists uretim_kayit (
  id uuid primary key,
  seq bigserial unique,
  tur text not null check (tur in ('parti', 'hareket', 'analiz', 'hasat', 'gozlem', 'iptal')),
  zaman timestamptz not null,
  parti text,
  unite text,
  veri jsonb not null default '{}',
  kim text,
  kaynak text not null,
  olusturma timestamptz not null,
  alindi timestamptz not null default now()
);
create index if not exists uretim_kayit_parti on uretim_kayit (parti);
create index if not exists uretim_kayit_tur_zaman on uretim_kayit (tur, zaman);

-- Dakikalık ölçüm özeti: ünite başına bir satır. d = {kod: ortalama}, m = {kod: [en düşük, en yüksek]}, n = örnek sayısı.
create table if not exists olcum_dakika (
  t timestamptz not null,
  unite text not null,
  n int,
  d jsonb not null,
  m jsonb,
  primary key (unite, t)
);
create index if not exists olcum_dakika_t on olcum_dakika (t);

-- Olaylar: operatör ve sistem değişiklikleri (yazma, program, reçete, not) ve alarm geliş/gidişleri.
create table if not exists olay (
  id text primary key,          -- akış:dosya:bayt (saha bilgisayarındaki günlükteki yeri)
  akis text not null,           -- degisiklik | alarm
  t timestamptz not null,
  tur text,
  unite text,
  kod text,
  kim text,
  veri jsonb not null
);
create index if not exists olay_t on olay (t);
create index if not exists olay_unite_t on olay (unite, t);

alter table uretim_kayit enable row level security;
alter table olcum_dakika enable row level security;
alter table olay enable row level security;

-- Analiz için görünümler: iptal edilenler çıkar, alanlar sütun olur.
create or replace view v_kayit with (security_invoker = on) as
  select k.* from uretim_kayit k
  where k.tur <> 'iptal' and not exists (select 1 from uretim_kayit i where i.tur = 'iptal' and i.veri->>'hedef' = k.id::text);

create or replace view v_parti with (security_invoker = on) as
  select parti, zaman as baslangic, veri->>'urun' as urun, veri->'hammaddeler' as hammaddeler, veri->>'not' as notu, kim, id
  from v_kayit where tur = 'parti';

create or replace view v_hareket with (security_invoker = on) as
  select parti, unite, veri->>'islem' as islem, zaman, (veri->>'ton')::numeric as ton, kim, id
  from v_kayit where tur = 'hareket';

create or replace view v_analiz with (security_invoker = on) as
  select parti, veri->>'asama' as asama, unite, zaman, (veri->>'nem')::numeric as nem, (veri->>'azot')::numeric as azot, (veri->>'kul')::numeric as kul,
    (veri->>'ph')::numeric as ph, (veri->>'cn')::numeric as cn, (veri->>'nh3')::numeric as nh3, veri->>'misel' as misel, veri->>'laboratuvar' as laboratuvar, kim, id
  from v_kayit where tur = 'analiz';

create or replace view v_hasat with (security_invoker = on) as
  select parti, unite, (veri->>'flush')::int as flush, zaman, (veri->>'kg')::numeric as kg, (veri->>'kg_birinci')::numeric as kg_birinci,
    (veri->>'kg_ikinci')::numeric as kg_ikinci, kim, id
  from v_kayit where tur = 'hasat';

-- Parti başına sonuç: odalara giren kompost ve toplam hasat; verim = kg mantar / ton kompost.
-- Bir odaya aynı parti için birden çok dolum girildiyse sonuncusu geçerlidir.
create or replace view v_parti_sonuc with (security_invoker = on) as
  with oda as (
    select distinct on (parti, unite) parti, unite, ton from v_hareket where islem = 'dolum' and unite like 'O%' order by parti, unite, zaman desc
  ), h as (
    select parti, sum(kg) as hasat_kg, sum(kg_birinci) as birinci_kg, count(distinct unite) as oda_sayisi, max(flush) as flush_sayisi from v_hasat group by parti
  )
  select p.parti, p.baslangic, p.urun, coalesce(o.ton, 0) as oda_ton, coalesce(h.hasat_kg, 0) as hasat_kg, h.birinci_kg, h.oda_sayisi, h.flush_sayisi,
    case when o.ton > 0 then round(h.hasat_kg / o.ton, 1) end as kg_ton
  from v_parti p
  left join (select parti, sum(ton) as ton from oda group by parti) o on o.parti = p.parti
  left join h on h.parti = p.parti;

-- Bir ünitenin belirli bir partideyken geçirdiği süre (dolum → boşaltma). Ölçümleri partiye bağlamak için:
--   select o.* from olcum_dakika o join v_unite_parti x on o.unite = x.unite and o.t >= x.giris and o.t < coalesce(x.cikis, now()) where x.parti = '…'
create or replace view v_unite_parti with (security_invoker = on) as
  select d.parti, d.unite, d.zaman as giris,
    (select min(b.zaman) from v_hareket b where b.parti = d.parti and b.unite = d.unite and b.islem = 'bosaltma' and b.zaman >= d.zaman) as cikis
  from v_hareket d where d.islem = 'dolum';

-- ML ve analiz için parti başına tek satır (özellik tablosu). Ölçümler partinin ünitede kaldığı aralıkla eşleşir
-- (v_unite_parti). Faz I = bunker (B), Faz II = tünel (R), Faz III / üretim = oda (O). Veri yoksa sütun boş kalır.
create or replace view v_parti_ozellik with (security_invoker = on) as
  with kalis as (
    select parti, unite, left(unite, 1) as sinif, giris, coalesce(cikis, now()) as cikis from v_unite_parti
  ), dk as (
    select x.parti, x.sinif, x.unite, o.t,
      (select avg(e.value::numeric) from jsonb_each_text(o.d) e
        where e.key ~ case x.sinif when 'B' then '-IN-T[1-8]$' when 'R' then '-IN-T[1-4]$' when 'O' then '-IN-T[2-5]$' end) as t_ort,
      (select min(e.value::numeric) from jsonb_each_text(o.d) e
        where e.key ~ case x.sinif when 'B' then '-IN-T[1-8]$' when 'R' then '-IN-T[1-4]$' when 'O' then '-IN-T[2-5]$' end) as t_min,
      (o.d->>(x.unite || '-IN-O1'))::numeric as o2, (o.d->>(x.unite || '-PAR-O2-MIN'))::numeric as o2_esik,
      (o.d->>(x.unite || '-IN-N1'))::numeric as nh3, (o.d->>(x.unite || '-PAR-ETAP'))::numeric as etap,
      (o.d->>(x.unite || '-IN-T1'))::numeric as t_hava, (o.d->>(x.unite || '-IN-C1'))::numeric as co2,
      (o.d->>(x.unite || '-IN-RH1'))::numeric as nem
    from kalis x join olcum_dakika o on o.unite = x.unite and o.t >= x.giris and o.t < x.cikis
  ), sure as (
    select parti,
      round(sum(extract(epoch from cikis - giris)) filter (where sinif = 'B') / 3600, 1) as f1_saat,
      round(sum(extract(epoch from cikis - giris)) filter (where sinif = 'R') / 3600, 1) as f2_saat,
      round(max(extract(epoch from cikis - giris)) filter (where sinif = 'O') / 86400, 1) as oda_gun
    from kalis group by parti
  ), olc as (
    select parti,
      count(*) filter (where sinif = 'B') as f1_olcum_dk,
      round(avg(t_ort) filter (where sinif = 'B'), 1) as f1_t_ort, round(max(t_ort) filter (where sinif = 'B'), 1) as f1_t_max,
      count(*) filter (where sinif = 'B' and o2 < o2_esik) as f1_o2_dusuk_dk, round(avg(o2) filter (where sinif = 'B'), 1) as f1_o2_ort,
      count(*) filter (where sinif = 'R') as f2_olcum_dk,
      round(avg(t_ort) filter (where sinif = 'R'), 1) as f2_t_ort, round(max(t_ort) filter (where sinif = 'R'), 1) as f2_t_max,
      count(*) filter (where sinif = 'R' and t_min >= 57) as f2_pastorizasyon_dk,
      round(count(*) filter (where sinif = 'R' and etap = 4) / 60.0, 1) as f2_kondisyon_saat,
      count(*) filter (where sinif = 'R' and o2 < o2_esik) as f2_o2_dusuk_dk,
      (array_agg(nh3 order by t desc) filter (where sinif = 'R' and nh3 is not null))[1] as f2_nh3_son,
      round(avg(t_ort) filter (where sinif = 'O'), 1) as oda_t_kompost_ort, round(avg(t_hava) filter (where sinif = 'O'), 1) as oda_t_hava_ort,
      round(avg(co2) filter (where sinif = 'O')) as oda_co2_ort, round(avg(nem) filter (where sinif = 'O'), 1) as oda_nem_ort
    from dk group by parti
  ), an as (
    select distinct on (parti, asama) parti, asama, nem, azot, ph, cn, nh3 from v_analiz order by parti, asama, zaman desc
  ), mud as (
    select x.parti,
      count(*) filter (where o.akis like 'degisiklik%' and o.tur in ('yazma', 'parametre', 'not', 'uzaktan')) as mudahale_sayisi,
      count(*) filter (where o.akis like 'alarm%' and o.tur = 'geldi') as alarm_sayisi,
      count(*) filter (where o.akis like 'alarm%' and o.tur = 'geldi' and o.veri->>'oncelik' = 'kritik') as kritik_alarm_sayisi
    from kalis x join olay o on o.unite = x.unite and o.t >= x.giris and o.t < x.cikis group by x.parti
  ), ham as (
    select parti, sum((h->>'kg')::numeric) as hammadde_kg, jsonb_object_agg(h->>'ad', (h->>'kg')::numeric) filter (where h->>'kg' is not null) as hammadde
    from v_parti, jsonb_array_elements(coalesce(hammaddeler, '[]')) h group by parti
  ), goz as (
    select parti, count(*) as gozlem_sayisi, count(*) filter (where veri->>'konu' in ('hastalik', 'zararli')) as hastalik_zararli_sayisi
    from v_kayit where tur = 'gozlem' and parti is not null group by parti
  )
  select p.parti, p.baslangic, p.urun,
    ham.hammadde_kg, ham.hammadde,
    s.f1_saat, o.f1_olcum_dk, o.f1_t_ort, o.f1_t_max, o.f1_o2_ort, o.f1_o2_dusuk_dk,
    a1.nem as f1_sonu_nem, a1.azot as f1_sonu_azot, a1.ph as f1_sonu_ph, a1.cn as f1_sonu_cn, a1.nh3 as f1_sonu_nh3,
    s.f2_saat, o.f2_olcum_dk, o.f2_t_ort, o.f2_t_max, o.f2_pastorizasyon_dk, o.f2_kondisyon_saat, o.f2_o2_dusuk_dk, o.f2_nh3_son,
    a2.nem as f2_sonu_nem, a2.azot as f2_sonu_azot, a2.ph as f2_sonu_ph, a2.cn as f2_sonu_cn, a2.nh3 as f2_sonu_nh3,
    s.oda_gun, o.oda_t_kompost_ort, o.oda_t_hava_ort, o.oda_co2_ort, o.oda_nem_ort,
    coalesce(m.mudahale_sayisi, 0) as mudahale_sayisi, coalesce(m.alarm_sayisi, 0) as alarm_sayisi, coalesce(m.kritik_alarm_sayisi, 0) as kritik_alarm_sayisi,
    coalesce(g.gozlem_sayisi, 0) as gozlem_sayisi, coalesce(g.hastalik_zararli_sayisi, 0) as hastalik_zararli_sayisi,
    r.oda_ton, r.hasat_kg, r.birinci_kg, r.flush_sayisi, r.kg_ton
  from v_parti p
  left join ham on ham.parti = p.parti
  left join sure s on s.parti = p.parti
  left join olc o on o.parti = p.parti
  left join an a1 on a1.parti = p.parti and a1.asama = 'faz1-sonu'
  left join an a2 on a2.parti = p.parti and a2.asama = 'faz2-sonu'
  left join mud m on m.parti = p.parti
  left join goz g on g.parti = p.parti
  left join v_parti_sonuc r on r.parti = p.parti;

-- Salt okunur ML / analiz kullanıcısı (Jupyter, ileride makom-ml servisi). Giriş kapalı kurulur; şifreyi yönetici
-- Supabase SQL editöründe verir:  alter role makom_ml with login password '…';
-- Bağlantı: Supabase → Connect → Session pooler, kullanıcı adı makom_ml.<proje-ref>. Supabase API'sinden erişemez.
-- Yetki yetmezse (rol oluşturamayan bağlantı) yalnız uyarı verir; şemanın geri kalanı ve sunucu etkilenmez.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'makom_ml') then create role makom_ml nologin; end if;
  alter role makom_ml set statement_timeout = '5min';
  alter role makom_ml set default_transaction_read_only = on;
  grant usage on schema public to makom_ml;
  grant select on uretim_kayit, olcum_dakika, olay, v_kayit, v_parti, v_hareket, v_analiz, v_hasat, v_parti_sonuc, v_unite_parti, v_parti_ozellik to makom_ml;
  drop policy if exists ml_okuma on uretim_kayit; create policy ml_okuma on uretim_kayit for select to makom_ml using (true);
  drop policy if exists ml_okuma on olcum_dakika; create policy ml_okuma on olcum_dakika for select to makom_ml using (true);
  drop policy if exists ml_okuma on olay; create policy ml_okuma on olay for select to makom_ml using (true);
exception when others then
  raise notice 'makom_ml kurulamadı: %', sqlerrm;
end $$;
