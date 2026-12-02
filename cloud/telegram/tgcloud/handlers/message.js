// ============================================================
//  Tsuzuki Telegram bot — минимальный обработчик /start и /app.
//  Mini App URL не хардкодим: получаем username бота через getMe,
//  а Main Mini App настраивается в BotFather (см. HANDOFF-TELEGRAM.md).
// ============================================================
import { api } from 'sdk';

const START_COMMAND = /^\/(?:start|app|open)(?:@[A-Za-z0-9_]+)?(?:\s|$)/i;

export default async function (message) {
  const text = String(message?.text || '').trim();
  if (!START_COMMAND.test(text)) return;

  const me = await api.getMe();
  const appLink = `https://t.me/${me.username}?startapp`;

  await api.sendMessage({
    chat_id: message.chat.id,
    text: 'Tsuzuki — аниме-трекер в Telegram.\n\nКаталог, библиотека, прогресс и плеер — в одном Mini App.',
    disable_web_page_preview: true,
    reply_markup: {
      inline_keyboard: [[
        { text: 'Открыть Tsuzuki', url: appLink },
      ]],
    },
  });
}
