import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

// /ai in a Telegram group over the REAL worker: signed webhook -> retrieval ->
// AI call -> rich answer -> the answer's sources button -> source pages.
// Real schema in SQLite; only the Telegram, DNS and AI transports are fixtures.
const { default: worker, ensureCloneSources, generateUrlHash } = await import('../worker/index.js');

const sql = new DatabaseSync(':memory:');
sql.exec(readFileSync(new URL('../worker/schema.sql', import.meta.url), 'utf8')
  .replace(/^CREATE EXTENSION[^;]*;/gm, '').replace(/^CREATE INDEX[^;]*USING gin[^;]*;/gm, ''));
const DB = { prepare(query) {
  const bind = (values = []) => ({ bind(...args) { return bind(args.map(v => v ?? null)); },
    async first(column) { const r = sql.prepare(query).get(...values); return r ? (column ? r[column] : r) : null; },
    async all() { return { results: sql.prepare(query).all(...values) }; },
    async run() { const r = sql.prepare(query).run(...values); return { success: true, meta: { changes: Number(r.changes) } }; } });
  return bind();
} };
const background = [];
const env = { DB, ATHENA_RUNTIME: 'selfhost', TELEGRAM_BOT_TOKEN: '123:fixture', TG_OWNER_IDS: '111',
  TELEGRAM_WEBHOOK_SECRET: 'ai-sources-synthetic-secret', STORAGE_KEY: 'ai-sources-synthetic-key',
  __ctx: { waitUntil: promise => background.push(promise) } };
async function drain() { while (background.length) await background.shift(); }

const AI_HOST = 'llm.fixture-provider.dev';
const ANSWER = 'Use the process monitors saved in your brain to watch cpu and ram.';
const QUESTION = 'monitor system like cpu and ram usage, current processes etc';
const originalFetch = globalThis.fetch;
const sent = [];
const aiPrompts = [];
let outgoingId = 900;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (url.hostname === 'api.telegram.org') {
    const method = url.pathname.split('/').at(-1);
    const body = JSON.parse(init.body || '{}');
    if (method === 'getChatMember') return Response.json({ ok: true, result: { status: 'member', user: { id: body.user_id } } });
    const messageId = method === 'editMessageText' ? body.message_id : ++outgoingId;
    sent.push({ method, body, messageId });
    return Response.json({ ok: true, result: { message_id: messageId, id: 42, is_bot: true, username: 'FixtureBot' } });
  }
  if (url.hostname === 'cloudflare-dns.com' || url.hostname === 'dns.google') return Response.json({ Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }] });
  if (url.hostname === AI_HOST) {
    if (url.pathname.endsWith('/models')) return Response.json({ data: [] });
    aiPrompts.push(JSON.parse(init.body || '{}').messages?.[0]?.content || '');
    return Response.json({ choices: [{ message: { role: 'assistant', content: ANSWER } }] });
  }
  return new Response('<title>Fixture</title>', { headers: { 'content-type': 'text/html' } });
};

const decode = (s) => String(s).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const richHtml = (call) => call?.body?.rich_message?.html || '';
const buttonsOf = (html) => [...String(html || '').matchAll(/<tg-button\b[^>]*data="([^"]+)"[^>]*>(.*?)<\/tg-button>/gs)]
  .map((m) => ({ data: decode(m[1]), label: decode(m[2]) }));
const cardTitles = (html) => [...String(html || '').matchAll(/<li>(?:🔗|📄) <b>(.*?)<\/b>/g)].map((m) => decode(m[1]));
const editsOf = (messageId) => sent.filter((c) => c.method === 'editMessageText' && c.messageId === messageId);

const COMMUNITY = 'c_ai_sources';
const chat = { id: -1001112223334, type: 'supergroup', title: 'Fixture group' };
const asker = { id: 424242, is_bot: false, first_name: 'Asker' };
const MATCHING = 30;
let updateId = 7000;
async function deliver(update) {
  const response = await worker.fetch(new Request('https://fixture.invalid/api/telegram-webhook', {
    method: 'POST', headers: { 'content-type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': env.TELEGRAM_WEBHOOK_SECRET },
    body: JSON.stringify({ update_id: ++updateId, ...update }),
  }), env, env.__ctx);
  await drain();
  assert.equal(response.status, 200, await response.text());
}
const tap = (data, messageId) => deliver({ callback_query: { id: `cb-${++updateId}`, from: asker, data, message: { message_id: messageId, chat } } });

