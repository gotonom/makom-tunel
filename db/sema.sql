-- MAKOM üretim veritabanı (Supabase / Postgres). Sunucu her açılışta çalıştırır; tekrar çalıştırmak zararsızdır.
-- Yalnız bulut sunucusu (server.js) yazar ve okur. Tablolarda RLS açık ve politika yok: Supabase'in herkese açık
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
