'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { T, CEG, IFA_FO_EJ, type Nyelv } from '@/lib/tartalom';
import Naptar from './Naptar';
import ExtraKep from './ExtraKep';
import { vanKep } from '@/lib/galeria';
import BarionJelveny from './BarionJelveny';
import UtalvanyKartya from './UtalvanyKartya';
import UtalasiAdatok from './UtalasiAdatok';
import type { UtalasAdat } from '@/lib/utalas';

/**
 * Foglalóűrlap.
 *
 * Alapelv: a böngésző SOHA nem számol árat. Minden változásnál megkérdezi
 * a szervert (/api/ar), és azt mutatja. Így kizárt, hogy a vendég mást
 * lásson, mint amit fizetni fog.
 */

export type HazAdat = {
  slug: string;
  nev: string;
  max_fo: number;
  alap_ar: number;
  min_ejszaka: number;
};

export type ExtraAdat = {
  slug: string;
  nev: string;
  leiras?: string | null;
  ar: number;
  ejszakankent: boolean;
};

type Arvalasz = {
  ejszakak: number;
  szallasdij: number;
  hetvegi_felar?: number;
  akcio?: { slug: string; nev?: string; megtakaritas: number } | null;
  kupon?: { kod: string; megtakaritas: number } | null;
  kupon_hiba?: 'lejart' | 'ejszakak' | 'nem_kedvezobb' | null;
  kupon_ismeretlen?: boolean;
  extrak_dij: number;
  vegosszeg: number;
  min_ejszaka: number;
  hibak: string[];
  foglalt: boolean;
  foglalhato: boolean;
};

type FizetesiMod = 'kartya' | 'utalas';

function ft(n: number, nyelv: Nyelv): string {
  return new Intl.NumberFormat(nyelv === 'en' ? 'en-GB' : 'hu-HU').format(n) + ' Ft';
}