try {
  sql.prepare('INSERT INTO users (id, username, provider, provider_id, telegram_api_id, created_at) VALUES (?,?,?,?,?,?)')
    .run('u_asker', 'asker', 'telegram', String(asker.id), String(asker.id), 1);
  sql.prepare('INSERT INTO communities (id, name, creator_id, created_at) VALUES (?,?,?,?)').run(COMMUNITY, 'Fixture community', 'u_asker', 1);
  sql.prepare('INSERT INTO community_members (community_id, user_id, role, joined_at) VALUES (?,?,?,?)').run(COMMUNITY, 'u_asker', 'member', 1);
  sql.prepare('INSERT INTO community_bots (id, community_id, platform, bot_username, group_id, group_name, created_by, created_at, scope) VALUES (?,?,?,?,?,?,?,?,?)')
    .run('bot_ai', COMMUNITY, 'telegram', 'FixtureBot', String(chat.id), chat.title, 'u_asker', 1, 'community');
  sql.exec(`CREATE TABLE IF NOT EXISTS user_ai_config (user_id TEXT PRIMARY KEY, base_url TEXT NOT NULL, api_key TEXT NOT NULL,
    model TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'openai', updated_at INTEGER NOT NULL)`);
  sql.prepare('INSERT INTO user_ai_config (user_id, base_url, api_key, model, mode, updated_at) VALUES (?,?,?,?,?,?)')
    .run('__instance__', `https://${AI_HOST}/v1`, 'sk-fixture', 'fixture-model', 'openai', 1);

  // More matches than the AI may read, plus unrelated rows that only grow the brain.
  // manual_edited_at keeps background enrichment from rewriting the fixtures.
  const insertLink = sql.prepare(`INSERT INTO links (id, community_id, url, url_hash, title, notes, tags, added_by, added_by_user_id, created_at, metadata_version, manual_edited_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
  const matching = [];
  for (let i = 1; i <= MATCHING; i++) {
    const url = `https://tools.fixture-site.dev/monitor-${i}`;
    matching.push({ id: `l_mon_${i}`, url });
    insertLink.run(`l_mon_${i}`, COMMUNITY, url, generateUrlHash(url), `Process monitor ${String(i).padStart(2, '0')}`,
      'Shows cpu and ram usage of running processes.', '["monitoring"]', 'u_asker', 'u_asker', i, 3, 1);
  }
  for (let i = 1; i <= 10; i++) {
    const url = `https://kitchen.fixture-site.dev/${i}`;
    insertLink.run(`l_food_${i}`, COMMUNITY, url, generateUrlHash(url), `Cooking notes ${i}`, 'Bread, soup.', '[]', 'u_asker', 'u_asker', 100 + i, 3, 1);
  }
  // Every matching link was shared twice with a long, distinct post: five such
  // cards are more text than one Telegram rich message holds.
  await ensureCloneSources(env);
  const insertPost = sql.prepare(`INSERT INTO clone_posts (destination, chat_id, topic_id, message_id, message_text, message_json, urls_json, topic_name, message_date, source_url, transfer_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  const insertSource = sql.prepare(`INSERT INTO clone_sources (destination, chat_id, topic_id, message_id, content_key, content_id, status, transfer_id)
    VALUES (?,?,?,?,?,?,?,?)`);
  let mid = 100;
  for (const link of matching) {
    for (let k = 1; k <= 2; k++) {
      const body = `Post ${link.id} part ${k}. ` + 'Lorem ipsum dolor sit amet.\n'.repeat(140);
      insertPost.run(`community:${COMMUNITY}`, '-1009998887776', '5', String(++mid), body, JSON.stringify({ message: body }),
        JSON.stringify([{ url: link.url }]), 'Tools', mid, `https://t.me/c/9998887776/${mid}`, 'fixture');
      insertSource.run(`community:${COMMUNITY}`, '-1009998887776', '5', String(mid), `url:${generateUrlHash(link.url)}`, link.id, 'saved', 'fixture');
    }
  }

  await deliver({ message: { message_id: 10, from: asker, chat, date: 1, text: `/ai ${QUESTION}` } });

  const prompt = aiPrompts.find((p) => p.includes('BRAIN has'));
  assert.ok(prompt, 'the AI was called with brain context');
  const aiTitles = [...prompt.matchAll(/^Title: (.+)$/gm)].map((m) => m[1]);
  assert.ok(aiTitles.length > 5 && aiTitles.length < MATCHING, `AI reads a bounded subset of the ${MATCHING} matches (got ${aiTitles.length})`);
  assert.ok(aiTitles.every((t) => t.startsWith('Process monitor')), 'AI context holds the matching links only');

  const thinking = sent.find((c) => /Thinking/.test(c.body.text || richHtml(c)));
  assert.ok(thinking, 'thinking placeholder sent');
  const answerId = thinking.messageId;
  const answer = editsOf(answerId).at(-1);
  assert.ok(answer && richHtml(answer).includes('Use the process monitors saved in your brain'), 'placeholder became the AI answer');
  const answerButtons = buttonsOf(richHtml(answer));
  assert.ok(answerButtons.length, 'the answer offers its sources');

  // Every button on the answer must leave the answer in place.
  const answerEdits = editsOf(answerId).length;
  const beforeTaps = sent.length;
  for (const button of answerButtons) await tap(button.data, answerId);
  assert.equal(editsOf(answerId).length, answerEdits, 'no button on the answer rewrites the answer');
  assert.ok(answerButtons[0].label.includes(String(aiTitles.length)), `button names the ${aiTitles.length} sources: ${answerButtons[0].label}`);

  const sourcesMsg = sent.slice(beforeTaps).find((c) => c.method === 'sendRichMessage' && cardTitles(richHtml(c)).length);
  assert.ok(sourcesMsg, 'the sources open in their own message');
  const seen = [];
  let page = sourcesMsg;
  for (let guard = 0; guard < 10; guard++) {
    const html = richHtml(page);
    assert.ok(html.length <= 32000, `a sources page fits one rich message (${html.length} chars)`);
    const titles = cardTitles(html);
    const range = html.match(/(\d+)–(\d+) of (\d+)/);
    assert.ok(range && titles.length, 'page shows its range and sources');
    const [first, last, of] = range.slice(1).map(Number);
    assert.equal(titles.length, last - first + 1, 'the whole page arrives in one message');
    assert.equal(first, seen.length + 1, 'pages continue where the last one ended');
    assert.equal(of, aiTitles.length, 'range counts the AI sources, not keyword matches or the whole brain');
    seen.push(...titles);
    const next = buttonsOf(html).find((b) => /next/i.test(b.label));
    if (!next) break;
    await tap(next.data, sourcesMsg.messageId);
    page = editsOf(sourcesMsg.messageId).at(-1);
  }
  assert.deepEqual(seen, aiTitles, 'paging walks exactly the sources the AI read, in its order');
  assert.equal(editsOf(answerId).length, answerEdits, 'paging never touches the answer');

  // Closing the sources page must not break the answer's button.
  const close = buttonsOf(richHtml(page)).find((b) => /close/i.test(b.label));
  assert.ok(close, 'sources page can be closed');
  await tap(close.data, sourcesMsg.messageId);
  const before = sent.length;
  await tap(answerButtons[0].data, answerId);
  const reopened = sent.slice(before).find((c) => c.method === 'sendRichMessage' && cardTitles(richHtml(c)).length);
  assert.ok(reopened, 'sources reopen after closing');
  assert.deepEqual(cardTitles(richHtml(reopened)), aiTitles.slice(0, cardTitles(richHtml(reopened)).length), 'reopened at the first page');
  assert.equal(editsOf(answerId).length, answerEdits, 'the answer is still untouched');

  // Two Sources messages open at once: row buttons act on the rows their own message shows.
  await tap(buttonsOf(richHtml(reopened)).find((b) => /next/i.test(b.label)).data, reopened.messageId);
  const olderPage = editsOf(reopened.messageId).at(-1);
  assert.equal(cardTitles(richHtml(olderPage))[0], aiTitles[5], 'older message is on page 2');
  await tap(answerButtons[0].data, answerId);
  await tap(buttonsOf(richHtml(olderPage)).find((b) => /edit/i.test(b.label)).data, reopened.messageId);
  const form = richHtml(editsOf(reopened.messageId).at(-1));
  assert.ok(form.includes(`Title:</b> ${aiTitles[5]}`), `Edit on the older message opens the row it shows: ${(form.match(/Title:<\/b> ([^<]*)/) || [])[1]}`);
} finally {
  globalThis.fetch = originalFetch;
  sql.close();
}

console.log('telegram ai sources tests passed');
