import { allowSource } from '../components/source-notice.js';
import { api } from '../views/cloud-api.js';
import { releaseEpisodes, releaseTitle, searchReleases } from '../api/anilibria.js';
import { planRoomPlayback } from './plan-room-playback.js';
import { loadScript, roomRequest, roomRpc, subscribeRoom } from './transport.js';


const closed = new Set(['not a member', 'room_closed']);

function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}

function control(label, action) {
  const node = element('button', label);
  node.type = 'button';
  node.onclick = action;
  return node;
}

function episodeUrl(episode) {
  const raw = episode.hls_720 || episode.hls_480 || episode.hls_1080;
  if (!raw) throw new Error('Для этой серии нет поддерживаемого потока.');
  const url = new URL(raw, 'https://anilibria.top');
  if (url.protocol !== 'https:' || !/\.m3u8$/i.test(url.pathname)) throw new Error('Поток не поддерживается.');
  url.searchParams.set('isWithVideoAds', '0');
  url.searchParams.set('isWithVideoAdsAlways', '0');
  return url.href;
}

export function mountWatchParty(root) {
  root.classList.add('watch-beta');
  root.innerHTML = `
    <header class="party-intro"><h2>Смотреть вместе</h2><p>Выбери серию и пригласи до двух друзей. Пауза и перемотка ведущего общие для всех.</p></header>
    <div class="wb-feedback" data-feedback hidden>
      <p class="wb-status" data-status role="status"></p>
      <button type="button" class="wb-primary" data-retry-account hidden>Повторить подключение</button>
    </div>
    <form class="wb-box" data-auth hidden>
      <label>Логин Tsuzuki <input name="login" required autocomplete="username"></label>
      <label>Пароль <input name="password" type="password" required autocomplete="current-password"></label>
      <button class="wb-primary">Войти</button>
    </form>
    <section class="wb-box" data-settings hidden>
      <div class="wb-row"><span data-account></span><button type="button" data-logout>Выйти</button></div>

    </section>
    <section class="wb-box" data-lobby hidden>
      <h3>Комнаты и приглашения</h3>
      <div class="wb-list" data-invites></div>
      <div class="wb-row">
        <button type="button" data-refresh>Обновить приглашения</button>
      </div>
      <form data-search>
        <label>Создать комнату · поиск на AniLibria <input name="query" type="search" required maxlength="100"></label>
        <button>Найти</button>
      </form>
      <div class="wb-list" data-releases></div>
      <form data-plans>
        <label>Логин друга <input name="login" required maxlength="32"></label>
        <button>Что посмотреть вместе</button>
      </form>
      <div class="wb-list" data-plans-list></div>
    </section>
    <section class="wb-room" data-room hidden>
      <div class="wb-box">
        <h3 data-title></h3>
        <p data-participants></p>
        <video class="wb-video" playsinline preload="metadata"></video>
        <div class="wb-row wb-playback">
          <button type="button" class="wb-primary" data-ready>Готов / догнать комнату</button>
          <button type="button" data-play hidden>Начать</button>
          <input type="range" min="0" max="0" step="0.1" data-seek aria-label="Общая позиция просмотра" hidden>
          <output data-time></output>
          <button type="button" data-mute>Выключить звук</button>
        </div>
      </div>
      <div class="wb-box">
        <form data-invite hidden>
          <label>Друг <select name="friend" required></select></label>
          <button>Пригласить</button>
        </form>
        <button type="button" data-leave>Выйти из комнаты</button>
      </div>
      <details class="wb-chat" open>
        <summary>Чат комнаты</summary>
        <div class="wb-messages" data-messages aria-live="polite"></div>
        <form data-chat>
          <input name="message" maxlength="500" required placeholder="Сообщение" aria-label="Сообщение">
          <button>Отправить</button>
        </form>
      </details>
    </section>`;
  const q = key => root.querySelector('[data-' + key + ']');
  const video = root.querySelector('video');
  const tell = message => {
    if (disposed) return;
    q('status').textContent = message || '';
    q('feedback').hidden = !message;
    q('retry-account').hidden = true;
  };
  const showError = error => {
    const unavailable = !roomId && (error.code === 'room_transport' || error.name === 'TimeoutError' ||
      /Сервер аккаунтов вернул неожиданный ответ|Сервис аккаунтов временно недоступен|Failed to fetch/i.test(error.message));
    tell(unavailable ? 'Не удалось подключиться к комнатам. Можно повторить, не выходя из аккаунта.'
      : error.code === 'private_plans' ? 'Общие планы видны, когда вы оба открыли библиотеку друг для друга.' : error.message);
    if (!disposed && unavailable) q('retry-account').hidden = false;
  };
  let disposed = false;
  let login = '';
  let allowed = false;
  let roomId = '';
  let snapshot = null;
  let offset = 0;
  let version = -1;
  let hls;
  let ready = false;
  let sourcePromise;
  let unsubscribe;
  let lobbyBusy = false;
  let syncing = false;
  let refreshAgain = false;
  let forceSync = false;
  let sending = false;
  let pendingChat;
  let connected = false;
  let renderedMessages = '';
  let pollCount = 0;

  const enabled = () => allowed;
  const allowRoomSource = async () => enabled() && !disposed && root.isConnected
    && await allowSource(root, 'watch-party:anilibria', 'AniLibria для совместного просмотра') && enabled() && !disposed && root.isConnected;
  const isHost = () => snapshot?.members.some(p => p.login === login && p.status === 'active' && p.role === 'host');

  async function account() {
    const me = await api('me');
    if (disposed) return;
    allowed = false;
    login = me.login;
    q('auth').hidden = Boolean(login);
    q('settings').hidden = !login;
    q('lobby').hidden = true;


    if (!login) { tell('Войдите в аккаунт Tsuzuki.'); return; }
    q('account').textContent = login;
    allowed = await roomRpc('beta_enabled') === true;
    if (disposed) return;


    tell(allowed ? '' : 'Смотреть вместе сейчас недоступно для этого аккаунта.');
    if (enabled()) await lobby();
  }
  async function lobby() {
    if (!enabled() || roomId || disposed || lobbyBusy) return;
    lobbyBusy = true;
    q('lobby').hidden = false;
    try {
      const sent = Date.now();
      const state = await roomRpc('lobby');
      if (disposed || roomId || !enabled()) return;
      if (!state) throw new Error('Смотреть вместе сейчас недоступно.');
      setClock(state.server_at, sent);
      const rows = [
        ...state.invites.map(invite => control('Принять приглашение от ' + invite.login,
          () => run(async () => { if (!await allowRoomSource()) return; const joined = await roomRpc('accept', { p_invite: invite.id }); await enter(joined.room_id); }))),
        ...state.rooms.map(room => control('Вернуться в комнату ' + (room.login || ''),
          () => run(() => enter(room.id)))),
      ];
      q('invites').replaceChildren(...(rows.length ? rows : [element('span', 'Пока нет приглашений. Найди аниме ниже или сравни планы с другом.')]));
    } finally { lobbyBusy = false; }
  }

  function run(action) {
    return Promise.resolve().then(action).catch(showError);
  }
  function bindForm(name, action) {
    const form = q(name);
    form.onsubmit = event => {
      event.preventDefault();
      const button = form.querySelector('button');
      if (button.disabled) return;
      button.disabled = true;
      run(() => action(new FormData(form), form)).finally(() => { button.disabled = false; });
    };
  }
  function setClock(serverAt, sent) {
    const server = Date.parse(serverAt);
    if (Number.isFinite(server)) offset = server - (sent + Date.now()) / 2;
  }
  function resetPlayback() {
    ready = false;
    sourcePromise = null;
    video.pause();
    hls?.destroy();
    hls = undefined;
    video.removeAttribute('src');
    video.load();
  }

  async function loadSource(room) {
    const roomAtLoad = room.id;
    if (room.source_kind !== 'anilibria' || room.source_key !== String(room.title_id)) {
      throw new Error('Этот источник пока недоступен для общего просмотра.');
    }
    const items = await releaseEpisodes(room.title_id);
    const episode = items.find(item => Number(item.ordinal) === room.episode);
    if (!episode) throw new Error('Серия отсутствует в источнике.');
    const src = episodeUrl(episode);
    if (roomId !== roomAtLoad || disposed) return;
    q('title').textContent = 'AniLibria · серия ' + room.episode;
    // В Electron/Android WebView нативный m3u8 обычно только заявлен, но не играет.
    // Для одинакового поведения используем hls.js, если он доступен.
    await loadScript('../vendor/hls.min.js');
    if (roomId !== roomAtLoad || disposed) return;
    if (globalThis.Hls?.isSupported()) {
      hls = new globalThis.Hls({ enableWorker: true });
      hls.on(globalThis.Hls.Events.ERROR, (_event, data) => {
        if (data.fatal && roomId === roomAtLoad) tell('Источник не загрузился. Выйди и открой комнату ещё раз.');
      });
      hls.loadSource(src);
      hls.attachMedia(video);
      return;
    }
    if (video.canPlayType('application/vnd.apple.mpegurl')) { video.src = src; return; }
    throw new Error('На этом устройстве плеер комнаты не поддерживает HLS.');
  }

  async function create(item) {
    if (roomId || sending || !enabled() || !await allowRoomSource() || roomId || sending) return;
    sending = true;
    try {
      const room = await roomRpc('create', {
        p_title_id: item.title_id, p_episode: item.episode,
        p_source_kind: item.source_kind, p_source_key: item.source_key,
      });
      await enter(room.room_id);
    } finally { sending = false; }
  }
  async function enter(id) {
    if (!enabled() || disposed || roomId || !await allowRoomSource() || roomId) return;
    await api('friends', 'POST', { p_action: 'sync' });
    if (!enabled() || disposed || roomId) return;
    roomId = id;
    q('lobby').hidden = true;
    q('room').hidden = false;
    tell('Подключаюсь к комнате…');
    refresh(true);
    try {
      const remove = await subscribeRoom(id, () => refresh(), status => {
        if (roomId !== id || disposed) return;
        connected = status === 'SUBSCRIBED';
        if (connected) refresh(true);
      });
      if (roomId !== id || disposed) remove();
      else unsubscribe = remove;
    } catch { tell('Живые обновления недоступны. Используется периодическая проверка.'); }
  }

  function closeLocal() {
    const remove = unsubscribe;
    unsubscribe = undefined;
    roomId = '';
    snapshot = null;
    version = -1;
    connected = false;
    pendingChat = undefined;
    renderedMessages = '';
    pollCount = 0;
    forceSync = false;
    refreshAgain = false;
    resetPlayback();
    q('room').hidden = true;
    q('messages').replaceChildren();
    q('participants').textContent = '';
    q('chat').reset();
  }
  async function leave() {
    if (roomId) await roomRpc('leave', { p_room: roomId });
    closeLocal();
    await lobby();
  }

  async function syncPlayer(force) {
    if (!snapshot || !ready || video.readyState < 1) return;
    const action = planRoomPlayback(snapshot.room, video, Date.now() + offset, force ? -1 : version);
    if (!action) return;
    const before = roomId;
    if (action.seek) video.currentTime = action.targetSeconds;
    if (action.play) await video.play();
    else video.pause();
    if (before === roomId) version = action.version;
  }

  function renderRoom() {
    const host = isHost();
    q('participants').textContent = snapshot.members.filter(user => user.status === 'active')
      .map(user => user.login + (user.role === 'host' ? ' (ведущий)' : '')).join(' · ');
    q('play').hidden = !host;
    q('seek').hidden = !host;
    q('invite').hidden = !host;
    q('play').disabled = !ready;
    q('seek').disabled = !ready || !Number.isFinite(video.duration);
    q('play').textContent = snapshot.room.state === 'playing' ? 'Пауза для всех' : 'Начать для всех';
    q('leave').textContent = host ? 'Закрыть комнату' : 'Выйти из комнаты';
  }

  function renderMessages(rows, members) {
    const key = rows.map(row => row.id).concat(members.map(m => m.login)).join(',');
    if (key === renderedMessages) return;
    renderedMessages = key;
    const node = q('messages');
    const atBottom = node.scrollHeight - node.clientHeight - node.scrollTop < 35;
    node.replaceChildren(...rows.reverse().map(row => {
      const author = members.find(member => member.user_id === row.author_id)?.login;
      const p = element('p');
      p.append(element('strong', (author || 'Участник') + ': '), document.createTextNode(row.body));
      const time = element('time', new Date(row.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
      time.dateTime = row.created_at;
      p.append(document.createTextNode(' '), time);
      return p;
    }));
    if (atBottom) node.scrollTop = node.scrollHeight;
  }

  async function refresh(force = false) {
    if (!roomId || disposed) return;
    forceSync ||= force;
    if (syncing) { refreshAgain = true; return; }
    const id = roomId;
    const requestedForce = forceSync;
    forceSync = false;
    syncing = true;
    try {
      const sent = Date.now();
      const fresh = await roomRpc('snapshot', { p_room: id });
      if (disposed || id !== roomId) return;
      setClock(fresh.server_at, sent);
      if (fresh.room.status !== 'open' || Date.parse(fresh.room.expires_at) <= Date.now() + offset) {
        closeLocal();
        tell('Комната закрыта.');
        await lobby();
        return;
      }
      snapshot = fresh;
      renderRoom();
      const firstSource = sourcePromise === undefined;
      sourcePromise ??= loadSource(fresh.room).then(() => true).catch(error => { showError(error); return false; });
      if (firstSource && isHost()) {
        void run(async () => {
          const friends = await api('friends', 'POST', { p_action: 'list' });
          if (id !== roomId || disposed) return;
          const select = q('invite').elements.friend;
          select.replaceChildren(...friends.friends.map(friend => new Option(friend.login, friend.login)));
          q('invite').querySelector('button').disabled = !friends.friends.length;
        });
      }
      if (await sourcePromise && id === roomId && !disposed) {
        try {
          await syncPlayer(requestedForce);
          if (id === roomId && ready && firstSource) tell('');
          else if (id === roomId && firstSource) tell('Нажми «Готов», когда плеер загрузится.');
        } catch { if (id === roomId) tell('Браузер ждёт нажатия «Готов / догнать комнату».'); }
      }
      if (id !== roomId || disposed) return;
      const rows = await roomRequest('tsuzuki_watch_messages?select=id,author_id,body,created_at&room_id=eq.' + id + '&order=created_at.desc,id.desc&limit=100');
      if (id === roomId && !disposed) renderMessages(rows, fresh.members);
    } catch (error) {
      if (id !== roomId || disposed) return;
      if (closed.has(error.code)) { closeLocal(); tell('Доступ к комнате закрыт.'); await lobby().catch(showError); }
      else tell('Связь с комнатой потеряна. Пробую восстановить…');
    } finally {
      syncing = false;
      if (refreshAgain) { refreshAgain = false; queueMicrotask(() => refresh()); }
    }
  }

  async function command(state, seconds) {
    if (!isHost() || !roomId || !ready || !Number.isFinite(seconds) || sending) return;
    sending = true;
    try {
      const sent = Date.now();
      const reply = await roomRpc('command', {
        p_room: roomId, p_version: snapshot.version, p_state: state,
        p_position_ms: Math.max(0, Math.round(seconds * 1000)),
      });
      setClock(reply.server_at, sent);
      await refresh(true);
    } finally { sending = false; }
  }
  video.addEventListener('loadedmetadata', () => {
    q('seek').max = Number.isFinite(video.duration) ? video.duration : 0;
    if (snapshot) renderRoom();
    refresh(true);
  });
  video.addEventListener('timeupdate', () => {
    const seconds = Math.floor(video.currentTime);
    if (document.activeElement !== q('seek')) q('seek').value = video.currentTime;
    q('time').textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  });
  video.addEventListener('ended', () => {
    if (isHost() && snapshot?.room.state === 'playing') void run(() => command('paused', video.currentTime));
  });
  q('ready').onclick = () => run(async () => {
    if (!snapshot || video.readyState < 1) { tell('Видео ещё загружается.'); return; }
    ready = true;
    const playing = snapshot.room.state === 'playing';
    await video.play();
    if (!playing) video.pause();
    if (!roomId || disposed) return;
    tell('');
    renderRoom();
    await refresh(true);
  });
  q('play').onclick = () => run(() => command(snapshot.room.state === 'playing' ? 'paused' : 'playing', video.currentTime));
  q('seek').onchange = () => run(() => command(snapshot.room.state, Number(q('seek').value)));
  q('mute').onclick = () => { video.muted = !video.muted; q('mute').textContent = video.muted ? 'Включить звук' : 'Выключить звук'; };
  q('logout').onclick = () => run(async () => {
    if (roomId) await leave();
    await api('logout', 'POST', {});
    await account();
  });
  q('leave').onclick = () => run(leave);
  q('refresh').onclick = () => run(lobby);
  bindForm('auth', async (data, form) => {
    await api('login', 'POST', { login: data.get('login'), password: data.get('password') });
    form.reset();
    await account();
  });
  bindForm('invite', async data => {
    await roomRpc('invite', { p_room: roomId, p_login: data.get('friend') });
    tell('Приглашение отправлено. Друг увидит его в бете.');
  });
  bindForm('chat', async (data, form) => {
    const body = data.get('message').trim();
    if (!body) return;
    const id = roomId;
    if (!pendingChat || pendingChat.body !== body) pendingChat = { body, id: crypto.randomUUID() };
    await roomRpc('chat', { p_room: id, p_client_id: pendingChat.id, p_body: body });
    if (id !== roomId) return;
    pendingChat = undefined;
    form.reset();
    refresh();
  });
  async function search(query) {
    if (!await allowRoomSource()) return;
    const releases = await searchReleases(query);
    if (disposed || roomId) return;
    q('releases').replaceChildren(...(releases.length ? releases.map(release => control(releaseTitle(release), () => run(async () => {
      const list = await releaseEpisodes(release.id);
      if (disposed || roomId) return;
      const playable = list.filter(entry => Number.isInteger(Number(entry.ordinal)) && (entry.hls_720 || entry.hls_480 || entry.hls_1080));
      q('releases').replaceChildren(element('strong', releaseTitle(release)), ...(playable.length
        ? playable.map(entry => control('Серия ' + entry.ordinal, () => run(() => create({
          title_id: Number(release.id), episode: Number(entry.ordinal), source_key: String(release.id), source_kind: 'anilibria',
        }))))
        : [element('span', 'Поддерживаемых серий нет.')]));
    }))) : [element('span', 'Ничего не найдено.')]));
  }
  bindForm('search', data => search(data.get('query')));
  bindForm('plans', async data => {
    q('plans-list').replaceChildren();
    const result = await roomRpc('shared_plans', { p_login: data.get('login') });
    if (disposed) return;
    q('plans-list').replaceChildren(...(result.titles.length
      ? result.titles.map(title => control(title.title, () => run(() => search(title.title))))
      : [element('span', 'Общих тайтлов в планах пока нет.')]));
  });

  const foreground = () => { if (!document.hidden) roomId ? refresh(true) : run(lobby); };
  document.addEventListener('visibilitychange', foreground);
  window.addEventListener('online', foreground);
  const poll = setInterval(() => {
    if (document.hidden) return;
    if (!roomId) { void run(lobby); return; }
    pollCount += 1;
    if (!connected || pollCount % 2 === 0) refresh(pollCount % 2 === 0);
  }, 3500);
  q('retry-account').onclick = () => {
    const retry = q('retry-account');
    if (retry.disabled) return;
    retry.disabled = true;
    tell('Подключаемся к комнатам…');
    void run(account).finally(() => { retry.disabled = false; });
  };
  void run(account);
  return () => {
    disposed = true;
    root.classList.remove('watch-beta');
    clearInterval(poll);
    document.removeEventListener('visibilitychange', foreground);
    window.removeEventListener('online', foreground);
    closeLocal();
  };
}
