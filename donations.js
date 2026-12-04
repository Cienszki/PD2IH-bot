const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags,
  PermissionFlagsBits, RESTJSONErrorCodes, SlashCommandBuilder, escapeMarkdown,
} = require('discord.js');

const {
  TIPPLY_LAST_URL = '', DONATIONS_LIMIT = '', DONATIONS_SKIP_EXISTING = '',
  DONATIONS_FRIEND_ROLE_ID = '', DONATIONS_THUMBNAIL_URL = '',
} = process.env;

const TIPPLY_PAGE = 'https://tipply.pl/@pd2ih';
const LIMIT = Math.min(Math.max(parseInt(DONATIONS_LIMIT, 10) || 100, 1), 1000);
const SKIP_EXISTING = DONATIONS_SKIP_EXISTING === '1';
const FETCH_TIMEOUT_MS = 10000;
const REFRESH_MS = 60 * 60 * 1000;
const FIRST_REFRESH_MS = 30000;
const NAME_MAX = 32;
const ICON = 'pd2ih_32x32.png';

// URL zawiera sekretne ID widżetu, więc nigdzie go nie wypisujemy
let tipplyUrl = null;
try { if (TIPPLY_LAST_URL) tipplyUrl = new URL(TIPPLY_LAST_URL); } catch {}
const enabled = Boolean(tipplyUrl);

// Ręczne salda sprzed podpięcia Tipply (w groszach)
const BASELINE = [
  ['Zrzutka na PDL', 128800],
  ['TomekPL Dobry Kumpel', 70000],
  ['Klapkiem w hefalumpa', 40000],
  ['Maniek', 37000],
  ['Legenda', 25000],
  ['Maruda', 25000],
  ['Podjadek', 19269],
  ['Leon Zawodowiec', 17900],
  ['Zuzix', 15000],
  ['Szajtek', 14000],
];

const cleanNick = (s) => String(s).normalize('NFC').replace(/\s+/g, ' ').trim();
// Ten sam klucz = ta sama osoba; celowo bez aliasów i dopasowań przybliżonych
const donorKey = (s) => cleanNick(s).toLowerCase();

let db = null;
if (enabled) {
  db = new DatabaseSync(path.join(__dirname, 'donations.db'));
  db.exec(`
    CREATE TABLE IF NOT EXISTS donor_baseline (
      key     TEXT PRIMARY KEY,
      name    TEXT NOT NULL,
      amount  INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS donations (
      id          TEXT PRIMARY KEY,
      nickname    TEXT NOT NULL,
      key         TEXT NOT NULL,
      amount      INTEGER NOT NULL,
      counted     INTEGER NOT NULL DEFAULT 1,
      created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_donations_key ON donations (key);
    CREATE TABLE IF NOT EXISTS donation_embed (
      guild_id    TEXT PRIMARY KEY,
      channel_id  TEXT NOT NULL,
      message_id  TEXT NOT NULL
    );
  `);
  const seed = db.prepare('INSERT OR IGNORE INTO donor_baseline (key, name, amount) VALUES (?, ?, ?)');
  for (const [name, amount] of BASELINE) seed.run(donorKey(name), name, amount);
} else {
  console.warn('⚠️ Dotacje wyłączone: brak lub niepoprawny TIPPLY_LAST_URL w .env');
}

const command = new SlashCommandBuilder()
  .setName('dotacje')
  .setDescription('Wysyła ranking TOP 10 darczyńców (odświeżany co godzinę)')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .toJSON();

// ── Tipply ────────────────────────────────────────────────────────────────

// Zwraca poprawne wpłaty albo null przy błędzie (logujemy tylko krótki powód, bez URL-a)
async function fetchTipply() {
  const url = new URL(tipplyUrl);
  url.searchParams.set('limit', String(LIMIT));
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: 'application/json' } });
  } catch (e) {
    console.error(`Dotacje: nie udało się pobrać danych z Tipply (${e?.name === 'TimeoutError' ? 'timeout' : 'błąd sieci'})`);
    return null;
  }
  if (!res.ok) {
    console.error(`Dotacje: Tipply zwróciło HTTP ${res.status}`);
    return null;
  }
  let data;
  try { data = await res.json(); } catch {
    console.error('Dotacje: Tipply zwróciło niepoprawny JSON');
    return null;
  }
  if (!Array.isArray(data)) {
    console.error('Dotacje: odpowiedź Tipply nie jest tablicą');
    return null;
  }
  return data.filter(d =>
    d && typeof d.id === 'string' && d.id.length > 0 && d.id.length <= 100 &&
    typeof d.nickname === 'string' && donorKey(d.nickname).length > 0 &&
    Number.isSafeInteger(d.amount) && d.amount >= 0
  );
}

