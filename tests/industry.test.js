// Run: node tests/industry.test.js   (merchant names taken from a real SEB statement, Oct 2025 to Oct 2026)
const I = require('../js/industry.js');
const assert = require('assert');
const cases = {
  groceries: ['RIMI SHM ORIGO (RIGA)', 'RIMI MR VIESTURA (DAUG', 'Rimi MR Centrala Staci', 'RIMI SM Lidonu (Riga)', 'MAXIMA LV R280', 'MAXIMA LV R015', 'TOP-VEIKALS-AGLONA', 'TOP-VEIKALS-SPOGI', 'VEIKALS TOP', 'VEIKALS TOP TERBATAS S', 'TOP veikals Roja', 'CITRO-VEIKALS-ROJA,ZVE', 'AIBE PERNAVAS', 'MEGO RIGA BRUNINIEKU 2', 'MEGO RIGA ROPAZU 72', 'MEGO RIGA CIEKURKALNA', 'Elvi-Ganibu dambis', 'ELLI V VEIKALS 5', 'KIPITIS-ROJA-SELGAS 4', 'VEIKALS-AGLONA', 'Master-veikals-Roja', 'BRIVIBAS IELA VEIKALS'],
  convenience: ['NARVESEN 1151', 'NARVESEN 760', 'TO GO TUNELIS C', 'To Go - Origo', 'JAUNA PERLE SIA'],
  nicotine: ['VEIKALS ECODUMAS'],
  eating: ['KAFEJNICA VOJAZ', 'HESBURGER 43014', 'LUDZU-KONDITOREJA-TC O', 'TWO LATTES'],
  delivery: ['WOLT'],
  taxi: ['BOLT.EUO2609140909'],
  transport: ['TALSU AUTOTRANSPORTS A', 'RigasStarptautiska aut', 'TUKUMA AUTO REISS', 'Daugavpils autobusu pa', 'Dautrans', 'DAUGAVPILS AUTOOSTA', 'RIGAS PAS.STACIJA 6.BI', 'STACIJAS DAUGAVPILS 1.', 'www.mobilly.lv', 'PYD*AS Rezeknes AP', 'HBLA044 Autoosta'],
  fuel: ['ASTARTE NAFTA 36, VISK', 'DUS AGLONA', 'DUS BULLU'],
  health: ['N14086 aptieka "Roja"', 'KASTANU APTIEKAS FILIA', 'APOTHEKA 11'],
  digital: ['Google One', 'Google Play Apps', 'HOSTINGER* HOSTINGER.C', 'PAYPAL *NAMECHEAP', 'ANTHROPIC* CLAUDE SUB', 'Wikimedia', 'www.ss.lv', 'LATVIJAS UNIVERSITATES MATEMATIKAS UN INFORMATIKAS INSTITUTS'],
  games: ['PAYPAL *STEAM GAMES'],
  online: ['TEMU.COM', 'PAYPAL *ALIPAY EUR', 'PC-WAREHOUSE', 'MOL*FACTRA LTD'],
  clothing: ['HUMANA/HUMANA, MARIJAS'],
  home: ['WURTH, DAUGAVPILS 2'],
  sport: ['gymlatvija.lv'],
  post: ['mana.omniva.lv', 'OMNIVA ROJA 9136'],
  fees: ['SEB banka'],
  cash: ["BRINK'S ATM LATVIA"],
  finance: ['Revolut Ramp']
};
let n = 0;
for (const [id, names] of Object.entries(cases)) for (const nm of names) { assert.strictEqual(I.classify(nm, ''), id, nm); n++; }
// left for later on purpose: unknown shops
for (const nm of ['SIA AMBER DISTRIBUTIO', 'MILLENIUMS SIA', 'KAC-Pragas', 'JAUNA VECRIGA SIA']) assert.strictEqual(I.classify(nm, ''), null, nm);
assert.strictEqual(I.classify('JURIS DUNDARS', 'Mobilais maksājums'), 'people');
assert.strictEqual(I.classify('JĀNIS BĒRZIŅŠ', 'Dzīvokļa īre oktobris'), 'rent');
assert.strictEqual(I.classify('SIA NAMS', 'īres maksa 10.2026'), 'rent');
assert.strictEqual(I.classify('LATVENERGO AS', 'rēķins'), 'utilities');
assert.strictEqual(I.classify('Tele2', ''), 'utilities');
assert.strictEqual(I.classify('RIGAS NAMU APSAIMNIEKOTAJS', ''), 'utilities');
assert.strictEqual(I.classify('KIRENE BAR', ''), null); // 'IRE' inside a word is not rent
assert.ok(I.isFixedExpense({ place: 'Elektrum' }) && !I.isFixedExpense({ place: 'RIMI' }));
// chart totals and export
const ex = [{ date: '2026-10-01', amount: 6.3, place: 'TALSU AUTOTRANSPORTS A' }, { date: '2026-10-02', amount: 3, place: 'NARVESEN 1151' }, { date: '2026-10-02', amount: 30, place: 'KAC-Pragas', note: 'card, "quoted"', bankId: 'b' }, { date: '2026-09-01', amount: 99, place: 'RIMI' }];
const t = I.byIndustry(ex, '2026-10-01', '2026-10-31');
assert.deepStrictEqual(t.map((x) => [x.id, x.total]), [['transport', 6.3], ['convenience', 3], ['other', 30]]);
const c = I.unclassifiedCsv(ex);
assert.strictEqual(c.count, 1); assert.ok(c.csv.includes('2026-10-02,30.00,KAC-Pragas,"card, ""quoted""",yes'));
assert.strictEqual(I.classify('MEGOveikals Dzirnavu', ''), 'groceries');
assert.strictEqual(I.classify('NARVESENS 12', ''), 'convenience');
assert.strictEqual(I.brandKey('JAUNA VECRIGA SIA'), 'VECRIGA');
// fuzzy brand keys and the user's own classification
assert.strictEqual(I.brandKey('MEGO RIGA BRUNINIEKU 2'), 'MEGO');
assert.strictEqual(I.brandKey('PAYPAL *STEAM GAMES'), 'STEAM');
assert.strictEqual(I.brandKey('N14086 aptieka "Roja"'), 'APTIEKA');
assert.strictEqual(I.brandKey('SIA AMBER DISTRIBUTIO'), 'AMBER');
{ const c = { custom: [], map: { HOME: 'rent', MEGO: 'eating' } };
  assert.strictEqual(I.classify('SABIEDRIBA AR IEROBEZOTU ATBILDIBU "HOME CARE"', '', c), 'rent');
  assert.strictEqual(I.classify('Homeopatiska aptieka-L', '', c), 'health'); // not HOME CARE
  assert.strictEqual(I.classify('MEGOVEIKALS', '', c), 'eating'); }
