/* 鲸鲸钓鱼 · 单机网页版
 * 数据来自 qq-agent-workspace/game/data（216 种鱼 / 6 海域 / 12 天气 / 词条 / BOSS / 赌场）
 * 存档：localStorage
 */
'use strict';

/* ════════════════ 数据 ════════════════ */
let D = {};          // 全部数据
let ZONES = [], ZMAP = {}, RODS = [], RMAP = {}, RARITY = [], RMAP_R = {}, AFFIX = {}, WEATHER = [], BAITS = [], BOSSES = [], BMAP = {};
const PRICE_MULT = 1.3;
const WEATHER_ROTATE_MS = 20 * 60 * 1000;

async function loadData() {
  const [fish, rods, zones, weather, bait, rarity, affixes] = await Promise.all(
    ['fish', 'rods', 'zones', 'weather', 'bait', 'rarity', 'affixes'].map(n =>
      fetch(`data/${n}.json`).then(r => r.json()))
  );
  D = { fish };
  ZONES = zones.zones; ZMAP = Object.fromEntries(ZONES.map(z => [z.id, z]));
  RODS = rods.rods; RMAP = Object.fromEntries(RODS.map(r => [r.id, r]));
  RARITY = rarity.rarities; RMAP_R = Object.fromEntries(RARITY.map(r => [r.id, r]));
  AFFIX = affixes;
  WEATHER = weather;
  BAITS = bait.baits;
  BOSSES = fish.bosses || []; BMAP = Object.fromEntries(BOSSES.map(b => [b.id, b]));
  D.escape = fish.escape || {};
  D.bossFight = fish.bossFight || {};
}

/* ════════════════ 存档 ════════════════ */
const SAVE_KEY = 'whale-fishing-v1';
const ZONE_IDS = ['shallow', 'mid', 'deep', 'abyss', 'glacier', 'ancient'];

function freshState() {
  return {
    coins: 300, rod: 'wood', dur: 20, durMax: 20,
    warehouse: [],
    codex: Object.fromEntries([...ZONE_IDS, 'special'].map(z => [z, []])),
    seen: {},
    bossesKilled: [],
    baitId: null, baitLeft: 0,
    pity: { legendary: 0, boss: 0 },
    stats: { casts: 0, catches: 0, earned: 0, best: 0 },
    autoReel: false,
    bossDaily: { date: '', counts: {} },
    leviathanDefeated: false,
    history: [],
    player: '渔夫',
  };
}
let S = freshState();

function save() {
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(S)); } catch (e) {}
}
function load() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return;
    const o = JSON.parse(raw);
    S = Object.assign(freshState(), o);
    S.codex = Object.assign(freshState().codex, o.codex || {});
    S.pity = Object.assign({ legendary: 0, boss: 0 }, o.pity || {});
    S.stats = Object.assign({ casts: 0, catches: 0, earned: 0, best: 0 }, o.stats || {});
    if (!Array.isArray(S.history)) S.history = [];
  } catch (e) { console.warn('存档损坏', e); }
}

/* ════════════════ 工具 ════════════════ */
const rnd = (a, b) => a + Math.random() * (b - a);
const rint = (a, b) => Math.floor(rnd(a, b + 1));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fmt = n => Math.round(n).toLocaleString('zh-CN');

function pickWeighted(items, wf) {
  const total = items.reduce((s, it) => s + wf(it), 0);
  let r = Math.random() * total;
  for (const it of items) { r -= wf(it); if (r <= 0) return it; }
  return items[items.length - 1];
}

function dayKey(ts = Date.now()) {
  return new Date(ts + 8 * 3600e3).toISOString().slice(0, 10);
}
function hourLocal(ts = Date.now()) {
  return new Date(ts + 8 * 3600e3).getUTCHours();
}
function isNight() {
  const h = hourLocal(), m = new Date(Date.now() + 8 * 3600e3).getUTCMinutes();
  const t = h * 60 + m;
  return t >= 17 * 60 + 30 || t < 2 * 60 + 30;   // 17:30 - 次日 02:30
}

/* 天气：每 20 分钟轮换一次，由时间片决定 */
function currentWeather() {
  const slot = Math.floor(Date.now() / WEATHER_ROTATE_MS);
  const idx = ((slot % WEATHER.length) + WEATHER.length) % WEATHER.length;
  return WEATHER[idx];
}
const W = id => WEATHER.find(w => w.id === id) || {};

/* ════════════════ 引擎 ════════════════ */
function weatherRareMult(w) { return w.rareMult ?? 1; }
function weatherLegendaryMult(w) { return w.legendaryMult ?? 1; }
function weatherPriceMult(w) { return w.priceMult ?? 1; }
function weatherWeightMult(w) { return w.weightMult ?? 1; }
function weatherAffixBonus(w) { return w.affixBonus ?? 0; }
function weatherEscapeMult(w) { return w.escapeMult ?? 1; }
function weatherDurExtra(w) { return w.durabilityExtra ?? 0; }

function baitMult(zone) {
  if (!S.baitId || S.baitLeft <= 0) return null;
  const b = BAITS.find(x => x.id === S.baitId);
  if (!b) return null;
  const deep = ['abyss', 'glacier', 'ancient'].includes(zone.id) ? (b.deepBonus ?? 1) : 1;
  return { rareMult: b.rareMult * deep, legendaryMult: b.legendaryMult * deep, def: b };
}

function rarityWeights(zone, w) {
  const out = {};
  RARITY.forEach(r => out[r.id] = r.chooseWeight || 1);
  const rareMult = weatherRareMult(w) * ((hourLocal() >= 20 && hourLocal() < 21) ? 2 : 1);
  out.rare *= rareMult;
  out.legendary *= rareMult * weatherLegendaryMult(w);
  const b = baitMult(zone);
  if (b) { out.rare *= b.rareMult; out.legendary *= b.legendaryMult; }
  return out;
}

function pickSpecies(zone, w) {
  const isN = isNight();
  const hotspring = zone.id === 'glacier' && w.hotspring === true && Math.random() < 0.65;
  const fz = hotspring ? 'ancient' : zone.id;
  const all = D.fish.species.filter(s => s.zone === fz);
  const condOk = s => {
    if (s.night && !isN) return false;
    if (s.condition === 'bossLess') return S.bossesKilled.length < 3;
    if (s.condition === 'allBosses') return S.bossesKilled.length >= 3;
    return true;
  };
  const specials = all.filter(s => s.special && condOk(s));
  if (specials.length && Math.random() < 0.02) return pickWeighted(specials, () => 1);
  const pool = all.filter(s => !s.special && condOk(s));
  if (!pool.length) return { id: 'unknown', name: '无名鱼', rarity: 'common' };

  const rw = rarityWeights(zone, w);
  let rarity = pickWeighted(RARITY.map(r => r.id), r => rw[r] || 0);
  const threshold = S.rod === 'diamond' ? 150 : S.rod === 'obsidian' ? 100 : 300;
  if (S.pity.legendary + 1 >= threshold) rarity = 'legendary';
  const bucket = pool.filter(s => s.rarity === rarity);
  if (!bucket.length) return pickWeighted(pool, s => RMAP_R[s.rarity]?.chooseWeight || 1);
  return pickWeighted(bucket, () => 1);
}

function rollAffixes(w) {
  const r = Math.random();
  let count = (r < 0.4 ? 1 : r < 0.75 ? 2 : 3) + weatherAffixBonus(w);
  count = clamp(count, 0, 4);
  const pre = [...AFFIX.prefixes], suf = [...AFFIX.suffixes], out = [];
  const nPre = Math.ceil(count / 2);
  for (let i = 0; i < nPre && pre.length; i++) {
    const a = pickWeighted(pre, x => x.weight);
    pre.splice(pre.indexOf(a), 1); out.push({ ...a, kind: 'prefix' });
  }
  while (out.length < count && suf.length) {
    const a = pickWeighted(suf, x => x.weight);
    suf.splice(suf.indexOf(a), 1); out.push({ ...a, kind: 'suffix' });
  }
  return out;
}