function ymd(d: Date): string {
  return (
    d.getFullYear() +
    '-' +
    String(d.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(d.getDate()).padStart(2, '0')
  );
}

export default function FoglaloUrlap({
  hazak,
  extrak,
  nyelv,
  kezdoHaz,
  utalas,
}: {
  hazak: HazAdat[];
  extrak: ExtraAdat[];
  nyelv: Nyelv;
  kezdoHaz?: string;
  /**
   * Utalási adatok. Szerveroldalról kapjuk, mert a környezeti
   * változók nem `NEXT_PUBLIC_` kezdetűek — a böngésző magától nem
   * látná őket.
   */
  utalas: UtalasAdat;
}) {
  const ma = new Date();
  const alapBe = new Date(ma); alapBe.setDate(alapBe.getDate() + 14);
  const alapKi = new Date(ma); alapKi.setDate(alapKi.getDate() + 16);

  const [hazSlug, setHazSlug] = useState(kezdoHaz ?? hazak[0]?.slug ?? '');

  /**
   * A faházkártyák „Foglalom" gombja a `#foglalas-fuge` vagy
   * `#foglalas-mandula` horgonyra mutat. Innen tudjuk meg, melyik házat
   * választotta a vendég — enélkül mindig az első ház jönne fel, és a
   * Mandulát nem lehetne egy kattintással foglalni.
   */
  useEffect(() => {
    function horgonybol() {
      const h = window.location.hash.replace('#', '');
      const elotag = 'foglalas-';
      if (!h.startsWith(elotag)) return;
      const kert = h.slice(elotag.length);
      if (hazak.some((x) => x.slug === kert)) setHazSlug(kert);
    }
    horgonybol();
    window.addEventListener('hashchange', horgonybol);
    return () => window.removeEventListener('hashchange', horgonybol);
  }, [hazak]);
  const [erkezes, setErkezes] = useState(ymd(alapBe));
  const [tavozas, setTavozas] = useState(ymd(alapKi));
  const [fo, setFo] = useState(2);
  const [valasztottExtrak, setValasztottExtrak] = useState<string[]>([]);

  const [ar, setAr] = useState<Arvalasz | null>(null);
  const [tolt, setTolt] = useState(false);

  const [nev, setNev] = useState('');
  const [email, setEmail] = useState('');
  const [telefon, setTelefon] = useState('');
  const [megjegyzes, setMegjegyzes] = useState('');

  // Számlázási adatok. Alapból a vendég adataival egyeznek — a legtöbb
  // foglalásnál ez a helyzet, és így nem kell kétszer begépelni.
  const [szlaSajat, setSzlaSajat] = useState(true);
  const [szlaNev, setSzlaNev] = useState('');
  const [szlaCim, setSzlaCim] = useState('');
  const [szlaIrsz, setSzlaIrsz] = useState('');
  const [szlaVaros, setSzlaVaros] = useState('');
  const [szlaOrszag, setSzlaOrszag] = useState(
    nyelv === 'hu' ? 'Magyarország' : ''
  );
  const [szlaAdoszam, setSzlaAdoszam] = useState('');

  const [fizetesiMod, setFizetesiMod] = useState<FizetesiMod>('kartya');
  /**
   * Kuponkód. A `kuponKod` az, amit a vendég ÉPPEN gépel; a
   * `bevaltottKod` az, amit már elküldtünk az árszámításnak. A kettő
   * azért külön, hogy ne induljon új árlekérés minden leütésre.
   */
  const [kuponKod, setKuponKod] = useState('');
  const [bevaltottKod, setBevaltottKod] = useState('');
  const [aszf, setAszf] = useState(false);
  const [hirlevel, setHirlevel] = useState(false);
  const [kuldes, setKuldes] = useState(false);
  const [kuldesiHiba, setKuldesiHiba] = useState<string | null>(null);

  const haz = hazak.find((h) => h.slug === hazSlug) ?? hazak[0];

  useEffect(() => {
    if (haz && fo > haz.max_fo) setFo(haz.max_fo);
  }, [haz, fo]);

  const keresSorszam = useRef(0);

  const arLekerdez = useCallback(async () => {
    if (!hazSlug || !erkezes || !tavozas) return;
    const sajatSorszam = ++keresSorszam.current;
    setTolt(true);
    try {
      const v = await fetch('/api/ar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          haz_slug: hazSlug,
          erkezes,
          tavozas,
          fo,
          extrak: valasztottExtrak,
          kupon_kod: bevaltottKod || undefined,
        }),
      });
      const adat = await v.json();
      if (sajatSorszam === keresSorszam.current) setAr(v.ok ? adat : null);
    } catch {
      if (sajatSorszam === keresSorszam.current) setAr(null);
    } finally {
      if (sajatSorszam === keresSorszam.current) setTolt(false);
    }
  }, [hazSlug, erkezes, tavozas, fo, valasztottExtrak, bevaltottKod]);

  useEffect(() => {
    const id = setTimeout(arLekerdez, 300);
    return () => clearTimeout(id);
  }, [arLekerdez]);

  function extraValt(slug: string) {
    setValasztottExtrak((elozo) =>
      elozo.includes(slug) ? elozo.filter((s) => s !== slug) : [...elozo, slug]
    );
  }

  const emailErvenyes = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email);
  // Telefon: kötelező, de nem kötjük formátumhoz — a külföldi számok
  // sokféle alakot vesznek fel, és egy túl szigorú ellenőrzés
  // valódi vendéget zárna ki.
  const telefonErvenyes = telefon.replace(/[^0-9]/g, '').length >= 7;

  // A cím mindig kell: számlát cím nélkül nem lehet kiállítani.
  // A név csak akkor külön, ha a vendég más nevet kér a számlára.
  const cimKesz =
    szlaIrsz.trim().length >= 4 &&
    szlaVaros.trim().length > 1 &&
    szlaCim.trim().length > 2 &&
    szlaOrszag.trim().length > 1;

  const szamlazasKesz = cimKesz && (szlaSajat || szlaNev.trim().length > 1);

  const adatokKeszek =
    nev.trim().length > 1 && emailErvenyes && telefonErvenyes && szamlazasKesz;

  // Az ÁSZF elfogadása a foglalás feltétele — enélkül a gomb nem él.
  const kuldheto =
    Boolean(ar?.foglalhato) && adatokKeszek && aszf && !kuldes && !tolt;

  /**
   * Mi hiányzik még a küldéshez.
   *
   * Egy kiszürkített gomb, ami nem mondja meg, miért nem él, a
   * leggyakoribb oka annak, hogy valaki feladja a foglalást. Ezért
   * tételesen felsoroljuk, mit kell még kitölteni — és csak akkor,
   * ha a vendég már elkezdte (nem ugrik az arcába üres űrlapon).
   */
  const mitKerunk: string[] = [];
  if (!tolt && ar && !ar.foglalhato) {
    // Ezt az árdoboz hibalistája amúgy is kiírja, itt csak jelezzük.
    mitKerunk.push(T.hianyIdopont[nyelv]);
  }
  if (nev.trim().length <= 1) mitKerunk.push(T.hianyNev[nyelv]);
  if (!emailErvenyes) mitKerunk.push(T.hianyEmail[nyelv]);
  if (!telefonErvenyes) mitKerunk.push(T.hianyTelefon[nyelv]);
  if (!szlaSajat && szlaNev.trim().length <= 1) mitKerunk.push(T.hianySzlaNev[nyelv]);
  if (!cimKesz) mitKerunk.push(T.hianyCim[nyelv]);
  if (!aszf) mitKerunk.push(T.hianyAszf[nyelv]);

  /** Elkezdte-e már kitölteni? Üres űrlapon nem figyelmeztetünk. */
  const elkezdte =
    nev.trim().length > 0 || email.trim().length > 0 || telefon.trim().length > 0;

  // Ha bármelyik extrához van kép, a többi ugyanakkora helyet hagy ki,
  // hogy a nevek egy vonalban kezdődjenek.
  const extraKepVan = extrak.some((x) => vanKep(`extrak/${x.slug}`));

  // Van-e olyan kiválasztott extra, aminek az ára egyeztetés kérdése?
  const arKeresreValasztva = valasztottExtrak.some(
    (s) => extrak.find((e) => e.slug === s)?.ar === 0
  );

  async function foglal(e: React.FormEvent) {
    e.preventDefault();
    if (!kuldheto) return;
    setKuldes(true);
    setKuldesiHiba(null);

    try {
      const v = await fetch('/api/foglalas', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          haz_slug: hazSlug,
          erkezes,
          tavozas,
          fo,
          extrak_slug: valasztottExtrak,
          fizetesi_mod: fizetesiMod,
          vendeg: {
            nev,
            email,
            telefon,
            nyelv,
            szla_nev: szlaSajat ? nev : szlaNev,
            szla_cim: szlaCim,
            szla_irsz: szlaIrsz,
            szla_varos: szlaVaros,
            szla_orszag: szlaOrszag,
            szla_adoszam: szlaAdoszam || null,
          },
          megjegyzes,
          hirlevel,
          /** Az elfogadás tényét rögzítjük — jogvita esetén ez a bizonyíték. */
          aszf_elfogadva: aszf,
          kupon_kod: bevaltottKod || undefined,
        }),
      });
      const adat = await v.json();

      if (v.ok && adat.fizetesi_url) {
        window.location.href = adat.fizetesi_url;
        return;
      }
      if (v.ok && adat.tovabb) {
        // Utalásos foglalás: nincs fizetőoldal, saját visszajelzés jön.
        window.location.href = adat.tovabb;
        return;
      }
      setKuldesiHiba(adat.hiba ?? T.hibaAltalanos[nyelv]);
    } catch {
      setKuldesiHiba(T.hibaAltalanos[nyelv]);
    } finally {
      setKuldes(false);
    }
  }

  const uzenet = (() => {
    if (tolt && !ar) return { szoveg: T.allapotBetoltes[nyelv], stilus: '' };
    if (!ar) return null;
    if (ar.hibak.length) {
      // Ha a minimum éjszaka miatt bukik, elmondjuk a kivételt is:
      // egy kimaradó nap egy éjszakára is kiadható.
      const minHiba = ar.ejszakak === 1;
      return {
        szoveg: minHiba
          ? `${ar.hibak[0]} ${T.egyEjszakaTajekoztato[nyelv]}`
          : ar.hibak[0],
        stilus: 'warn',
      };
    }
    if (ar.foglalt) return { szoveg: T.allapotFoglalt[nyelv], stilus: 'bad' };
    return { szoveg: T.allapotSzabad[nyelv], stilus: 'ok' };
  })();

  return (
    <form className="panel" onSubmit={foglal}>
      <div className="panel-main">
        {/* A házválasztás nem legördülő, hanem két jól látható gomb:
            egy pillantásból látszik, melyik ház naptárát és árát nézed. */}
        <fieldset className="haz-valaszto">
          <legend>{T.mezoHaz[nyelv]}</legend>
          <div className="haz-gombok">
            {hazak.map((h) => (
              <label
                key={h.slug}
                className={`haz-gomb${h.slug === hazSlug ? ' aktiv' : ''}`}
              >
                <input
                  type="radio"
                  name="haz"
                  value={h.slug}
                  checked={h.slug === hazSlug}
                  onChange={() => setHazSlug(h.slug)}
                />
                <span className="haz-nev">{h.nev}</span>
                <span className="haz-ar">
                  {ft(h.alap_ar, nyelv)}
                  {nyelv === 'hu' ? ' / éj' : ' / night'}
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="row">
          <div className="field">
            <label htmlFor="f-fo">{T.mezoVendegek[nyelv]}</label>
            <select id="f-fo" value={fo} onChange={(e) => setFo(Number(e.target.value))}>
              {Array.from({ length: haz?.max_fo ?? 2 }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
            {fo === 1 && (
              <span className="mezo-sugo">{T.egyFoTajekoztato[nyelv]}</span>
            )}
          </div>
        </div>

        <div className="row">
          <div className="field">
            <label htmlFor="f-be">{T.mezoErkezes[nyelv]}</label>
            <input
              id="f-be" type="date" value={erkezes} min={ymd(ma)}
              onChange={(e) => setErkezes(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="f-ki">{T.mezoTavozas[nyelv]}</label>
            <input
              id="f-ki" type="date" value={tavozas} min={erkezes}
              onChange={(e) => setTavozas(e.target.value)}
            />
          </div>
        </div>

        {/* A naptár ugyanazt a két dátumot állítja, mint a mezők fent —
            aki szívesebben gépel, annak a mezők maradnak. */}
        {haz && (
          <p className="naptar-melyik">
            {T.naptarMelyikHaz[nyelv].replace('{haz}', haz.nev)}
          </p>
        )}

        <Naptar
          hazSlug={hazSlug}
          erkezes={erkezes}
          tavozas={tavozas}
          nyelv={nyelv}
          minEjszaka={haz?.min_ejszaka ?? 1}
          onValaszt={(be, ki) => {
            setErkezes(be);
            setTavozas(ki);
          }}
        />

        {/* Hat éjszakától egyedi kedvezmény jár — szóljunk időben. */}
        {ar && ar.ejszakak >= 6 && (
          <div className="notice" style={{ marginTop: 4 }}>
            {T.hosszuFoglalasKedvezmeny[nyelv]}
          </div>
        )}

        {extrak.length > 0 && (
          <>
            <div className="extras-title">{T.extrakCim[nyelv]}</div>
            {extrak.map((x) => (
              <div className="extra" key={x.slug}>
                <label>
                  <input
                    type="checkbox"
                    checked={valasztottExtrak.includes(x.slug)}
                    onChange={() => extraValt(x.slug)}
                  />
                  {/* Kép csak ott, ahova töltöttek: eredeti/extrak/<slug>/ */}
                  {vanKep(`extrak/${x.slug}`) ? (
                    <ExtraKep slug={x.slug} nev={x.nev} nyelv={nyelv} />
                  ) : (
                    extraKepVan && <span className="extra-kephely" aria-hidden="true" />
                  )}
                  <span>
                    {x.nev}
                    {x.ejszakankent ? ` (${T.ejszakankent[nyelv]})` : ''}
                    {x.leiras && <span className="extra-leiras">{x.leiras}</span>}
                  </span>
                </label>
                <span className="p">
                  {x.ar > 0 ? `+${ft(x.ar, nyelv)}` : T.arKeresre[nyelv]}
                </span>
              </div>
            ))}
            {arKeresreValasztva && (
              <div className="ar-keresre">
                <p>{T.arKeresreMagyarazat[nyelv]}</p>
                <div className="ar-keresre-gombok">
                  {CEG.telefonHivas && (
                    <a className="btn small ghost" href={`tel:${CEG.telefonHivas}`}>
                      {T.gombHivas[nyelv]} · {CEG.telefon}
                    </a>
                  )}
                  <a
                    className="btn small ghost"
                    href={`mailto:${CEG.email}?subject=${encodeURIComponent(
                      nyelv === 'hu' ? 'Árajánlat kérése' : 'Price request'
                    )}`}
                  >
                    {T.gombEmail[nyelv]}
                  </a>
                </div>
              </div>
            )}

            {/* Az elérhetőség akkor is látszik, ha nincs kérésre árazott
                extra kiválasztva — az extrákról a legtöbb kérdés telefonon
                dől el a leggyorsabban. */}
            <p className="extra-elerhetoseg">
              {T.extraKerdes[nyelv]}{' '}
              <a href={`tel:${CEG.telefonHivas}`}>{CEG.telefon}</a>
              {' · '}
              <a href={`mailto:${CEG.email}`}>{CEG.email}</a>
            </p>
          </>
        )}

        <div className="extras-title" style={{ marginTop: 30 }}>
          {T.adataidCim[nyelv].toUpperCase()}
        </div>
        <div className="row">
          <div className="field">
            <label htmlFor="f-nev">{T.mezoNev[nyelv]}</label>
            <input
              id="f-nev" type="text" value={nev} autoComplete="name"
              onChange={(e) => setNev(e.target.value)} required
            />
          </div>
          <div className={`field${email && !emailErvenyes ? ' hiba' : ''}`}>
            <label htmlFor="f-email">{T.mezoEmail[nyelv]}</label>
            <input
              id="f-email" type="email" value={email} autoComplete="email"
              onChange={(e) => setEmail(e.target.value)} required
            />
          </div>
        </div>
        <div className="row">
          <div className={`field${telefon && !telefonErvenyes ? ' hiba' : ''}`}>
            <label htmlFor="f-tel">{T.mezoTelefon[nyelv]}</label>
            <input
              id="f-tel" type="tel" value={telefon} autoComplete="tel"
              onChange={(e) => setTelefon(e.target.value)} required
            />
          </div>
          <div className="field">
            <label htmlFor="f-megj">{T.mezoMegjegyzes[nyelv]}</label>
            <textarea
              id="f-megj" value={megjegyzes}
              onChange={(e) => setMegjegyzes(e.target.value)}
            />
          </div>
        </div>

        {/* ---------- Számlázási adatok ---------- */}
        <div className="extras-title" style={{ marginTop: 26 }}>
          {T.szamlazasCim[nyelv].toUpperCase()}
        </div>
        <p className="mezo-sugo" style={{ marginBottom: 10 }}>
          {T.szamlazasBevezeto[nyelv]}
        </p>
        <label className="valaszto-sor">
          <input
            type="checkbox" checked={szlaSajat}
            onChange={(e) => setSzlaSajat(e.target.checked)}
          />
          <span>{T.szamlazasSajat[nyelv]}</span>
        </label>

        {!szlaSajat && (
          <div className="row" style={{ marginTop: 16 }}>
            <div className="field">
              <label htmlFor="f-szla-nev">{T.mezoSzlaNev[nyelv]}</label>
              <input
                id="f-szla-nev" type="text" value={szlaNev}
                onChange={(e) => setSzlaNev(e.target.value)} required
              />
            </div>
            <div className="field">
              <label htmlFor="f-szla-ado">{T.mezoSzlaAdoszam[nyelv]}</label>
              <input
                id="f-szla-ado" type="text" value={szlaAdoszam}
                autoComplete="off"
                onChange={(e) => setSzlaAdoszam(e.target.value)}
              />
            </div>
          </div>
        )}

        {/* A cím mindig látszik és mindig kötelező. */}
        <div className="row" style={{ marginTop: 16 }}>
          <div className="field keskeny">
            <label htmlFor="f-szla-irsz">{T.mezoSzlaIrsz[nyelv]}</label>
            <input
              id="f-szla-irsz" type="text" value={szlaIrsz}
              inputMode="numeric" autoComplete="postal-code"
              onChange={(e) => setSzlaIrsz(e.target.value)} required
            />
          </div>
          <div className="field">
            <label htmlFor="f-szla-varos">{T.mezoSzlaVaros[nyelv]}</label>
            <input
              id="f-szla-varos" type="text" value={szlaVaros}
              autoComplete="address-level2"
              onChange={(e) => setSzlaVaros(e.target.value)} required
            />
          </div>
        </div>
        <div className="row">
          <div className="field">
            <label htmlFor="f-szla-cim">{T.mezoSzlaCim[nyelv]}</label>
            <input
              id="f-szla-cim" type="text" value={szlaCim}
              autoComplete="street-address"
              onChange={(e) => setSzlaCim(e.target.value)} required
            />
          </div>
          <div className="field">
            <label htmlFor="f-szla-orszag">{T.mezoSzlaOrszag[nyelv]}</label>
            <input
              id="f-szla-orszag" type="text" value={szlaOrszag}
              autoComplete="country-name"
              onChange={(e) => setSzlaOrszag(e.target.value)} required
            />
          </div>
        </div>

        {/* ---------- Kuponkód ---------- */}
        {/* Az ajándékutalvány kódja ide kerül. A beváltás szerveroldalon
            történik — amit itt látsz, az csak az ár előnézete. */}
        <div className="extras-title" style={{ marginTop: 26 }}>
          {T.kuponCim[nyelv].toUpperCase()}
        </div>
        <div className="kupon-sor">
          <input
            type="text"
            className="kupon-mezo"
            placeholder={T.kuponHely[nyelv]}
            value={kuponKod}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setKuponKod(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                setBevaltottKod(kuponKod.trim());
              }
            }}
          />
          {bevaltottKod ? (
            <button
              type="button"
              className="btn small ghost"
              onClick={() => { setKuponKod(''); setBevaltottKod(''); }}
            >
              {T.kuponTorles[nyelv]}
            </button>
          ) : (
            <button
              type="button"
              className="btn small"
              disabled={!kuponKod.trim()}
              onClick={() => setBevaltottKod(kuponKod.trim())}
            >
              {T.kuponBevalt[nyelv]}
            </button>
          )}
        </div>

        {bevaltottKod && ar?.kupon && (
          <div className="notice ok kupon-uzenet">
            {T.kuponRendben[nyelv]} −{ft(ar.kupon.megtakaritas, nyelv)}
          </div>
        )}
        {bevaltottKod && !ar?.kupon && ar && (
          <div className="notice warn kupon-uzenet">
            {ar.kupon_hiba === 'ejszakak'
              ? T.kuponEjszakak[nyelv]
              : ar.kupon_hiba === 'lejart'
                ? T.kuponLejart[nyelv]
                : T.kuponErvenytelen[nyelv]}
          </div>
        )}

        {/* ---------- Fizetési mód ---------- */}
        {/* Ha a kupon mindent fedez, nincs mit fizetni — ilyenkor a
            fizetési mód választása értelmetlen, ezért elrejtjük. */}
        {ar?.vegosszeg === 0 && ar?.kupon ? (
          <div className="notice ok" style={{ marginTop: 20 }}>
            {T.kuponMindentFedez[nyelv]}
          </div>
        ) : (
        <>
        <div className="fizetes-racs">
        <div className="fizetes-bal">
        <div className="extras-title" style={{ marginTop: 26 }}>
          {T.fizetesCim[nyelv].toUpperCase()}
        </div>
        <div className="fizetes-valaszto">
          <label className={`fizetes-opcio${fizetesiMod === 'kartya' ? ' aktiv' : ''}`}>
            <input
              type="radio" name="fizmod" value="kartya"
              checked={fizetesiMod === 'kartya'}
              onChange={() => setFizetesiMod('kartya')}
            />
            <span>
              <strong>{T.fizetesKartya[nyelv]}</strong>
              <span className="fizetes-leiras">{T.fizetesKartyaLeiras[nyelv]}</span>
            </span>
          </label>
          <label className={`fizetes-opcio${fizetesiMod === 'utalas' ? ' aktiv' : ''}`}>
            <input
              type="radio" name="fizmod" value="utalas"
              checked={fizetesiMod === 'utalas'}
              onChange={() => setFizetesiMod('utalas')}
            />
            <span>
              <strong>{T.fizetesUtalas[nyelv]}</strong>
              <span className="fizetes-leiras">{T.fizetesUtalasLeiras[nyelv]}</span>
            </span>
          </label>
        </div>

        {/* Az utalási adatok a képernyőn is, ne csak az e-mailben.
            Ha a levél késik vagy spambe esik, a vendég így is tud utalni. */}
        {fizetesiMod === 'utalas' && (
          <UtalasiAdatok adat={utalas} nyelv={nyelv} />
        )}

        {/* A Barion jelvénye ott, ahol a fizetési módot választják. */}
        {fizetesiMod === 'kartya' && <BarionJelveny nyelv={nyelv} helye="urlap" />}
        </div>

        {/* A fizetési blokk mellett maradt üres sáv: ide kerül az
            ajándékutalvány ajánlója, ahol tényleg észreveszik. */}
        <UtalvanyKartya nyelv={nyelv} />
        </div>
        </>
        )}

        {/* Jogszabály szerint a vásárlás előfeltétele. A gomb addig
            nem él, amíg nincs bepipálva. */}
        <label className={`hirlevel aszf-sor${aszf ? '' : ' kell'}`}>
          <input
            type="checkbox"
            checked={aszf}
            onChange={(e) => setAszf(e.target.checked)}
            required
          />
          <span>
            {T.aszfElfogadas[nyelv]}
            <span className="aszf-linkek">
              <a href={nyelv === 'hu' ? '/aszf' : '/en/aszf'} target="_blank" rel="noopener">
                {T.aszfLink[nyelv]}
              </a>
              {' · '}
              <a
                href={nyelv === 'hu' ? '/adatvedelem' : '/en/adatvedelem'}
                target="_blank"
                rel="noopener"
              >
                {T.adatvedelemLink[nyelv]}
              </a>
            </span>
          </span>
        </label>

        <label className="hirlevel">
          <input
            type="checkbox"
            checked={hirlevel}
            onChange={(e) => setHirlevel(e.target.checked)}
          />
          <span>
            {T.hirlevelCimke[nyelv]}
            <span className="hirlevel-magyarazat">{T.hirlevelMagyarazat[nyelv]}</span>
          </span>
        </label>


        {uzenet && (
          <div className={`notice ${uzenet.stilus}`} role="status" aria-live="polite">
            {uzenet.szoveg}
          </div>
        )}
        {kuldesiHiba && <div className="notice bad" role="alert">{kuldesiHiba}</div>}
      </div>

      <aside className="panel-side">
        <h3>{T.osszesito[nyelv]}</h3>
        <div className="sum">
          <span>{T.osszEjszakak[nyelv]}</span>
          <span>{ar?.ejszakak ?? 0}</span>
        </div>
        <div className="sum">
          <span>{T.osszSzallas[nyelv]}</span>
          <span>{ft(ar?.szallasdij ?? 0, nyelv)}</span>
        </div>
        {/* Az ajándékutalvány a szállásdíj HELYÉBE lép — itt mutatjuk meg,
            mennyit spórolt vele a vendég. */}
        {ar?.akcio && (
          <div className="sum akcio-sor">
            <span>{ar.akcio.nev ?? T.osszAkcio[nyelv]}</span>
            <span>−{ft(ar.akcio.megtakaritas, nyelv)}</span>
          </div>
        )}

        {/* A hétvégi felár a szállásdíjban már benne van — itt csak
            megmutatjuk, mennyi volt belőle, hogy az összeg érthető legyen. */}
        {Boolean(ar?.hetvegi_felar) && (
          <div className="sum reszletezo">
            <span>{T.osszHetvegiFelar[nyelv]}</span>
            <span>{ft(ar?.hetvegi_felar ?? 0, nyelv)}</span>
          </div>
        )}
        <div className="sum">
          <span>{T.osszExtrak[nyelv]}</span>
          <span>{ft(ar?.extrak_dij ?? 0, nyelv)}</span>
        </div>
        <div className="sum total">
          <span>{T.osszFizetendo[nyelv]}</span>
          <span>{ft(ar?.vegosszeg ?? 0, nyelv)}</span>
        </div>

        {/* Az idegenforgalmi adót a vendég a helyszínen fizeti, ezért
            a végösszeg ALATT áll, külön elválasztva — nem keverhető
            össze a most fizetendő összeggel. */}
        {IFA_FO_EJ > 0 && (
          <div className="ifa">
            <div className="sum">
              <span>{T.osszIfa[nyelv]}</span>
              <span>
                {ar && ar.ejszakak > 0
                  ? ft(IFA_FO_EJ * fo * ar.ejszakak, nyelv)
                  : '—'}
              </span>
            </div>
            <p className="ifa-magyarazat">
              {T.osszIfaMagyarazat[nyelv].replace(
                '{ar}',
                new Intl.NumberFormat(nyelv === 'en' ? 'en-GB' : 'hu-HU').format(IFA_FO_EJ)
              )}
            </p>
          </div>
        )}

        <p className="side-note">{T.fizetesiTajekoztato[nyelv]}</p>

        {/* Ha a gomb nem él, itt áll, hogy miért. Enélkül a vendég
            csak egy halott gombot lát, és feladja. */}
        {!kuldheto && !kuldes && elkezdte && mitKerunk.length > 0 && (
          <div className="hianyzik">
            <strong>{T.hianyCim2[nyelv]}</strong>
            <ul>
              {mitKerunk.map((h) => (
                <li key={h}>{h}</li>
              ))}
            </ul>
          </div>
        )}

        <button
          type="submit"
          className="btn water"
          style={{ width: '100%', marginTop: 20 }}
          disabled={!kuldheto}
        >
          {kuldes
            ? T.gombFeldolgozas[nyelv]
            : fizetesiMod === 'utalas'
              ? T.gombUtalas[nyelv]
              : T.gombTovabb[nyelv]}
        </button>
      </aside>
    </form>
  );
}