assert.ok(I.keysMatch('MEGO', 'MEGOVEIKALS') && I.keysMatch('MILLENIUMS', 'MILLENNIUMS') && !I.keysMatch('KAC', 'KAFE') && !I.keysMatch('MEGO', 'MAXIMA'));
const cfg = { custom: [{ id: 'c_kiosk', name: 'Snacks', color: '#123456' }], map: { KAC: 'c_kiosk', AMBER: 'convenience' } };
assert.strictEqual(I.classify('KAC-Pragas', '', cfg), 'c_kiosk');
assert.strictEqual(I.classify('KACPRAGAS NEW', '', cfg), 'c_kiosk'); // fuzzy: same brand, different spelling
assert.strictEqual(I.classify('SIA AMBER DISTRIBUTIO 2', '', cfg), 'convenience');
assert.strictEqual(I.classify('MEGOveikals Dzirnavu', '', { custom: [], map: { MEGO: 'eating' } }), 'eating'); // user rule wins over built-in
assert.strictEqual(I.classify('KAC-Pragas', '', { custom: [], map: { KAC: 'deleted_custom' } }), null); // rule to a removed industry is ignored
const g = I.unclassifiedGroups([{ date: 'x', amount: 2, place: 'MILLENIUMS SIA' }, { date: 'x', amount: 3, place: 'Milleniums' }, { date: 'x', amount: 9, place: 'Roja' }, { date: 'x', amount: 1, place: 'RIMI' }]);
assert.deepStrictEqual(g.map((x) => [x.key, x.count, x.total]), [['ROJA', 1, 9], ['MILLENIUMS', 2, 5]]);
assert.ok(I.byIndustry([{ date: '2026-10-01', amount: 5, place: 'KAC-Pragas' }], '2026-10-01', '2026-10-31', cfg)[0].name === 'Snacks');
console.log(`ok  ${n} statement merchants classified; ${I.INDUSTRIES.length} industries`);

{
  const I2 = require('../js/industry.js');
  const cfg = { map: { VEIKALS: 'groceries', SABIEDRIBA: 'eating' }, custom: [] };
  I2.fixMapKeys(cfg, [{ place: 'VEIKALS' }, { place: 'SABIEDRIBA PICA' }]);
  require('assert').strictEqual(cfg.map.VEIKALS, 'groceries');
  require('assert').strictEqual(cfg.map.PICA, 'eating');
  console.log('ok  a shop named just VEIKALS keeps its category');
}

// moving a shop and taking it out of a category
{
  const cfg = { custom: [{ id: 'c_k', name: 'Kiosks', color: '#fff' }], map: { NARVESEN: 'c_k' } };
  const ex = [{ id: 'a', place: 'NARVESEN 1151', amount: 3 }, { id: 'b', place: 'NARVESEN 760', amount: 2, industry: 'c_k' }, { id: 'c', place: 'RIMI SHM', amount: 9 }];
  assert.strictEqual(I.classifyExpense(ex[0], cfg), 'c_k');
  assert.deepStrictEqual(I.shopsIn('c_k', ex, cfg).map((s) => [s.key, s.count, s.mine]), [['NARVESEN', 2, true]]);
  I.moveShop('NARVESEN', 'c_k', null, ex, cfg); // ×: back to unsorted even though NARVESEN is a known brand
  assert.strictEqual(I.classifyExpense(ex[0], cfg), null);
  assert.strictEqual(I.classifyExpense(ex[1], cfg), null);
  assert.deepStrictEqual(I.unclassifiedGroups(ex, cfg).map((g) => g.key), ['NARVESEN']);
  I.moveShop('NARVESEN', null, 'eating', ex, cfg);
  I.moveShop('NARVESEN', 'eating', 'c_k', ex, cfg);
  assert.ok(ex.slice(0, 2).every((e) => I.classifyExpense(e, cfg) === 'c_k'));
  assert.strictEqual(I.classifyExpense(ex[2], cfg), 'groceries');
  console.log('move shop ok');
}

{ // the app's memory gives the same answers, and forgets when told to
  const I = require('../js/industry.js'), a = require('assert'), cfg = { custom: [], map: {} };
  I.memo(true); const before = I.classify('RIMI TEST', '', cfg); a.strictEqual(I.classify('RIMI TEST', '', cfg), before);
  cfg.map[I.brandKey('RIMI TEST')] = 'home'; I.memo(); a.strictEqual(I.classify('RIMI TEST', '', cfg), 'home'); I.memo(false);
  console.log('memo ok');
}