function priceFish(sp, rarity, weight, zone, affixes, w) {
  let weightMult = 1, priceMult = 1, extraCoins = 0, codexBonus = 0, codexMult = 1;
  const nightNow = isNight();
  for (const a of affixes) {
    if (a.weightMult) weightMult *= a.weightMult;
    if (a.priceMult) priceMult *= a.priceMult;
    if (a.extraCoins) extraCoins += a.extraCoins;
    if (a.codexBonus) codexBonus += a.codexBonus;
    if (a.nightPriceMult && nightNow) priceMult *= a.nightPriceMult;
    if (a.codexMult) codexMult *= a.codexMult;
  }
  const ww = Math.max(0.1, +(weight * weightMult * weatherWeightMult(w)).toFixed(1));
  const baseSell = RMAP_R[rarity].basePrice;
  let price = Math.round(baseSell * (0.7 + ww / 10) * zone.priceMultiplier * priceMult);
  price += extraCoins;
  price = Math.round(price * weatherPriceMult(w) * PRICE_MULT);
  return { weight: ww, price, baseSell, codexBonus, codexMult, priceMult, extraCoins };
}

function rollEscape(sp, w) {
  const esc = D.escape;
  let base = null;
  if (sp.boss) base = esc.boss ?? 0.25;
  else if (sp.rarity === 'legendary') base = esc.legendary ?? 0.12;
  else if (sp.special) base = esc.special ?? 0.15;
  else if (sp.dlc) base = esc.dlc ?? 0.18;
  if (base === null) return null;
  const chance = Math.min(1, Math.max(esc.minChance ?? 0.03, base) * weatherEscapeMult(w));
  if (Math.random() >= chance) return null;
  return { chance, rodBreak: Math.random() < (esc.rodBreak ?? 0.25) };
}

function rollRodDrop(zone) {
  const cands = RODS.filter(r => r.dropChance && (r.dropZones || []).includes(zone.id));
  if (!cands.length) return null;
  const total = cands.reduce((s, r) => s + r.dropChance, 0);
  if (Math.random() >= total) return null;
  let roll = Math.random() * total, chosen = cands[cands.length - 1];
  for (const r of cands) { roll -= r.dropChance; if (roll <= 0) { chosen = r; break; } }
  const max = chosen.durability;
  const dur = Math.max(1, Math.round(max * rnd(0.25, 0.9)));
  return { rodId: chosen.id, name: chosen.name, dur, durMax: max };
}

const CHEST_CHANCE = { shallow: 0.0975, mid: 0.1125, deep: 0.1275, abyss: 0.135, glacier: 0.13875, ancient: 0.1425 };
function rollChest(zone) {
  if (Math.random() >= (CHEST_CHANCE[zone.id] ?? 0.12)) return null;
  return { zone: zone.id, name: `${zone.name}宝箱`, price: zone.chestPrice || 200 };
}

/* 耐久 */
function rodDangerAt() { return RMAP[S.rod]?.dangerAt ?? 7; }
function durabilityText() {
  if (S.rod === 'broken') return '鱼竿已断';
  const r = RMAP[S.rod];
  return `${r ? r.name : '鱼竿'} ${Math.max(0, S.dur)}/${S.durMax}`;
}
const PULL_BREAK_CHANCE = 0.45;

function applyDurability(w, forcedToOne) {
  const loss = 1 + weatherDurExtra(w);
  if (S.rod === 'broken') { S.dur = Math.max(0, S.dur - loss); return; }
  if (!RMAP[S.rod]) return;
  if (forcedToOne) S.dur = Math.min(S.dur, 1);
  else S.dur = Math.max(0, S.dur - loss);
  if (S.dur > 0) return;

  S.dur = 0;
  const brokenName = RMAP[S.rod]?.name || '鱼竿';
  const idx = S.warehouse.findIndex(it => it.rodId !== S.rod && (it.dur || 0) > 0);
  if (idx >= 0) {
    const n = S.warehouse.splice(idx, 1)[0];
    S.rod = n.rodId; S.dur = n.dur; S.durMax = n.durMax;
    toast(`${brokenName}断了，已换上仓库里的${RMAP[n.rodId].name}`);
  } else {
    const cheapest = Math.min(...['wood', 'iron', 'gold', 'diamond', 'obsidian'].map(id => RMAP[id].price));
    if (S.coins >= cheapest) {
      S.rod = 'broken'; S.dur = 0; S.durMax = 0;
      toast(`${brokenName}断了！去商店买一根新的吧（最便宜 ${cheapest} ₽）`);
    } else {
      S.rod = 'wood'; S.dur = 7; S.durMax = 14;
      toast(`${brokenName}断了，先给你一根备用木竿（7/14）`);
    }
  }
}

/* ════════════════ 图鉴 ════════════════ */
function zoneTotal(zoneId) {
  return D.fish.species.filter(s => s.zone === zoneId && !s.special).length;
}
function codexAdd(sp, zoneId) {
  const book = sp.special ? 'special' : zoneId;
  if (!S.codex[book]) S.codex[book] = [];
  if (!S.codex[book].includes(sp.id)) { S.codex[book].push(sp.id); return true; }
  return false;
}
function codexCount(zoneId) { return (S.codex[zoneId] || []).length; }

/* ════════════════ 抛竿流程 ════════════════ */
const BITE_WINDOW = { common: 1.45, uncommon: 1.25, rare: 1.05, legendary: 0.8, special: 0.9 };
let cast = null;   // {phase:'wait'|'bite', outcome, t0, timer, window}

function currentZone() {
  const r = RMAP[S.rod];
  if (!r) return ZMAP.shallow;
  return ZMAP[r.zone] || ZMAP.shallow;
}

function canCast() {
  if (S.rod === 'broken') { toast('鱼竿断了，先去商店买一根'); return false; }
  return true;
}

function startCast() {
  if (cast) return;
  if (!canCast()) return;
  const w = currentWeather();
  const zone = currentZone();
  const out = { type: 'fish', zone, w, species: null, rarity: null, escape: null, chest: null, rodDrop: null, boss: null };

  const rodDrop = rollRodDrop(zone);
  if (rodDrop) { out.type = 'rod'; out.rodDrop = rodDrop; }
  else {
    const chest = rollChest(zone);
    if (chest) { out.type = 'chest'; out.chest = chest; }
    else {
      const sp = pickSpecies(zone, w);
      out.species = sp;
      out.rarity = sp.rarity;
      const esc = rollEscape(sp, w);
      if (esc) { out.type = 'escape'; out.escape = esc; }
      else {
        const boss = maybeBoss(zone, sp.rarity);
        if (boss) { out.type = 'boss'; out.boss = boss; }
      }
    }
  }

  // 抽卡耗时：越稀有等得越久（给玩家暗示）
  const rareIdx = ['common', 'uncommon', 'rare', 'legendary'].indexOf(out.rarity || 'common');
  const wait = 700 + rareIdx * 260 + rnd(0, 420);

  cast = { phase: 'wait', out, started: Date.now() };
  uiCastState('wait');
  ripple();
  cast.timer = setTimeout(() => beginBite(out), wait);
}

function beginBite(out) {
  if (!cast) return;
  cast.phase = 'bite';
  cast.biteAt = Date.now();
  cast.window = BITE_WINDOW[out.rarity || 'common'] * 1000;
  bobberDip();
  biteFlash();
  sfx('bite');
  uiCastState('bite');
  if (S.autoReel) { cast.timer = setTimeout(() => resolveCast(true), Math.min(260, cast.window * 0.4)); }
}

function resolveCast(hit) {
  if (!cast || cast.phase !== 'bite') return;
  clearTimeout(cast.timer);
  const out = cast.out;
  const c = cast; cast = null;
  uiCastState('idle');
  sfx(hit ? 'catch' : 'miss');

  if (!hit) {
    applyDurability(out.w, false);
    showFail(out);
    updateHud(); save();
    return;
  }
  finishOutcome(out);
}

