import './setup.mjs';
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { calls, kv, reset } from './sdk.mjs';
import message from '../tgcloud/handlers/message.js';
import edited from '../tgcloud/handlers/edited_message.js';
import membership from '../tgcloud/handlers/chat_member.js';
import processMessage from '../tgcloud/tasks/process_message.js';
import migrateHistory from '../tgcloud/tasks/migrate_alert_history.js';
import { changedFields, mergeLegacyHistory } from '../tgcloud/lib/modules/alert.js';

const chat = { id: -1001, type: 'supergroup' };
const other = { id: -2002, type: 'group' };
const admin = { id: 1, first_name: 'Admin' };
const alice = { id: 1234567890123, first_name: 'Alice' };
const bob = { ...alice, first_name: 'Bob' };
const sent = () => calls.filter((call) => call.method === 'sendMessage').map((call) => call.params);
const command = (text, extra = {}) => message({ chat, from: admin, text, ...extra });
const send = (from, extra = {}) => message({ chat, from, ...extra });
async function enable(group = chat) {
  await command('/alert names on', { chat: group });
  assert.equal(sent().at(-1).text, 'Name alerts are on. History is always recorded.');
  calls.length = 0;
}

beforeEach(() => {
  reset();
  globalThis.testApi = (method, params) => {
    if (method === 'getChatMember')
      return { status: params.user_id === admin.id ? 'administrator' : 'member' };
  };
});

test('first observation and missing optional fields are silent', () => {
  assert.deepEqual(changedFields(null, alice), []);
  assert.deepEqual(changedFields(alice, { ...alice, last_name: '', username: '' }), []);
  assert.deepEqual(changedFields({ ...alice, language_code: 'en' }, alice), []);
});

test('compares fields separately, including case changes, additions and removals', () => {
  const full = { ...alice, last_name: 'Smith', username: 'Alice1' };
  assert.deepEqual(changedFields(alice, bob), ['first_name']);
  assert.deepEqual(changedFields(alice, full), ['last_name', 'username']);
  assert.deepEqual(changedFields(full, bob), ['first_name', 'last_name', 'username']);
  assert.deepEqual(changedFields(full, { ...full, username: 'alice1' }), ['username']);
  assert.deepEqual(changedFields({ first_name: 'A B' }, { first_name: 'A', last_name: 'B' }), [
    'first_name',
    'last_name',
  ]);
});

test('notifications default off, group admin only, with no writes for unchanged observations', async (t) => {
  await send(alice);
  await command('/namedetector on', { from: alice });
  assert.match(sent().at(-1).text, /Only group admins/);
  await command('/namedetector on', { sender_chat: chat });
  await command('/namedetector on', { chat: { id: 1, type: 'private' } });
  await send(bob);
  assert.equal(sent().length, 2);
  assert.equal(calls.filter((c) => c.method === 'getChatMember').length, 1);
  await enable();
  const cas = t.mock.method(kv, 'compareAndSwap');
  const set = t.mock.method(kv, 'set');
  await send(bob);
  await send(bob, { text: 'hello' });
  await edited({ chat, from: bob, text: '/namedetector off' });
  await send(bob, { chat: other });
  assert.equal(cas.mock.callCount(), 0);
  assert.equal(set.mock.callCount(), 0);
  assert.deepEqual(sent(), []);
});

test('edits combine changes, escape HTML, preserve the topic and never run commands', async () => {
  await enable();
  await send({ ...alice, first_name: '<Old>', last_name: 'A & B', username: 'alice1' });
  await edited({
    chat,
    from: { ...bob, first_name: 'B & <b>' },
    message_thread_id: 12,
    text: '/ping',
  });
  assert.equal(sent().length, 1);
  const [notice] = sent();
  assert.equal(notice.parse_mode, 'HTML');
  assert.equal(notice.message_thread_id, 12);
  assert.match(notice.text, /<a href="tg:\/\/user\?id=1234567890123">B &amp; &lt;b&gt;<\/a>/);
  assert.match(notice.text, /&lt;Old&gt;<\/code> → <code>B &amp; &lt;b&gt;/);
  assert.match(notice.text, /A &amp; B<\/code> → none/);
  assert.match(notice.text, /@alice1<\/code> → none/);
  assert.equal(notice.text.match(/→/g).length, 3);
  assert.doesNotMatch(notice.text.replace(/<[^>]*>/g, ''), /1234567890123/);
});