// Zwraca liczbę nowych wpłat albo null, gdy nie udało się pobrać danych
async function syncDonations() {
  if (!enabled) return null;
  const list = await fetchTipply();
  if (!list) return null;

  // Brak awaitów od tego miejsca, więc nic nie wejdzie w środek transakcji
  const firstRun = db.prepare('SELECT COUNT(*) AS n FROM donations').get().n === 0;
  const counted = firstRun && SKIP_EXISTING ? 0 : 1;
  const insert = db.prepare('INSERT OR IGNORE INTO donations (id, nickname, key, amount, counted) VALUES (?, ?, ?, ?, ?)');
  let added = 0;
  db.exec('BEGIN');
  try {
    // Od końca listy: jeśli Tipply podaje najnowsze na początku, najnowsza wpłata dostaje najwyższy rowid
    for (const d of [...list].reverse()) {
      const nick = cleanNick(d.nickname).slice(0, 200);
      added += Number(insert.run(d.id, nick, donorKey(nick), d.amount, counted).changes);
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    console.error('Dotacje: błąd zapisu do bazy:', e.message);
    return null;
  }
  if (added) console.log(`Dotacje: ${added} nowych wpłat${counted ? '' : ' (pierwsze pobranie, niewliczone do rankingu)'}`);
  return added;
}

// ── Ranking i embed ───────────────────────────────────────────────────────

function getTop10() {
  return db.prepare(`
    WITH totals AS (
      SELECT key, SUM(amount) AS amount FROM (
        SELECT key, amount FROM donor_baseline
        UNION ALL
        SELECT key, amount FROM donations WHERE counted = 1
      ) GROUP BY key
    )
    SELECT t.amount,
      COALESCE(b.name, (SELECT d.nickname FROM donations d WHERE d.key = t.key ORDER BY d.created_at DESC, d.rowid DESC LIMIT 1)) AS name
    FROM totals t LEFT JOIN donor_baseline b ON b.key = t.key
    ORDER BY t.amount DESC, name COLLATE NOCASE ASC
    LIMIT 10
  `).all();
}

const formatAmount = (grosze) => `${+(grosze / 100).toFixed(2)}zł`;

// Nicki z Tipply są niezaufane: jedna linia, max 32 znaki, bez markdownu, linków i wzmianek
function safeName(s) {
  const short = Array.from(cleanNick(s)).slice(0, NAME_MAX).join('');
  const escaped = escapeMarkdown(short)
    .replace(/[[\]]/g, '\\$&')
    .replace(/@/g, '@​')
    .replace(/<([@#])/g, '<​$1');
  return escaped || '?';
}

function buildDescription(top) {
  const role = /^\d{17,20}$/.test(DONATIONS_FRIEND_ROLE_ID) ? `<@&${DONATIONS_FRIEND_ROLE_ID}>` : '@Przyjaciel PD2IH';
  const lines = top.length ? top.map(r => `• ${safeName(r.name)} - ${formatAmount(r.amount)}`) : ['*Brak wpłat*'];
  return [
    '✅ Blik, SMS i przelewy ->',
    TIPPLY_PAGE,
    '',
    `Od 15.05.25 dotacje powyżej 250zł już nie są nagradzane dożywotnio rangą ${role}`,
    'Można ją jedynie dostać za zasługi dla naszej społeczności.',
    '──────────────────────',
    '🏆 **Leaderboard** 🏆',
    ...lines,
    '──────────────────────',
    'Wymienione jest tylko TOP 10 wpłat, dziękujemy :)',
  ].join('\n');
}

const hasIcon = fs.existsSync(path.join(__dirname, ICON));

function buildMessage(description) {
  const embed = new EmbedBuilder()
    .setAuthor({ name: 'DOTACJE', ...(hasIcon && { iconURL: `attachment://${ICON}` }) })
    .setDescription(description)
    .setColor(0xE00000);
  if (/^https:\/\//.test(DONATIONS_THUMBNAIL_URL)) embed.setThumbnail(DONATIONS_THUMBNAIL_URL);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setLabel('LINK DO STRONY').setStyle(ButtonStyle.Link).setURL(TIPPLY_PAGE)
  );
  return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
}

// ── Odświeżanie co godzinę ────────────────────────────────────────────────

let client = null;
let interval = null;
let refreshing = false;

const isGone = (e) => e?.code === RESTJSONErrorCodes.UnknownMessage || e?.code === RESTJSONErrorCodes.UnknownChannel;

function ensureLoop() {
  if (interval) return;
  interval = setInterval(() => { refreshAll(); }, REFRESH_MS);
  interval.unref();
}

function stopLoop() {
  clearInterval(interval);
  interval = null;
}

async function refreshEmbed(row, description) {
  try {
    const channel = await client.channels.fetch(row.channel_id);
    const message = await channel.messages.fetch(row.message_id);
    // Edytujemy tylko, gdy ranking się zmienił (porównanie z opisem wiadomości przetrwa restart bota)
    if (message.embeds[0]?.description === description) return;
    await message.edit(buildMessage(description));
    console.log(`Dotacje: zaktualizowano ranking (guild=${row.guild_id})`);
  } catch (e) {
    if (isGone(e)) {
      db.prepare('DELETE FROM donation_embed WHERE guild_id = ?').run(row.guild_id);
      console.warn(`Dotacje: wiadomość z rankingiem zniknęła (guild=${row.guild_id}), odświeżanie wstrzymane do ponownego /dotacje`);
    } else {
      console.error(`Dotacje: błąd edycji rankingu (guild=${row.guild_id}):`, e?.message ?? e);
    }
  }
}

async function refreshAll() {
  if (refreshing || !client) return;
  refreshing = true;
  try {
    let rows = db.prepare('SELECT guild_id, channel_id, message_id FROM donation_embed').all();
    if (!rows.length) return stopLoop();
    if ((await syncDonations()) === null) return; // stary embed zostaje
    const description = buildDescription(getTop10());
    for (const row of rows) await refreshEmbed(row, description);
    rows = db.prepare('SELECT 1 FROM donation_embed LIMIT 1').all();
    if (!rows.length) stopLoop();
  } catch (e) {
    console.error('Dotacje: błąd odświeżania:', e?.message ?? e);
  } finally {
    refreshing = false;
  }
}

// Wywoływane po ready: pętla działa dalej na wiadomości zapisanej w donation_embed
function start(c) {
  client = c;
  if (!enabled) return;
  setTimeout(() => { ensureLoop(); refreshAll(); }, FIRST_REFRESH_MS).unref();
}

// ── Komenda /dotacje ──────────────────────────────────────────────────────

async function handleCommand(interaction, logEvent = () => {}) {
  if (!interaction.inGuild()) {
    return interaction.reply({ content: '❌ Ta komenda działa tylko na serwerze.', flags: [MessageFlags.Ephemeral] });
  }
  if (!enabled) {
    return interaction.reply({ content: '❌ Dotacje są wyłączone: ustaw `TIPPLY_LAST_URL` w pliku .env i zrestartuj bota.', flags: [MessageFlags.Ephemeral] });
  }
  await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
  client = interaction.client;
  logEvent('COMMAND_DOTACJE', interaction.user.tag, `channel=${interaction.channelId}`);

  const added = await syncDonations();
  const description = buildDescription(getTop10());
  const iconPath = path.join(__dirname, ICON);
  const files = hasIcon ? [new AttachmentBuilder(iconPath, { name: ICON })] : [];

  let sent;
  try {
    const channel = interaction.channel ?? await interaction.client.channels.fetch(interaction.channelId);
    sent = await channel.send({ ...buildMessage(description), files });
  } catch (e) {
    console.error('Dotacje: nie udało się wysłać rankingu:', e?.message ?? e);
    return interaction.editReply('❌ Nie udało się wysłać rankingu na ten kanał. Sprawdź uprawnienia bota (wysyłanie wiadomości, linki, załączniki).');
  }

  const prev = db.prepare('SELECT channel_id, message_id FROM donation_embed WHERE guild_id = ?').get(interaction.guildId);
  db.prepare(`
    INSERT INTO donation_embed (guild_id, channel_id, message_id) VALUES (?, ?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET channel_id = excluded.channel_id, message_id = excluded.message_id
  `).run(interaction.guildId, sent.channelId, sent.id);
  ensureLoop();

  if (prev) {
    const old = await interaction.client.channels.fetch(prev.channel_id).catch(() => null);
    await old?.messages.delete(prev.message_id).catch(() => {});
  }

  return interaction.editReply(added === null
    ? '⚠️ Ranking wysłany, ale nie udało się pobrać nowych wpłat z Tipply. Pokazuję dane z ostatniej synchronizacji, spróbuję ponownie przy najbliższym odświeżeniu.'
    : `✅ Ranking wysłany! Nowe wpłaty z Tipply: **${added}**. Będzie odświeżany co godzinę.`);
}

module.exports = { command, handleCommand, start, refreshAll, syncDonations, getTop10, buildDescription, formatAmount, safeName, donorKey };