function pushRecord(rec) {
  S.history.unshift(Object.assign({ t: Date.now() }, rec));
  if (S.history.length > 20) S.history.length = 20;
}
function timeLabel(ts) {
  const d = new Date(ts + 8 * 3600e3);
  return d.toISOString().slice(11, 16);
}
function finishOutcome(out) {
  const zone = out.zone, w = out.w;

  if (out.type === 'rod') {
    const rd = out.rodDrop;
    S.warehouse.push({ rodId: rd.rodId, dur: rd.dur, durMax: rd.durMax });
    pushRecord({ kind: 'rod', name: rd.name, sub: rd.dur + '/' + rd.durMax, price: 0, rarity: 'common' });
    applyDurability(w, false);
    showSimple(rd.name, `钓上一根【${rd.name}】<br>耐久 ${rd.dur}/${rd.durMax} · 已放进仓库`, '好');
    updateHud(); save(); return;
  }

  if (out.type === 'chest') {
    applyDurability(w, false);
    const c = out.chest;
    dialog(`${c.name}`, `${c.name} · 卖价 ${fmt(c.price)} ₽<br>里面可能是稀有鱼，也可能是……别的东西。`,
      [{ t: '打开', act: () => { closeDialog(); openChest(c); } },
       { t: '直接卖掉', act: () => { S.coins += c.price; closeDialog(); toast(`+${fmt(c.price)} ₽`); updateHud(); save(); } }]);
    updateHud(); save(); return;
  }

  if (out.type === 'escape') {
    applyDurability(w, out.escape.rodBreak);
    const sp = out.species;
    showFail({ species: sp, rarity: out.rarity, reason: 'escaped' });
    updateHud(); save(); return;
  }

  if (out.type === 'boss') {
    applyDurability(w, false);
    startBossFight(out.boss);
    updateHud(); save(); return;
  }

  // 普通鱼
  const sp = out.species;
  const rarity = out.rarity;
  const [lo, hi] = RMAP_R[rarity].weightRange;
  const affixes = rollAffixes(w);
  const r = priceFish(sp, rarity, rnd(lo, hi), zone, affixes, w);

  S.coins += r.price;
  S.stats.catches++; S.stats.casts++;
  S.stats.earned += r.price;
  S.stats.best = Math.max(S.stats.best, r.price);
  S.pity.legendary = rarity === 'legendary' ? 0 : S.pity.legendary + 1;

  // 图鉴首亮奖励
  const isNew = codexAdd(sp, zone.id);
  let codexText = '';
  if (isNew) {
    const bonus = Math.round(((sp.special ? r.baseSell * 3 : r.baseSell) + r.codexBonus * 20) * r.codexMult);
    S.coins += bonus;
    codexText = `图鉴新收录 +${fmt(bonus)} ₽`;
  } else if (r.codexBonus > 0) {
    const bonus = r.codexBonus * 20;
    S.coins += bonus;
    codexText = `重复捕获 +${fmt(bonus)} ₽`;
  }
  S.seen[sp.id] = { n: (S.seen[sp.id]?.n || 0) + 1, maxW: Math.max(S.seen[sp.id]?.maxW || 0, r.weight) };
  pushRecord({ kind: 'fish', name: sp.name, rarity, weight: r.weight, price: r.price, zone: zone.id });

  applyDurability(w, false);
  consumeBait();
  showCatch(sp, rarity, r, affixes, zone, codexText);
  updateHud(); save();
}

function consumeBait() {
  if (!S.baitId || S.baitLeft <= 0) return;
  S.baitLeft--;
  if (S.baitLeft <= 0) { S.baitId = null; S.baitLeft = 0; }
}

/* BOSS 拦截 */
function maybeBoss(zone, rarity) {
  if (rarity !== 'legendary') return null;
  if (!['abyss', 'ancient'].includes(zone.id)) return null;
  const force = S.pity.boss >= (D.bossFight.pity || 40);
  if (!force && Math.random() >= (D.bossFight.triggerChance || 0.1)) return null;
  const daily = ensureBossDaily();
  const limit = D.bossFight.dailyLimitPerBoss || 1;
  const pool = BOSSES.filter(b => !b.finalBoss && (daily.counts[b.id] || 0) < limit);
  if (!pool.length) return null;
  const boss = pool[rint(0, pool.length - 1)];
  daily.counts[boss.id] = (daily.counts[boss.id] || 0) + 1;
  S.pity.boss = 0;
  return boss;
}
function ensureBossDaily() {
  const d = dayKey();
  if (S.bossDaily.date !== d) S.bossDaily = { date: d, counts: {} };
  return S.bossDaily;
}

/* ════════════════ 宝箱 ════════════════ */
function openChest(c) {
  const zone = ZMAP[c.zone] || ZMAP.shallow;
  const w = currentWeather();
  // 15% 开 BOSS
  if (!bossActive && Math.random() < 0.15) {
    const daily = ensureBossDaily();
    const pool = BOSSES.filter(b => !b.finalBoss && (daily.counts[b.id] || 0) < 1);
    if (pool.length) {
      const boss = pool[rint(0, pool.length - 1)];
      daily.counts[boss.id] = 1;
      toast('箱盖一掀，里面没有鱼——');
      startBossFight(boss, true);
      return;
    }
  }
  const weights = zone.chestRarityWeights || { rare: 70, legendary: 30 };
  const rarity = pickWeighted(['rare', 'legendary'], t => weights[t] || 0);
  const isN = isNight();
  let pool = D.fish.species.filter(s => s.zone === zone.id && !s.special && s.rarity === rarity && (!s.night || isN));
  if (!pool.length) pool = D.fish.species.filter(s => s.zone === zone.id && !s.special && (!s.night || isN));
  const sp = pool.length ? pickWeighted(pool, () => 1) : { id: 'unknown', name: '神秘鱼', rarity: 'rare' };
  const affixes = rollAffixes(w);
  const [lo, hi] = RMAP_R[rarity].weightRange;
  const r = priceFish(sp, rarity, rnd(lo, hi), zone, affixes, w);

  // 深海利维坦 → 精英战
  if (sp.id === 'leviathan') {
    startEliteFight(sp, rarity, r, zone, affixes, c);
    return;
  }

  S.coins += r.price;
  S.stats.catches++; S.stats.earned += r.price;
  const isNew = codexAdd(sp, zone.id);
  if (isNew) S.coins += r.baseSell;
  pushRecord({ kind: 'chest', name: sp.name, rarity, weight: r.weight, price: r.price, zone: zone.id });
  dialog(`${c.name} · 开`,
    `<b style="color:${rarityColor(rarity)}">${RMAP_R[rarity].name} · ${sp.name}</b><br>` +
    `${r.weight} 斤 · ${affixes.map(a => a.name).join(' / ') || '无词条'}<br>` +
    `+${fmt(r.price)} ₽${isNew ? ' · 图鉴新收录' : ''}`, [{ t: '收下', act: closeDialog }]);
  updateHud(); save();
}

/* ════════════════ BOSS 战 ════════════════ */
let bossActive = null;

function startBossFight(boss, fromChest) {
  bossActive = {
    bossId: boss.id, name: boss.name, hp: boss.hp, maxHp: boss.hp,
    zone: boss.zone, round: 1, rounds: boss.finalBoss ? (boss.rounds || 4) : (D.bossFight.rounds || 3),
    charge: false, chargeCount: 0, exposed: false, tangled: false, enraged: false,
    prevAct: null, log: [], fromChest: !!fromChest,
  };
  renderBoss();
  document.getElementById('bossModal').classList.add('show');
  sfx('boss');
}