test('joins work without greetings, and chat_member observes the subject, not the actor', async () => {
  await kv.set('settings:config', { greetings: false });
  await enable();
  const bot = { id: 4, is_bot: true, first_name: 'Bot' };
  await send(admin, { new_chat_members: [alice, bot, admin] });
  await membership({
    chat,
    from: { ...admin, first_name: 'Actor' },
    new_chat_member: { user: bob },
  });
  await send(alice, { sender_chat: chat });
  await send(alice, { chat: { id: chat.id, type: 'channel' } });
  await send({ ...bot, first_name: 'Bot2' });
  await processMessage({ kind: 'message', message: { chat, from: alice, text: 'old' } });
  await send(bob);
  assert.equal(sent().length, 1);
  assert.match(sent()[0].text, /Alice<\/code> → <code>Bob/);
  await send(admin, { new_chat_members: [alice] });
  assert.match(sent().at(-1).text, /Bob<\/code> → <code>Alice/);
});

test('simultaneous duplicate updates send once and persist history before delivery', async () => {
  await enable();
  await send(alice);
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  globalThis.testApi = (method, params) => {
    if (method === 'sendMessage' && params.text.includes('→') && !params.text.includes('\n\n')) {
      started.resolve();
      return finish.promise;
    }
  };
  const batch = Promise.all([send(bob), edited({ chat, from: bob }), send(bob)]);
  await started.promise;
  await send(bob);
  await command('/history ' + alice.id);
  assert.match(sent().at(-1).text, /Alice<\/code> → <code>Bob/);
  finish.resolve();
  await batch;
  await send(bob);
  assert.equal(sent().filter((m) => m.text.includes('→') && !m.text.includes('\n\n')).length, 1);
  await command('/history', { reply_to_message: { from: alice } });
  assert.equal(sent().at(-1).text.match(/→/g).length, 1);
});

test('a rejected notification still records changes and does not resend duplicates', async (t) => {
  t.mock.method(console, 'warn', () => {});
  await enable();
  await send(alice);
  globalThis.testApi = (method) => {
    if (method === 'sendMessage') throw new Error('rejected');
  };
  await send(bob);
  delete globalThis.testApi;
  calls.length = 0;
  await send(bob);
  assert.deepEqual(sent(), []);
  await command('/history ' + alice.id);
  assert.match(sent()[0].text, /Alice<\/code> → <code>Bob/);
});

test('history by reply or numeric ID is newest first, bounded and shared across groups', async () => {
  await enable();
  await enable(other);
  await send(alice, { chat: other });
  await send(bob, { chat: other });
  for (let i = 0; i <= 12; i++) await send({ ...alice, first_name: 'Name' + i });
  await command('/history ' + alice.id);
  const body = sent().at(-1).text;
  assert.equal(body.match(/→/g).length, 10);
  assert.ok(body.indexOf('Name11') < body.indexOf('Name2'));
  assert.doesNotMatch(body, /Name1<|Alice|Bob/);
  await command('/history', { reply_to_message: { from: alice } });
  assert.equal(sent().at(-1).text, body);
  await command('/history ' + alice.id, { chat: other });
  assert.equal(sent().at(-1).text, body);
  for (const input of ['-1', '1e3', '42 abc', '9007199254740993', '']) {
    await command('/history ' + input);
    assert.match(sent().at(-1).text, /Reply to a member/);
  }
});

test('creators control notifications while history continues across off and on', async () => {
  globalThis.testApi = (method) => (method === 'getChatMember' ? { status: 'creator' } : undefined);
  await enable();
  await send(alice);
  await send(bob);
  await command('/namedetector off');
  await send(alice);
  assert.match(sent().at(-1).text, /are off/);
  await enable();
  await send(alice);
  assert.deepEqual(sent(), []);
  await command('/history ' + alice.id);
  assert.match(sent().at(-1).text, /Bob<\/code> → <code>Alice/);
  assert.equal(sent().at(-1).text.match(/→/g).length, 2);
});

