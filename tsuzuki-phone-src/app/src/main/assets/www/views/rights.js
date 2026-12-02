// ИЗМЕНЕНО В 1.7.0
export function render(root) {
 root.innerHTML = '<div class="page"><a href="#/settings">← Настройки</a><h1>Правообладателям</h1><p>Tsuzuki показывает сведения о произведениях и предоставляет доступ к сторонним видеоресурсам. Видеофайлы размещены на сторонних сервисах.</p><p>Для обращения создайте заявку в GitHub Issues. Укажите произведение, адрес страницы или идентификатор тайтла, ссылку на спорный материал и сведения о своих правах. Не публикуйте документы с персональными данными в открытом обращении.</p><p>Целевой срок первоначального ответа — 24 часа. Мы рассматриваем обращения и апелляции и можем ограничить доступ к карточке. Для удаления видео обратитесь также на размещающий его ресурс.</p><button class="btn" id="issues">Открыть обращения GitHub</button><p><a href="#/terms">Соглашение</a> · <a href="#/privacy">Политика конфиденциальности</a></p></div>';
 root.querySelector('#issues').onclick = async () => {
   try {
     const response = await fetch('https://api.github.com/repositories/1449356634');
     if (!response.ok) throw new Error('GitHub недоступен');
     const repo = await response.json();
     if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(repo.html_url)) throw new Error('Неверный адрес');
     await window.api.openExternal(repo.html_url + '/issues');
   } catch {
     root.querySelector('#issues').textContent = 'Не удалось открыть GitHub. Попробуйте позже.';
   }
 };
}