function bossAction(act) {
  const f = bossActive;
  if (!f) return;
  const boss = BMAP[f.bossId] || {};
  const mech = boss.mechanic || 'plain';

  if (act === '跑') {
    appendBossLog(`你主动脱身，它潜入深海跑了`);
    applyDurability(currentWeather(), false);
    endBoss(false);
    return;
  }
  // 低耐久拉断
  if (S.rod !== 'broken' && S.dur <= rodDangerAt() && Math.random() < PULL_BREAK_CHANCE) {
    appendBossLog('<span style="color:#ff8a7a">耐久太低，鱼竿被拉断！它趁机跑了</span>');
    S.dur = 0;
    endBoss(false);
    return;
  }

  const isArmor = mech === 'armored' && f.round >= (boss.armoredRound || 3);
  const notes = [];
  const rodBonus = { wood: 0, wood3: 0, iron: 8, gold: 16, diamond: 26, obsidian: 36, netherite: 46 }[S.rod] || 0;
  const mult = act === '拉' ? 1.5 : act === '稳' ? 1 : 0.5;
  let dmg = Math.round((12 + rodBonus + rint(0, 10)) * mult);
  let chargeUsed = false, exposedUsed = false;

  if (act === '放') { f.charge = true; f.chargeCount++; }
  if (act === '稳' && mech === 'leviathan') { f.exposed = true; notes.push('撬开鳞甲'); }
  if (act === '拉' && f.charge) { dmg *= 2; f.charge = false; chargeUsed = true; }
  else if (act === '拉' && f.exposed) { dmg *= 2; f.exposed = false; exposedUsed = true; notes.push('鳞甲破绽，伤害翻倍'); }
  if (mech === 'tangle' && act === '拉' && f.tangled) { dmg = Math.round(dmg * (boss.tangleDamageMult ?? 0.4)); notes.push('被缠绕，伤害被压'); }
  if (mech === 'armored' && isArmor && act === '拉' && !chargeUsed) { dmg = Math.round(dmg * (boss.armorDamageMult ?? 0.5)); notes.push('龙鳞硬化，伤害减半'); }
  if (mech === 'leviathan' && act === '拉' && !chargeUsed && !exposedUsed) { dmg = Math.round(dmg * (boss.leviathanArmorMult ?? 0.5)); notes.push('鳞甲弹开'); }
  if (mech === 'enrage' && act !== '拉') { dmg = Math.round(dmg * (boss.slowActionDamageMult ?? 0.6)); notes.push('皮糙，伤害被压'); }
  if (mech === 'tangle' && act === '稳' && f.tangled) { dmg += (boss.tangleBreakBonus ?? 0); notes.push('挣脱反打'); }
  if (mech === 'leviathan' && f.prevAct === act) { dmg = Math.round(dmg * 0.5); notes.push('重复动作，BOSS 适应'); }

  f.hp = Math.max(0, f.hp - dmg);
  if (mech === 'leviathan' && act === '放' && f.chargeCount > 1 && f.hp > 0) {
    const before = f.hp;
    f.hp = Math.min(f.maxHp, f.hp + 30);
    if (f.hp > before) notes.push(`多余蓄力，BOSS 回血 ${f.hp - before}`);
  }
  f.prevAct = act;
  if (mech === 'enrage' && !f.enraged && f.hp > 0 && f.hp <= f.maxHp * (boss.enrageThreshold ?? 0.5)) {
    f.enraged = true; notes.push('进入嗜血狂暴');
  }

  if (f.hp <= 0) {
    let price = boss.materialPrice || 2000;
    if (!boss.finalBoss) {
      const af = rollAffixes(currentWeather());
      let pm = 1, ex = 0;
      af.forEach(a => { if (a.priceMult) pm *= a.priceMult; if (a.extraCoins) ex += a.extraCoins; });
      price = Math.round(price * pm) + ex;
    }
    S.coins += price; S.stats.earned += price;
    pushRecord({ kind: 'boss', name: boss.name, rarity: 'legendary', weight: 0, price });
    if (boss.finalBoss) { S.leviathanDefeated = true; }
    else if (!S.bossesKilled.includes(boss.id)) S.bossesKilled.push(boss.id);
    appendBossLog(`<b style="color:#ffd98a">击杀 ${boss.name}！</b>素材 ${boss.material} ×1 → +${fmt(price)} ₽`);
    endBoss(true, boss);
    return;
  }

  if (mech === 'tangle' && act === '稳') f.tangled = false;
  let baseCounter = rint(boss.counterMin ?? 1, boss.counterMax ?? 2);
  if (act === '稳' && !(mech === 'enrage' && f.enraged)) baseCounter = Math.max(1, baseCounter - 1);
  if (mech === 'tangle' && act === '拉' && f.tangled) baseCounter += boss.tangleCounterPenalty ?? 2;
  if (mech === 'enrage' && f.enraged) baseCounter += boss.enrageCounterBonus ?? 2;
  if (mech === 'armored' && isArmor) baseCounter += boss.armorCounterBonus ?? 2;
  if (mech === 'leviathan' && f.round > 1) baseCounter += (f.round - 1) * (boss.counterEscalation ?? 1);
  const counter = Math.max(1, Math.round(baseCounter * (D.bossFight.counterMultiplier || 1)));

  for (let i = 0; i < counter; i++) applyDurability(currentWeather(), false);
  if (S.rod === 'broken') { appendBossLog('鱼竿断了！它趁机跑了'); endBoss(false); return; }

  if (mech === 'tangle' && act !== '稳') f.tangled = true;
  f.round++;
  appendBossLog(`第 ${Math.min(f.round, f.rounds)} 回合 · ${act}${chargeUsed ? '（蓄力爆发）' : ''} → 造成 ${dmg} 伤害，反击耐久 -${counter}${notes.length ? ` · ${notes.join('、')}` : ''}`);
  if (f.round > f.rounds) {
    appendBossLog('<span style="color:#ff8a7a">回合打空，它挣脱跑了</span>');
    endBoss(false); return;
  }
  renderBoss();
  updateHud(); save();
}

function endBoss(win, boss) {
  bossActive = null;
  document.getElementById('bossModal').classList.remove('show');
  if (win && boss?.finalBoss) {
    dialog('终极击杀', `远古深渊利维坦沉回海沟。<br>三只 BOSS 全部通关。`, [{ t: '好', act: closeDialog }]);
  }
  updateHud(); save();
}

/* 精英战（深海利维坦） */
let eliteActive = null;
function startEliteFight(sp, rarity, r, zone, affixes, chest) {
  eliteActive = { hp: 110, maxHp: 110, round: 1, rounds: 2, charge: false, reward: { sp, rarity, r, zone, affixes, chest } };
  dialog('精英遭遇',
    `箱子里那条<b style="color:#c79bff">深海利维坦</b>没死，咬钩了！<br>HP 110 · 2 回合内解决<br><span style="color:#8aa2b8">稳 不受伤 · 放 下回合拉翻倍</span>`,
    [{ t: '拉', act: () => eliteAct('拉') }, { t: '稳', act: () => eliteAct('稳') },
     { t: '放', act: () => eliteAct('放') }, { t: '跑', act: () => { eliteActive = null; closeDialog(); toast('你放走了它，这箱白开'); } }]);
}

function eliteAct(act) {
  const f = eliteActive;
  if (!f) return;
  const mult = act === '拉' ? 1.5 : act === '稳' ? 1 : 0.5;
  let dmg = Math.round(rnd(12, 22) * mult * (act === '拉' && f.charge ? 2 : 1));
  if (act === '放') f.charge = true;
  f.hp = Math.max(0, f.hp - dmg);
  let counter = 0;
  if (f.hp > 0 && act !== '稳') counter = 1;
  for (let i = 0; i < counter; i++) applyDurability(currentWeather(), false);
  f.round++;
  if (f.hp <= 0) {
    const { sp, rarity, r, zone, affixes, chest } = f.reward;
    S.coins += r.price; S.stats.earned += r.price; S.stats.catches++;
    if (codexAdd(sp, zone.id)) S.coins += r.baseSell;
    pushRecord({ kind: 'elite', name: sp.name, rarity, weight: r.weight, price: r.price, zone: zone.id });
    eliteActive = null;
    dialog('击杀深海利维坦', `造成 ${dmg} 伤害，它沉下去了。<br>${RMAP_R[rarity].name} · ${sp.name} ${r.weight} 斤 → +${fmt(r.price)} ₽`, [{ t: '收下', act: closeDialog }]);
    updateHud(); save(); return;
  }
  if (f.round > f.rounds) {
    eliteActive = null;
    dialog('它跑了', '两回合没打空血量，深海利维坦甩尾逃了，这箱什么都拿不到。', [{ t: '唉', act: closeDialog }]);
    updateHud(); save(); return;
  }
  closeDialog();
  dialog('精英遭遇 · 第 2 回合',
    `造成 ${dmg} 伤害，它还剩 <b>${f.hp}</b> HP${counter ? '，甩尾反击耐久 -1' : '，稳稳压住'}`,
    [{ t: '拉', act: () => { closeDialog(); eliteAct('拉'); } },
     { t: '稳', act: () => { closeDialog(); eliteAct('稳'); } },
     { t: '放', act: () => { closeDialog(); eliteAct('放'); } }]);
  updateHud(); save();
}