test('repeating on preserves the baseline and repeating off does not write', async (t) => {
  await enable();
  await send(admin);
  await send(alice);
  const cas = t.mock.method(kv, 'compareAndSwap');
  await enable();
  assert.equal(cas.mock.callCount(), 0);
  await send(bob);
  assert.match(sent().at(-1).text, /Alice<\/code> → <code>Bob/);
  await command('/namedetector off');
  const count = cas.mock.callCount();
  await command('/namedetector off');
  assert.equal(cas.mock.callCount(), count);
  calls.length = 0;
  await send(alice);
  assert.equal(cas.mock.callCount(), count + 1);
  assert.deepEqual(sent(), []);
});

test('unconfigured and disabled groups record all observed name and username changes silently', async () => {
  await send(alice);
  await send({ ...alice, username: 'alice1' });
  await edited({ chat, from: { ...bob, username: 'alice2' } });
  await membership({ chat, new_chat_member: { user: bob } });
  assert.deepEqual(sent(), []);
  await command('/history ' + alice.id);
  assert.equal(sent().at(-1).text.match(/→/g).length, 4);
  assert.match(sent().at(-1).text, /@alice2<\/code> → none/);
  await command('/alert names off');
  calls.length = 0;
  await send(alice);
  assert.deepEqual(sent(), []);
  await command('/history ' + alice.id);
  assert.equal(sent().at(-1).text.match(/→/g).length, 5);
});

test('Alert help lists notification controls and history together', async () => {
  await command('/help alert');
  assert.match(sent().at(-1).text, /<b>Alert<\/b>/);
  assert.match(sent().at(-1).text, /alert names on/);
  assert.match(sent().at(-1).text, /history/);
});

test('legacy profiles and enabled settings keep history and detect the next change', async () => {
  await kv.set('settings:namedetector:' + chat.id, 'old-session');
  await kv.set('namedetector:' + chat.id + ':' + alice.id, {
    session: 'other-session',
    current: { first_name: 'Alice', last_name: '', username: '' },
    history: [],
    pendingUntil: Date.now() + 60000,
  });
  await send(bob);
  assert.match(sent()[0].text, /Alice<\/code> → <code>Bob/);
});

test('reply history targets the member and replies to their message in the same topic', async () => {
  await send(alice);
  await send(bob);
  calls.length = 0;
  const reply = { message_id: 42, chat, from: bob, text: 'hello' };
  for (const text of ['/history', '/history@deltatestbot']) {
    const count = sent().length;
    await command(text, { message_id: 99, message_thread_id: 12, reply_to_message: reply });
    assert.equal(sent().length, count + 1);
    const result = sent().at(-1);
    assert.match(result.text, /<b>Name history<\/b> · <a[^>]*>Bob<\/a>/);
    assert.match(result.text, /First name: /);
    assert.doesNotMatch(result.text.replace(/<[^>]*>/g, ''), /1234567890123/);
    assert.match(result.text, /Alice<\/code> → <code>Bob/);
    assert.deepEqual(result.reply_parameters, {
      message_id: 42,
      allow_sending_without_reply: true,
    });
    assert.equal(result.message_thread_id, 12);
  }
});

test('reply history gives an attached empty response and rejects bot or anonymous subjects', async () => {
  await command('/history', {
    message_id: 99,
    reply_to_message: { message_id: 42, from: alice },
  });
  assert.match(sent().at(-1).text, /No name changes/);
  assert.equal(sent().at(-1).reply_parameters.message_id, 42);
  for (const from of [{ ...alice, is_bot: true }, undefined]) {
    await command('/history', { reply_to_message: { message_id: 42, from } });
    assert.match(sent().at(-1).text, /Reply to a member/);
  }
  await command('/history', {
    reply_to_message: { message_id: 42, from: alice, sender_chat: chat },
  });
  assert.match(sent().at(-1).text, /Reply to a member/);
});

test('reply history refreshes the current Telegram profile even without a new member message', async () => {
  await send(alice);
  globalThis.testApi = (method, params) => {
    if (method === 'getChatMember') {
      assert.equal(params.chat_id, chat.id);
      assert.equal(params.user_id, alice.id);
      return { status: 'member', user: { ...bob, username: 'new_username' } };
    }
  };
  await command('/history', { reply_to_message: { message_id: 42, from: alice } });
  assert.equal(sent().length, 1);
  assert.match(sent()[0].text, /Alice<\/code> → <code>Bob/);
  assert.match(sent()[0].text, /none → <code>@new_username/);
  calls.length = 0;
  await command('/history ' + alice.id);
  assert.equal(sent()[0].text.match(/→/g).length, 2);
});

