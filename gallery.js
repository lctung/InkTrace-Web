(function () {
  'use strict';

  const getElement = id => document.getElementById(id);
  const PAGE_SIZE = 48;
  const dialog = getElement('gallery-settings-dialog');
  const status = getElement('gallery-status');
  const chapters = getElement('gallery-chapters');
  const content = getElement('gallery-content');
  const columns = getElement('gallery-columns');
  let configuration = null;
  let papers = [];
  let selectedTitle = '';
  let privateRepository = false;
  let listController = null;
  let viewController = null;
  let observer = null;
  const objectUrls = new Set();

  if (new URLSearchParams(window.location.search).get('mode') === 'developer') {
    getElement('gallery-home').href = 'index.html?mode=developer';
  }
  try {
    const theme = localStorage.getItem('inktrace-web-theme');
    if (['system', 'light', 'dark'].includes(theme)) {
      document.documentElement.dataset.theme = theme;
    }
    const saved = JSON.parse(localStorage.getItem('inktrace-github') || 'null');
    if (saved) {
      const token = saved.rememberToken === true ? saved.token || '' : '';
      configuration = InkTraceGitHub.configureRead(saved.owner, saved.repo, token);
    }
  } catch { }

  function showStatus(message, error = false) {
    status.textContent = message;
    status.hidden = !message;
    status.classList.toggle('error', error);
  }

  // 換章節時取消預覽請求並釋放 Blob URL。
  function clearView() {
    viewController?.abort();
    observer?.disconnect();
    for (const url of objectUrls) {
      URL.revokeObjectURL(url);
    }
    objectUrls.clear();
    columns.replaceChildren();
    content.hidden = true;
  }

  function repositoryUrl(path = '') {
    const { owner, repo } = configuration;
    return `https://github.com/${owner}/${repo}${path}`;
  }

  function showSettings() {
    getElement('gallery-owner').value = configuration?.owner || '';
    getElement('gallery-repo').value = configuration?.repo || '';
    const input = getElement('gallery-token');
    input.value = '';
    input.placeholder = configuration?.token ? '已設定，留空沿用' : '公開倉庫可留空';
    getElement('gallery-settings-status').textContent = '';
    dialog.showModal();
  }

  // 題字格、缺件狀態與按需載入的 SVG 預覽。
  function renderPaper(paper) {
    clearView();
    viewController = new AbortController();
    const { signal } = viewController;
    const config = configuration;
    const queue = [];
    let running = 0;
    const pendingImages = new WeakMap();

    async function loadImage(task) {
      running++;
      try {
        const blob = await InkTraceGitHub.readSvg(config, task.file.sha, signal);
        if (signal.aborted) {
          return;
        }
        const url = URL.createObjectURL(blob);
        objectUrls.add(url);
        task.image.src = url;
      } catch (error) {
        if (!signal.aborted) {
          task.retry.hidden = false;
          task.retry.title = error.message;
        }
      } finally {
        running--;
        pump();
      }
    }

    function pump() {
      if (signal.aborted) {
        return;
      }
      while (running < 4 && queue.length) {
        loadImage(queue.shift());
      }
    }

    if (privateRepository && 'IntersectionObserver' in window) {
      observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            observer.unobserve(entry.target);
            queue.push(pendingImages.get(entry.target));
          }
        }
        pump();
      }, { rootMargin: '250px' });
    }

    function createCard(file) {
      const card = document.createElement('div');
      card.className = 'glyph-card';
      if (file.missing) {
        card.className += ' glyph-missing';
        const character = document.createElement('div');
        character.className = 'glyph-placeholder';
        character.textContent = file.character;
        const missing = document.createElement('span');
        missing.textContent = '未上傳';
        card.append(character, missing);
        return card;
      }
      const link = document.createElement('a');
      const path = file.path.split('/').map(encodeURIComponent).join('/');
      link.href = repositoryUrl(`/blob/main/${path}`);
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      const image = document.createElement('img');
      image.alt = file.name;
      image.loading = 'lazy';
      image.decoding = 'async';
      link.setAttribute('aria-label', file.name);
      link.append(image);
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'button outline';
      retry.textContent = '重試';
      retry.hidden = true;
      const task = { file, image, retry };
      image.onload = () => {
        retry.hidden = true;
      };
      image.onerror = () => {
        retry.hidden = false;
      };
      function start() {
        retry.hidden = true;
        if (privateRepository) {
          queue.push(task);
          pump();
        } else {
          image.src = `https://raw.githubusercontent.com/${config.owner}/${config.repo}/main/${path}?v=${encodeURIComponent(file.sha)}`;
        }
      }
      retry.onclick = start;
      card.append(link, retry);
      if (privateRepository && observer) {
        pendingImages.set(image, task);
        observer.observe(image);
      } else {
        start();
      }
      return card;
    }

    getElement('gallery-paper-title').textContent = paper.title;
    content.hidden = false;
    for (const [key, label] of [['regular', '工整'], ['rough', '潦草']]) {
      const section = document.createElement('section');
      section.className = 'gallery-column';
      const heading = document.createElement('h3');
      heading.textContent = label;
      const count = document.createElement('span');
      const uploaded = paper[key].filter(file => !file.missing && !file.extra).length;
      const missing = paper[key].filter(file => file.missing).length;
      count.textContent = paper.known
        ? `已上傳 ${uploaded} · 缺 ${missing}`
        : `${paper[key].length} 字`;
      heading.append(count);
      const grid = document.createElement('div');
      grid.className = 'gallery-grid';
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'button outline gallery-more';
      let shown = 0;
      function appendPage() {
        const next = paper.known
          ? paper[key].length
          : Math.min(shown + PAGE_SIZE, paper[key].length);
        for (const file of paper[key].slice(shown, next)) {
          grid.append(createCard(file));
        }
        shown = next;
        more.textContent = `顯示更多（還有 ${paper[key].length - shown} 字）`;
        more.hidden = shown === paper[key].length;
      }
      more.onclick = appendPage;
      section.append(heading, grid, more);
      if (!paper[key].length) {
        const empty = document.createElement('p');
        empty.className = 'hint';
        empty.textContent = '尚無 SVG';
        grid.append(empty);
      }
      columns.append(section);
      appendPage();
    }
  }

  // 搜尋與稿紙側欄。
  function render() {
    const query = getElement('gallery-search').value.trim().toLocaleLowerCase();
    const matching = papers.map(paper => {
      const matchesTitle = paper.title.toLocaleLowerCase().includes(query);
      const filter = file => matchesTitle || file.name.toLocaleLowerCase().includes(query)
        || (file.character || '').toLocaleLowerCase().includes(query);
      return { ...paper, regular: paper.regular.filter(filter), rough: paper.rough.filter(filter) };
    }).filter(paper => paper.regular.length || paper.rough.length);
    chapters.replaceChildren();
    if (!matching.length) {
      clearView();
      showStatus(query ? '找不到符合的字跡。' : '這個倉庫尚無已上傳的 SVG 字跡。');
      return;
    }
    const selected = matching.find(paper => paper.title === selectedTitle) || matching[0];
    selectedTitle = selected.title;
    for (const paper of matching) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button outline';
      button.setAttribute('aria-current', String(paper.title === selectedTitle));
      button.classList.toggle('gallery-unmatched', !paper.known);
      const title = document.createElement('span');
      title.textContent = paper.title;
      button.append(title);
      if (paper.known) {
        const count = document.createElement('small');
        const slots = [...paper.regular, ...paper.rough];
        count.textContent = `缺 ${slots.filter(file => file.missing).length}`;
        button.append(count);
      }
      button.onclick = () => {
        selectedTitle = paper.title;
        render();
      };
      chapters.append(button);
    }
    showStatus('');
    renderPaper(selected);
  }

  // 遠端讀取與目前分頁的設定。
  async function reload() {
    if (!configuration) {
      showSettings();
      return;
    }
    listController?.abort();
    const controller = new AbortController();
    listController = controller;
    clearView();
    chapters.replaceChildren();
    papers = [];
    const refresh = getElement('gallery-refresh');
    refresh.disabled = true;
    getElement('gallery-source').textContent = `${configuration.owner}/${configuration.repo} · main`;
    const link = getElement('gallery-repository');
    link.href = repositoryUrl();
    link.hidden = false;
    showStatus('正在讀取 GitHub 字跡…');
    try {
      const result = await InkTraceGitHub.listHandwriting(configuration, controller.signal);
      if (controller.signal.aborted) {
        return;
      }
      if (!Array.isArray(window.InkTraceBuiltInPapers)) {
        throw Error('找不到預設稿紙清單，請確認 papers/built-in.js 已載入。');
      }
      papers = InkTraceGallery.reconcile(result.papers, window.InkTraceBuiltInPapers);
      privateRepository = result.private;
      render();
    } catch (error) {
      if (!controller.signal.aborted) {
        showStatus(error.status === 404
          ? '找不到倉庫或 main 分支。私人倉庫請在 GitHub 設定填入 Token。'
          : error.message, true);
      }
    } finally {
      if (listController === controller) {
        refresh.disabled = false;
      }
    }
  }

  getElement('gallery-settings').onclick = showSettings;
  getElement('gallery-settings-close').onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    getElement('gallery-token').value = '';
  });
  getElement('gallery-settings-form').onsubmit = event => {
    event.preventDefault();
    try {
      configuration = InkTraceGitHub.configureRead(
        getElement('gallery-owner').value.trim(),
        getElement('gallery-repo').value.trim(),
        getElement('gallery-token').value.trim() || configuration?.token || '',
      );
      dialog.close();
      reload();
    } catch (error) {
      getElement('gallery-settings-status').textContent = error.message;
    }
  };
  getElement('gallery-refresh').onclick = reload;
  let searchTimer;
  getElement('gallery-search').oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      if (papers.length) {
        render();
      }
    }, 200);
  };
  window.addEventListener('pagehide', () => {
    listController?.abort();
    clearView();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) {
      reload();
    }
  });
  reload();
})();