/* ════════════════ 赌场（三回合轮盘） ════════════════ */
function openCasino() {
  dialog('深渊赌场 · 轮盘',
    `押注后连转 3 回合：45% 赚 / 45% 亏 / 10% 保本。<br>随时收手，离场税 15% / 10% / 5%（按回合数）。`,
    [{ t: '押 500', act: () => casinoStart(500) }, { t: '押 2000', act: () => casinoStart(2000) }]);
}
let casino = null;
function casinoStart(bet) {
  if (S.coins < bet) { toast('卢布不够'); return; }
  S.coins -= bet;
  casino = { bet, pot: bet, round: 0, hist: [] };
  casinoRound();
}
function casinoRound() {
  const c = casino;
  const r = Math.random();
  let mult = r < 0.45 ? 1.9 : r < 0.9 ? 0.1 : 1;
  c.pot = Math.round(c.pot * mult);
  c.round++;
  c.hist.push(`${c.round}：${mult > 1.5 ? '大赚' : mult < 1 ? '亏' : '保本'} → ${fmt(c.pot)} ₽`);
  const tax = [0.15, 0.10, 0.05][Math.min(2, c.round - 1)];
  const label = `第 ${c.round} 回合结束 · 当前 ${fmt(c.pot)} ₽<br>` +
    `<span style="color:#8aa2b8">${c.hist.join('<br>')}</span><br>` +
    `现在收手可拿 ${fmt(Math.round(c.pot * (1 - tax)))} ₽（税 ${(tax * 100).toFixed(0)}%）`;
  const acts = [];
  if (c.round < 3) acts.push({ t: '继续', act: () => casinoRound() });
  acts.push({ t: '收手', act: () => {
    const gain = Math.round(c.pot * (1 - tax));
    S.coins += gain;
    casino = null; closeDialog();
    toast(`离场 +${fmt(gain)} ₽`);
    updateHud(); save();
  }});
  closeDialog();
  dialog('深渊赌场', label, acts);
}