test('first history lookup establishes a current baseline without inventing old names', async () => {
  globalThis.testApi = (method) =>
    method === 'getChatMember' ? { status: 'member', user: bob } : undefined;
  await command('/history', { reply_to_message: { message_id: 42, from: alice } });
  assert.match(sent()[0].text, /Bob/);
  assert.match(sent()[0].text, /first observed profile is the baseline/);
  assert.doesNotMatch(sent()[0].text, /→|Alice/);
  const saved = await kv.get('alert:member:' + alice.id);
  assert.equal(saved.current.first_name, 'Bob');
  assert.deepEqual(saved.history, []);
});

test('Telegram lookup failure still returns saved history', async (t) => {
  t.mock.method(console, 'warn', () => {});
  await send(alice);
  await send(bob);
  globalThis.testApi = (method) => {
    if (method === 'getChatMember') throw new Error('not an administrator');
  };
  await command('/history ' + alice.id);
  assert.match(sent().at(-1).text, /Alice<\/code> → <code>Bob/);
});

test('a change first seen in another group is available everywhere with notification settings kept local', async () => {
  await enable(chat);
  await send(alice);
  await send(bob, { chat: other });
  assert.deepEqual(sent(), []);
  await send(bob);
  assert.deepEqual(sent(), []);
  await command('/history ' + alice.id);
  const globalHistory = sent().at(-1).text;
  assert.match(globalHistory, /Alice<\/code> → <code>Bob/);
  await command('/history ' + alice.id, { chat: other });
  assert.equal(sent().at(-1).text, globalHistory);
  calls.length = 0;
  await send(alice);
  assert.equal(sent().length, 1);
  assert.match(sent()[0].text, /Bob<\/code> → <code>Alice/);
});

test('private observations share global history and bare history shows your own profile', async () => {
  const privateChat = { id: alice.id, type: 'private' };
  await send(alice);
  await send(bob, { chat: privateChat });
  assert.deepEqual(sent(), []);
  await command('/history', { chat: privateChat, from: bob });
  assert.match(sent().at(-1).text, /Alice<\/code> → <code>Bob/);
  const history = sent().at(-1).text;
  await command('/history ' + alice.id);
  assert.equal(sent().at(-1).text, history);
});

test('legacy group histories merge globally in date order without duplicates or overwriting newer profiles', async () => {
  const profile = (first_name) => ({ first_name, last_name: '', username: '' });
  const first = { before: profile('Old'), after: profile('Alice'), at: 100 };
  const second = { before: profile('Alice'), after: profile('Bob'), at: 200 };
  await mergeLegacyHistory(alice.id, { current: profile('Alice'), history: [first] });
  await mergeLegacyHistory(alice.id, { current: profile('Bob'), history: [second, first] });
  let stored = await kv.get('alert:member:' + alice.id);
  assert.deepEqual(stored.history, [second, first]);
  assert.equal(stored.current.first_name, 'Bob');
  await send({ ...alice, first_name: 'Latest' });
  await mergeLegacyHistory(alice.id, { current: profile('Bob'), history: [second, first] });
  stored = await kv.get('alert:member:' + alice.id);
  assert.equal(stored.current.first_name, 'Latest');
  assert.equal(stored.history.length, 3);
  assert.equal(await mergeLegacyHistory(alice.id, { invalid: true }), false);
});

test('legacy migration paginates, keeps backups and is safe to run again', async () => {
  for (let i = 1; i <= 51; i++) {
    await kv.set('namedetector:-1001:' + i, {
      current: { first_name: 'Member' + i, last_name: '', username: '' },
      history: [],
    });
  }
  const first = await migrateHistory({});
  assert.equal(first.migrated, 50);
  assert.ok(first.nextCursor);
  const second = await migrateHistory({ cursor: first.nextCursor });
  assert.equal(second.migrated, 1);
  assert.equal(second.nextCursor, null);
  assert.equal((await kv.get('alert:member:51')).current.first_name, 'Member51');
  assert.ok(await kv.get('namedetector:-1001:51'));
  assert.deepEqual(await migrateHistory({}), first);
});
