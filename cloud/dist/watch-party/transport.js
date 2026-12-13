import { projectUrl, publishableKey } from '../cloud-config.js';
import { validSession } from '../cloud-api.js';

const errors = {
  user_not_found: 'Попроси друга войти в аккаунт Tsuzuki.',
  not_available: 'Совместный просмотр сейчас недоступен.',
  not_friends: 'Приглашать можно только друзей.',
  invite_invalid: 'Приглашение уже использовано или истекло.',
  room_closed: 'Комната закрыта.',
  room_full: 'В комнате уже три участника.',
  stale_or_not_host: 'Состояние изменилось или команда доступна только ведущему.',
  self: 'Себя пригласить нельзя.',
};

export async function roomRequest(path, body) {
  const session = await validSession();
  if (!session) throw new Error('Войди в аккаунт Tsuzuki.');
  const result = await fetch(projectUrl + '/rest/v1/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      apikey: publishableKey,
      Authorization: 'Bearer ' + session.access_token,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const reply = await result.json();
  if (!result.ok || reply?.ok === false) {
    const error = new Error(errors[reply?.error] ?? (result.status === 429
      ? 'Слишком много запросов. Попробуй позже.'
      : 'Сервер отклонил запрос. Проверь доступ к комнате.'));
    error.code = reply?.error ?? reply?.message;
    throw error;
  }
  return reply;
}

export const roomRpc = (method, body = {}) => roomRequest('rpc/tsuzuki_watch_' + method, body);

export function loadScript(name) {
  const url = new URL(name, import.meta.url).href;
  const previous = [...document.scripts].find(script => script.src === url);
  if (previous?.dataset.loaded === 'true') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = previous ?? document.createElement('script');
    script.addEventListener('load', () => { script.dataset.loaded = 'true'; resolve(); }, { once: true });
    script.addEventListener('error', () => { script.remove(); reject(new Error('Не удалось загрузить компонент комнаты.')); }, { once: true });
    if (!previous) { script.src = url; document.head.append(script); }
  });
}

export async function subscribeRoom(roomId, onChange, onStatus) {
  await loadScript('supabase.js');
  const client = globalThis.supabase.createClient(projectUrl, publishableKey, {
    accessToken: async () => (await validSession())?.access_token ?? null,
  });
  const channel = client.channel('tsuzuki-watch-' + roomId);
  for (const [table, column] of [
    ['tsuzuki_watch_rooms', 'id'],
    ['tsuzuki_watch_members', 'room_id'],
    ['tsuzuki_watch_messages', 'room_id'],
  ]) {
    channel.on('postgres_changes', { event: '*', schema: 'public', table, filter: column + '=eq.' + roomId }, onChange);
  }
  channel.subscribe(onStatus);
  return () => { void client.removeChannel(channel); };
}