/* ════════════════ UI：场景 ════════════════ */
const $ = id => document.getElementById(id);
const canvas = $('sea');
const ctx = canvas.getContext('2d');
let seaT = 0, bubbles = [];
function resizeCanvas() {
  const r = canvas.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = r.width * dpr; canvas.height = r.height * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  bubbles = Array.from({ length: 26 }, () => ({
    x: Math.random() * r.width, y: Math.random() * r.height,
    r: rnd(1, 3.2), s: rnd(6, 22), o: rnd(.08, .3)
  }));
}
function drawSea() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  seaT += 0.016;
  ctx.clearRect(0, 0, w, h);

  // 水面线
  const surf = h * 0.52;
  const g = ctx.createLinearGradient(0, surf - 40, 0, h);
  g.addColorStop(0, 'rgba(46,150,200,.42)');
  g.addColorStop(1, 'rgba(3,14,26,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, surf - 40, w, h - surf + 40);

  // 波纹线
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.strokeStyle = `rgba(140,220,255,${0.16 - i * 0.045})`;
    ctx.lineWidth = 1;
    const y0 = surf + i * 26;
    for (let x = 0; x <= w; x += 6) {
      const y = y0 + Math.sin(x * 0.012 + seaT * 0.9 + i * 1.3) * (7 - i * 1.6);
      x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // 气泡
  for (const b of bubbles) {
    b.y -= b.s * 0.016;
    if (b.y < -10) { b.y = h + rnd(0, 60); b.x = Math.random() * w; }
    ctx.beginPath();
    ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(160,225,255,${b.o})`;
    ctx.fill();
  }
  requestAnimationFrame(drawSea);
}

function ripple() {
  const el = $('ripple');
  el.classList.remove('go'); void el.offsetWidth; el.classList.add('go');
}
function bobberDip() {
  const el = $('bobber');
  el.classList.add('on');
  el.classList.remove('dip'); void el.offsetWidth; el.classList.add('dip');
}
function biteFlash() {
  const el = $('biteFlash');
  el.classList.remove('go'); void el.offsetWidth; el.classList.add('go');
}

function uiCastState(mode) {
  const btn = $('reelBtn'), txt = btn.querySelector('.reel-text'), icon = btn.querySelector('.reel-icon');
  const bob = $('bobber'), hint = $('castHint');
  if (mode === 'idle') {
    btn.classList.remove('bite');
    txt.textContent = '抛竿'; icon.textContent = '🎣';
    bob.classList.remove('on');
    hint.classList.remove('hide');
  } else if (mode === 'wait') {
    btn.classList.remove('bite');
    txt.textContent = '等…'; icon.textContent = '·';
    bob.classList.add('on');
    hint.classList.add('hide');
  } else if (mode === 'bite') {
    btn.classList.add('bite');
    txt.textContent = '收杆！'; icon.textContent = '❗';
    if (navigator.vibrate) navigator.vibrate(30);
  }
}

/* 音效（WebAudio 合成） */
let actx = null;
function sfx(kind) {
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    const t = actx.currentTime;
    const o = actx.createOscillator(), g = actx.createGain();
    o.connect(g); g.connect(actx.destination);
    if (kind === 'bite') { o.type = 'sine'; o.frequency.setValueAtTime(880, t); o.frequency.exponentialRampToValueAtTime(1320, t + .08); g.gain.setValueAtTime(.12, t); g.gain.exponentialRampToValueAtTime(.001, t + .25); o.start(t); o.stop(t + .26); }
    else if (kind === 'catch') { o.type = 'triangle'; o.frequency.setValueAtTime(660, t); o.frequency.exponentialRampToValueAtTime(990, t + .12); g.gain.setValueAtTime(.1, t); g.gain.exponentialRampToValueAtTime(.001, t + .3); o.start(t); o.stop(t + .3); }
    else if (kind === 'miss') { o.type = 'sawtooth'; o.frequency.setValueAtTime(220, t); o.frequency.exponentialRampToValueAtTime(110, t + .2); g.gain.setValueAtTime(.07, t); g.gain.exponentialRampToValueAtTime(.001, t + .25); o.start(t); o.stop(t + .25); }
    else if (kind === 'boss') { o.type = 'square'; o.frequency.setValueAtTime(90, t); o.frequency.exponentialRampToValueAtTime(60, t + .5); g.gain.setValueAtTime(.12, t); g.gain.exponentialRampToValueAtTime(.001, t + .6); o.start(t); o.stop(t + .6); }
  } catch (e) {}
}

/* ════════════════ UI：HUD ════════════════ */
function updateHud() {
  const w = currentWeather();
  $('coins').textContent = fmt(S.coins);
  $('weatherChip').textContent = `${w.name} · ${w.short}`;
  $('rodChip').textContent = durabilityText();
  const z = currentZone();
  $('depthChip').textContent = `${z.name} ${z.depth}`;
  $('nightChip').classList.toggle('hide', !isNight());
}

/* ════════════════ UI：鱼卡 ════════════════ */
const RCOLOR = { common: 'var(--common)', uncommon: 'var(--uncommon)', rare: 'var(--rare)', legendary: 'var(--legendary)' };
function rarityColor(r) { return RCOLOR[r] || 'var(--common)'; }

function showCatch(sp, rarity, r, affixes, zone, codexText) {
  const m = $('cardModal');
  $('catchCard').style.setProperty('--rc', RCOLOR[rarity]);
  $('catchCard').style.setProperty('--glow', glowFor(rarity));
  $('cardRarity').textContent = RMAP_R[rarity].name;
  $('cardZone').textContent = `${zone.name}`;
  $('cardName').textContent = (sp.special ? '✦ ' : '') + sp.name;
  $('cardWeight').textContent = r.weight.toFixed(1);
  $('cardAffixes').innerHTML = affixes.map(a => `<span class="affix">${a.name}</span>`).join('') || '<span class="affix" style="opacity:.4">无词条</span>';
  $('cardPrice').textContent = fmt(r.price);
  $('cardCodex').innerHTML = codexText ? `<span style="color:#69d99a">${codexText}</span>` : '';
  m.classList.add('show');
  // 重量滚动
  const target = r.weight;
  $('cardWeight').textContent = target.toFixed(1);
  let t0 = null;
  (function tick(ts) {
    if (t0 === null) t0 = ts;
    const p = Math.min(1, Math.max(0, (ts - t0) / 520));
    $('cardWeight').textContent = (target * (1 - Math.pow(1 - p, 3))).toFixed(1);
    if (p < 1) requestAnimationFrame(tick);
  })(performance.now());
}
function glowFor(rarity) {
  return { common: 'rgba(160,200,230,.22)', uncommon: 'rgba(105,217,154,.28)', rare: 'rgba(90,168,240,.34)', legendary: 'rgba(240,181,60,.4)' }[rarity];
}

function showFail(out) {
  const sp = out.species;
  if (sp) {
    dialog('跑了', `<b>${sp.name}</b> 咬钩了…<br>${out.reason === 'escaped' ? '它挣脱了，什么都没捞到。' : '拉早了/拉晚了，鱼被惊走了。'}`, [{ t: '继续', act: closeDialog }]);
  } else {
    toast('什么都没钓到');
  }
}
function showSimple(title, body, ok) {
  dialog(title, body, [{ t: ok || '好', act: closeDialog }]);
}

/* ════════════════ UI：通用弹窗 ════════════════ */
let dialogActs = [];
function dialog(title, body, acts) {
  $('dialogTitle').textContent = title;
  $('dialogBody').innerHTML = body;
  const wrap = $('dialogActions');
  wrap.innerHTML = '';
  dialogActs = acts || [];
  dialogActs.forEach((a, i) => {
    const b = document.createElement('button');
    b.textContent = a.t;
    b.onclick = a.act;
    wrap.appendChild(b);
  });
  $('dialog').classList.add('show');
}
function closeDialog() { $('dialog').classList.remove('show'); }

let toastTimer = null;
function toast(msg) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.style.cssText = 'position:fixed;left:50%;bottom:22%;transform:translateX(-50%);' +
      'background:rgba(8,24,38,.92);border:1px solid rgba(120,200,240,.25);color:#dff0ff;' +
      'padding:10px 16px;border-radius:10px;font-size:12.5px;z-index:99;pointer-events:none;' +
      'transition:opacity .25s,transform .25s;max-width:80vw;text-align:center;line-height:1.6';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.style.opacity = '1'; el.style.transform = 'translateX(-50%) translateY(0)';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.style.opacity = '0'; el.style.transform = 'translateX(-50%) translateY(6px)'; }, 1600);
}

/* ════════════════ 面板：图鉴 ════════════════ */
function renderCodex() {
  const total = D.fish.species.filter(s => !s.special).length;
  const got = ZONE_IDS.reduce((n, z) => n + codexCount(z), 0);
  let html = `<div class="sec-title">总进度 ${got} / ${total}</div>`;
  for (const zid of ZONE_IDS) {
    const z = ZMAP[zid];
    const list = D.fish.species.filter(s => s.zone === zid && !s.special);
    const owned = new Set(S.codex[zid] || []);
    html += `<div class="codex-zone"><div class="codex-head"><span>${z.name} <small>${z.depth}</small></span><span>${owned.size} / ${list.length}</span></div><div class="codex-grid">`;
    for (const sp of list) {
      const has = owned.has(sp.id);
      const cls = ['cx', has ? 'got' : '', has ? 'r-' + sp.rarity : '', sp.night ? 'night' : ''].join(' ');
      const seen = S.seen[sp.id];
      html += `<div class="${cls}" title="${has ? (seen ? `钓到 ${seen.n} 次 · 最大 ${seen.maxW.toFixed(1)} 斤` : '') : '未发现'}">${has ? sp.name : '？？？'}</div>`;
    }
    html += '</div></div>';
  }
  // BOSS 图鉴
  html += `<div class="sec-title">BOSS</div><div class="codex-grid">`;
  for (const b of BOSSES) {
    const has = b.finalBoss ? S.leviathanDefeated : S.bossesKilled.includes(b.id);
    html += `<div class="cx ${has ? 'got r-legendary' : ''}">${has ? b.name : '？？？'}</div>`;
  }
  html += `</div>`;
  return html;
}

/* ════════════════ 面板：商店 ════════════════ */
function rodUnlocked(r) {
  const u = r.unlock || {};
  if (u.type === 'initial' || u.type === 'craft') return u.type === 'initial';
  if (u.type === 'codex') return codexCount(u.zone) >= (u.need || 4);
  if (u.type === 'boss') return S.bossesKilled.length >= (u.need || 3);
  return true;
}
function rodLockText(r) {
  const u = r.unlock || {};
  if (u.type === 'codex') return `需图鉴 ${ZMAP[u.zone].name} ${u.need} 种（当前 ${codexCount(u.zone)}）`;
  if (u.type === 'boss') return `需击杀 BOSS ${u.need} 只（当前 ${S.bossesKilled.length}）`;
  if (u.type === 'craft') return '只能合成';
  return '';
}

function renderShop() {
  let html = '<div class="sec-title">鱼竿</div>';
  for (const r of RODS) {
    if (r.id === 'broken') continue;
    const isCraftOnly = r.unlock?.type === 'craft';
    const unlocked = rodUnlocked(r);
    const canBuy = unlocked && r.price > 0;
    const owned = S.rod === r.id;
    let stateText = '已解锁';
    if (isCraftOnly) stateText = '只能在仓库里合成';
    else if (!unlocked) stateText = rodLockText(r);
    let action = '';
    if (owned) action = '<span class="price">使用中</span>';
    else if (isCraftOnly) action = '<span class="price" style="color:#8aa2b8">—</span>';
    else action = `<span class="price">${fmt(r.price)} ₽</span>
      <button class="btn ${canBuy ? 'gold' : ''}" data-buyrod="${r.id}" ${canBuy ? '' : 'disabled'}>${canBuy ? '购买' : '未解锁'}</button>`;
    html += `<div class="row"><div><div class="t">${r.name} <small style="color:#8aa2b8">· ${r.depth} · 耐久 ${r.durability}</small></div>
      <div class="s">${stateText}</div></div>
      <div style="display:flex;gap:8px;align-items:center">${action}</div></div>`;
  }

  html += '<div class="sec-title">维修</div>';
  const r = RMAP[S.rod];
  if (S.rod === 'broken') {
    html += `<div class="row"><div class="t">鱼竿已断</div><div class="s">去上面买一根</div></div>`;
  } else if (r) {
    const need = S.durMax - S.dur;
    const cost = need * (r.repairPerPoint || 5);
    html += `<div class="row"><div><div class="t">${r.name} ${S.dur}/${S.durMax}</div><div class="s">${need > 0 ? `修满 ${need} 点 · ${fmt(cost)} ₽（上限会降 30%）` : '已经是满耐久'}</div></div>
      <button class="btn" data-repair="1" ${need > 0 && S.coins >= cost ? '' : 'disabled'}>修满</button></div>`;
    const wh = S.warehouse.filter(x => x.dur > 0);
    if (wh.length) {
      const allCost = wh.reduce((s, it) => s + (it.durMax - it.dur) * (RMAP[it.rodId]?.repairPerPoint || 5), 0);
      html += `<div class="row"><div><div class="t">一键修仓库 ${wh.length} 根</div><div class="s">${fmt(allCost)} ₽</div></div>
        <button class="btn" data-repairall="1" ${allCost > 0 && S.coins >= allCost ? '' : 'disabled'}>全修</button></div>`;
    }
  }

  html += '<div class="sec-title">鱼饵（每杆消耗 1）</div>';
  for (const b of BAITS) {
    const active = S.baitId === b.id;
    html += `<div class="row"><div><div class="t">${b.name} ${active ? `<small style="color:#69d99a">· 剩 ${S.baitLeft}</small>` : ''}</div>
      <div class="s">${b.desc}</div></div>
      <div style="display:flex;gap:8px;align-items:center"><span class="price">${fmt(b.price)} ₽</span>
      ${active ? `<button class="btn ghost" data-baitoff="1">停用</button>` : `<button class="btn" data-baitbuy="${b.id}">买 10 个</button>`}</div></div>`;
  }

  html += `<div class="sec-title">赌场</div>
    <div class="row"><div><div class="t">深渊轮盘</div><div class="s">45% 赚 / 45% 亏 / 10% 保本 · 3 回合</div></div>
    <button class="btn gold" data-casino="1">进去</button></div>`;
  return html;
}

/* ════════════════ 面板：仓库 ════════════════ */
function renderBag() {
  let html = `<div class="sec-title">当前装备</div>
    <div class="row"><div><div class="t">${durabilityText()}</div><div class="s">${currentZone().name} ${currentZone().depth} · 拉断线 ${rodDangerAt()}</div></div></div>`;

  // 最近记录
  html += `<div class="sec-title">最近记录 <small style="color:#8aa2b8">最多 20 条</small></div>`;
  if (!S.history.length) {
    html += `<div class="row"><div class="s">还没有记录，先去抛一杆。</div></div>`;
  } else {
    html += '<div class="hist">';
    for (const h of S.history) {
      const color = h.kind === 'escape' ? '#8aa2b8' : rarityColor(h.rarity || 'common');
      const tag = h.kind === 'boss' ? 'BOSS' : h.kind === 'elite' ? '精英' : h.kind === 'chest' ? '宝箱'
        : h.kind === 'rod' ? '鱼竿' : h.kind === 'escape' ? '跑了' : '';
      const wText = h.weight && h.weight.toFixed ? h.weight.toFixed(1) + ' 斤' : '';
      html += `<div class="hist-row">
        <span class="hist-time">${timeLabel(h.t)}</span>
        <span class="hist-tag">${tag}</span>
        <span class="hist-dot" style="background:${color}"></span>
        <span class="hist-name">${h.name} <small>${wText}</small></span>
        <span class="hist-price">${h.price ? '+' + fmt(h.price) : (h.sub || '')}</span>
      </div>`;
    }
    html += '</div>';
  }

  const wh = S.warehouse;
  html += `<div class="sec-title">鱼竿仓库 ${wh.length}</div>`;
  if (!wh.length) html += `<div class="row"><div class="s">空的。钓鱼有概率钓到鱼竿。</div></div>`;
  wh.forEach((it, i) => {
    const r = RMAP[it.rodId];
    if (!r) return;
    const sell = Math.max(1, Math.round((r.price || 0) * 0.88 * (it.dur / (r.durability || 1))));
    html += `<div class="row"><div><div class="t">${r.name} ${it.dur}/${it.durMax}</div><div class="s">${r.depth}</div></div>
      <div style="display:flex;gap:6px"><button class="btn" data-equip="${i}">装备</button>
      <button class="btn gold" data-sellrod="${i}">卖 ${fmt(sell)}</button></div></div>`;
  });

  html += `<div class="sec-title">合成</div>
    <div class="row"><div><div class="t">三根同级 → 上一级</div><div class="s">耐久按比例折算（满耐久最佳）</div></div>
    <button class="btn" data-craft="3">合成</button></div>
    <div class="row"><div><div class="t">下界合金竿</div><div class="s">满耐久钻石竿 ×1 + 满耐久黑曜石竿 ×2</div></div>
    <button class="btn" data-craft="netherite">合成</button></div>
    <div class="row"><div><div class="t">3 星木杆</div><div class="s">三根满耐久木竿</div></div>
    <button class="btn" data-craft="wood3">合成</button></div>`;

  html += `<div class="sec-title">数据</div>
    <div class="row"><div class="s">抛竿 ${S.stats.casts} · 钓到 ${S.stats.catches} · 累计 ${fmt(S.stats.earned)} ₽ · 单杆最高 ${fmt(S.stats.best)} ₽</div></div>
    <div class="row"><div><div class="t">存档</div><div class="s">存在浏览器里，可导出备份</div></div>
    <div style="display:flex;gap:6px"><button class="btn" data-saveexport="1">导出</button><button class="btn ghost" data-savereset="1">重置</button></div></div>`;
  return html;
}

/* ════════════════ 面板控制 ════════════════ */
let currentTab = 'fish';
function openPanel(tab) {
  currentTab = tab;
  const titles = { fish: '钓鱼', codex: '图鉴', shop: '商店', bag: '仓库' };
  $('panelTitle').textContent = titles[tab];
  $('panelBody').innerHTML = tab === 'codex' ? renderCodex() : tab === 'shop' ? renderShop() : tab === 'bag' ? renderBag() : '';
  $('panel').classList.add('open');
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  bindPanelActions();
}
function closePanel() {
  $('panel').classList.remove('open');
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.tab === 'fish'));
}

function bindPanelActions() {
  const body = $('panelBody');
  body.querySelectorAll('[data-buyrod]').forEach(b => b.onclick = () => {
    const r = RMAP[b.dataset.buyrod];
    if (S.coins < r.price) { toast('卢布不够'); return; }
    S.coins -= r.price;
    // 旧竿进仓库
    if (S.rod !== 'broken' && RMAP[S.rod]) S.warehouse.push({ rodId: S.rod, dur: S.dur, durMax: S.durMax });
    S.rod = r.id; S.dur = r.durability; S.durMax = r.durability;
    toast(`换上${r.name}`);
    updateHud(); save(); openPanel('shop');
  });
  body.querySelectorAll('[data-repair]').forEach(b => b.onclick = () => repairCurrent());
  body.querySelectorAll('[data-repairall]').forEach(b => b.onclick = () => repairAll());
  body.querySelectorAll('[data-baitbuy]').forEach(b => b.onclick = () => {
    const bait = BAITS.find(x => x.id === b.dataset.baitbuy);
    if (S.coins < bait.price) { toast('卢布不够'); return; }
    S.coins -= bait.price;
    S.baitId = bait.id; S.baitLeft += 10;
    toast(`${bait.name} ×10（剩 ${S.baitLeft}）`);
    updateHud(); save(); openPanel('shop');
  });
  body.querySelectorAll('[data-baitoff]').forEach(b => b.onclick = () => { S.baitId = null; S.baitLeft = 0; save(); openPanel('shop'); });
  body.querySelectorAll('[data-casino]').forEach(b => b.onclick = openCasino);
  body.querySelectorAll('[data-equip]').forEach(b => b.onclick = () => {
    const i = +b.dataset.equip;
    const it = S.warehouse[i];
    if (!it) return;
    if (S.rod !== 'broken' && RMAP[S.rod]) S.warehouse.push({ rodId: S.rod, dur: S.dur, durMax: S.durMax });
    S.warehouse.splice(S.warehouse.findIndex(x => x === it), 1);
    S.rod = it.rodId; S.dur = it.dur; S.durMax = it.durMax;
    toast(`换上${RMAP[it.rodId].name}`);
    updateHud(); save(); openPanel('bag');
  });
  body.querySelectorAll('[data-sellrod]').forEach(b => b.onclick = () => {
    const i = +b.dataset.sellrod;
    const it = S.warehouse[i]; if (!it) return;
    const r = RMAP[it.rodId];
    const sell = Math.max(1, Math.round((r.price || 0) * 0.88 * (it.dur / (r.durability || 1))));
    S.coins += sell;
    S.warehouse.splice(i, 1);
    toast(`卖掉${r.name} +${fmt(sell)} ₽`);
    updateHud(); save(); openPanel('bag');
  });
  body.querySelectorAll('[data-craft]').forEach(b => b.onclick = () => craft(b.dataset.craft));
  body.querySelectorAll('[data-saveexport]').forEach(b => b.onclick = () => {
    const blob = new Blob([JSON.stringify(S)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `鲸鲸钓鱼存档_${dayKey()}.json`;
    a.click();
  });
  body.querySelectorAll('[data-savereset]').forEach(b => b.onclick = () => {
    if (!confirm('确定重置所有进度？')) return;
    S = freshState(); save(); updateHud(); closePanel(); toast('已重置');
  });
}

function repairCurrent() {
  const r = RMAP[S.rod];
  if (!r) return;
  const need = S.durMax - S.dur;
  const cost = need * (r.repairPerPoint || 5);
  if (S.coins < cost) { toast('卢布不够'); return; }
  S.coins -= cost;
  S.durMax = Math.max(1, Math.round(S.durMax * 0.7));   // 上限 -30%
  S.dur = S.durMax;
  toast(`修好了 ${S.dur}/${S.durMax}（上限降了）`);
  updateHud(); save(); openPanel('shop');
}
function repairAll() {
  const wh = S.warehouse.filter(x => x.dur > 0);
  let cost = 0;
  wh.forEach(it => { const r = RMAP[it.rodId]; cost += (it.durMax - it.dur) * (r?.repairPerPoint || 5); });
  if (S.coins < cost) { toast('卢布不够'); return; }
  S.coins -= cost;
  wh.forEach(it => { it.durMax = Math.max(1, Math.round(it.durMax * 0.7)); it.dur = it.durMax; });
  toast(`仓库全修好，花 ${fmt(cost)} ₽`);
  updateHud(); save(); openPanel('shop');
}

function craft(kind) {
  const order = ['wood', 'wood3', 'iron', 'gold', 'diamond', 'obsidian', 'netherite'];
  if (kind === 'netherite') {
    const need = (id, n) => S.warehouse.filter(x => x.rodId === id && x.dur === x.durMax).length >= n;
    if (!need('diamond', 1) || !need('obsidian', 2)) { toast('需要满耐久钻石竿 ×1 + 满耐久黑曜石竿 ×2'); return; }
    const take = (id) => { const i = S.warehouse.findIndex(x => x.rodId === id && x.dur === x.durMax); return S.warehouse.splice(i, 1)[0]; };
    take('diamond'); take('obsidian'); take('obsidian');
    S.warehouse.push({ rodId: 'netherite', dur: 70, durMax: 70 });
    toast('合成了下界合金竿 70/70');
    save(); openPanel('bag'); return;
  }
  if (kind === 'wood3') {
    const ws = S.warehouse.filter(x => x.rodId === 'wood' && x.dur === x.durMax);
    if (ws.length < 3) { toast('需要三根满耐久木竿'); return; }
    for (let i = 0; i < 3; i++) S.warehouse.splice(S.warehouse.findIndex(x => x.rodId === 'wood' && x.dur === x.durMax), 1);
    S.warehouse.push({ rodId: 'wood3', dur: 60, durMax: 60 });
    toast('合成 3 星木杆 60/60');
    save(); openPanel('bag'); return;
  }
  // 三根同级合成上一级
  const groups = {};
  S.warehouse.forEach(it => (groups[it.rodId] = groups[it.rodId] || []).push(it));
  let done = false;
  for (const [rodId, arr] of Object.entries(groups)) {
    if (arr.length < 3) continue;
    const cur = order.indexOf(rodId);
    const nextId = order[cur + 1];
    if (!nextId || !RMAP[nextId] || nextId === 'netherite') continue;
    const three = arr.slice(0, 3);
    const sum = three.reduce((s, x) => s + x.dur, 0);
    const sumMax = three.reduce((s, x) => s + x.durMax, 0);
    const nextMax = RMAP[nextId].durability;
    const dur = Math.max(1, Math.floor(nextMax * (sum / sumMax + 4 / 15)));
    three.forEach(t => S.warehouse.splice(S.warehouse.indexOf(t), 1));
    S.warehouse.push({ rodId: nextId, dur: Math.min(dur, nextMax), durMax: nextMax });
    toast(`合成了${RMAP[nextId].name}`);
    done = true; break;
  }
  if (!done) toast('没有可合成的三根同级鱼竿');
  save(); openPanel('bag');
}

/* ════════════════ 绑定 ════════════════ */
function bindUi() {
  const btn = $('reelBtn');
  btn.onclick = () => {
    if (!cast) { startCast(); return; }
    if (cast.phase === 'bite') {
      const late = Date.now() - cast.biteAt > cast.window;
      resolveCast(!late);
    }
  };

  document.querySelectorAll('.tab').forEach(b => {
    b.onclick = () => {
      if (b.dataset.tab === 'fish') { closePanel(); return; }
      openPanel(b.dataset.tab);
    };
  });
  $('panelClose').onclick = closePanel;
  $('cardOk').onclick = () => $('cardModal').classList.remove('show');
  $('catchCard').onclick = (e) => { if (e.target.id === 'catchCard') $('cardModal').classList.remove('show'); };

  document.querySelectorAll('#bossActions button').forEach(b => {
    b.onclick = () => bossAction(b.dataset.act);
  });

  window.addEventListener('resize', resizeCanvas);
  document.addEventListener('visibilitychange', () => { if (document.hidden && cast) { clearTimeout(cast.timer); cast = null; uiCastState('idle'); } });
}

function renderBoss() {
  const f = bossActive;
  if (!f) return;
  const boss = BMAP[f.bossId] || {};
  const pct = (f.hp / f.maxHp) * 100;
  $('bossName').textContent = `${f.name}${boss.finalBoss ? ' · 最终' : ''}`;
  $('bossHpFill').style.width = pct + '%';
  $('bossHpText').textContent = `${f.hp} / ${f.maxHp}`;
  const mech = boss.mechanic || 'plain';
  const state = mech === 'tangle' ? `缠绕：${f.tangled ? '被缠（拉×0.4、稳可挣脱）' : '无'}`
    : mech === 'enrage' ? `狂暴：${f.enraged ? '已狂暴' : '未狂暴（半血触发）'}`
    : mech === 'armored' ? `龙鳞：第 ${boss.armoredRound || 3} 回合硬化`
    : mech === 'leviathan' ? `鳞甲：${f.exposed ? '已撬开' : '闭合'} · 蓄力 ${f.chargeCount}/1`
    : '';
  $('bossState').textContent = `${state}　第 ${Math.min(f.round, f.rounds)}/${f.rounds} 回合`;
  $('bossLog').innerHTML = f.log.slice(-8).map(l => `<div>${l}</div>`).join('');
  $('bossLog').scrollTop = 1e6;
}
function appendBossLog(html) {
  if (!bossActive) return;
  bossActive.log.push(html);
  renderBoss();
}

/* ════════════════ 启动 ════════════════ */
async function main() {
  await loadData();
  load();
  bindUi();
  resizeCanvas();
  requestAnimationFrame(drawSea);
  updateHud();
  setInterval(updateHud, 30000);
  // 自动演示（?auto）
  if (location.search.includes('auto')) {
    setInterval(() => {
      if (!cast) startCast();
      else if (cast.phase === 'bite') resolveCast(true);
    }, 400);
  }
  // 调试入口：?boss=1 直接开 BOSS 战，?chest=1 开宝箱，?bag 面板
  if (location.search.includes('boss=1')) setTimeout(() => startBossFight(BOSSES[0], false), 120);
  if (location.search.includes('chest=1')) setTimeout(() => openChest({ zone: 'deep', name: '深海宝箱', price: 408 }), 120);
  // 直接打开某个面板（?tab=codex）
  const mt = location.search.match(/tab=([a-z]+)/);
  if (mt) setTimeout(() => openPanel(mt[1]), 60);
  // 开场提示
  if (!location.search.includes('test') && S.stats.casts === 0) {
    dialog('欢迎上船', '点下方大按钮抛竿，浮漂动起来后<b>再点一次</b>收杆。<br>咬钩只有不到 1.5 秒，稀有鱼更短。', [{ t: '开钓', act: closeDialog }]);
  }
}

main();
