(function (root) {
  'use strict';

  function repository(owner, repo) {
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(owner)) {
      throw Error('GitHub 帳號名稱格式不正確。');
    }
    if (!/^[A-Za-z0-9_.-]{1,100}$/.test(repo) || repo === '.' || repo === '..') {
      throw Error('倉庫名稱格式不正確。');
    }
    return { owner, repo };
  }

  function configure(owner, repo, token) {
    const target = repository(owner, repo);
    if (!/^[A-Za-z0-9_]{10,512}$/.test(token)) {
      throw Error('請填入有效的 Personal Access Token。');
    }
    return {
      ...target,
      token,
      configured: true
    };
  }

  function configureRead(owner, repo, token = '') {
    return token
      ? configure(owner, repo, token)
      : { ...repository(owner, repo), configured: true };
  }

  // 共用驗證、取消請求與 API 錯誤處理。
  async function request(config, path, body, signal) {
    if (!config.configured) {
      throw Error('請先設定 GitHub。');
    }
    const headers = { Accept: 'application/vnd.github+json' };
    if (config.token) {
      headers.Authorization = `Bearer ${config.token}`;
    }
    if (body) {
      headers['Content-Type'] = 'application/json';
    }
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) {
      controller.abort();
    }
    const timeout = setTimeout(() => controller.abort(), 25000);
    try {
      const response = await fetch(`https://api.github.com/repos/${config.owner}/${config.repo}${path}`, {
        method: body ? 'PUT' : 'GET',
        headers,
        body: body ? JSON.stringify(body) : undefined,
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
      });
      if (response.ok) {
        return await response.json();
      }
      const messages = {
        401: 'Token 無效或已過期。',
        403: 'GitHub 拒絕存取，請確認 Token 權限或 API 請求額度，稍後再試。',
        404: '找不到倉庫、main 分支或檔案。',
        409: 'GitHub 檔案有衝突，請重試。',
        422: 'GitHub 拒絕寫入，請檢查 main 分支規則。',
      };
      const error = Error(messages[response.status] || `GitHub 回報 HTTP ${response.status}。`);
      error.status = response.status;
      throw error;
    } catch (error) {
      if (signal?.aborted) {
        throw new DOMException('已取消讀取。', 'AbortError');
      }
      if (error.name === 'AbortError' || error instanceof TypeError) {
        throw Error('無法連線 GitHub。若已送出上傳，請先確認倉庫，再重試。');
      }
      throw error;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', cancel);
    }
  }

  // 字跡頁唯讀清單與 SVG 讀取。
  function groupHandwriting(entries) {
    const papers = new Map();
    for (const entry of entries) {
      if (entry.type !== 'blob' || entry.mode === '120000') {
        continue;
      }
      const match = /^([^/]+)\/(工整|潦草)\/([^/]+\.svg)$/i.exec(entry.path);
      if (!match) {
        continue;
      }
      const [, title, side, name] = match;
      if (!papers.has(title)) {
        papers.set(title, { title, regular: [], rough: [] });
      }
      papers.get(title)[side === '工整' ? 'regular' : 'rough'].push({
        name, path: `font_dataset/${entry.path}`, sha: entry.sha,
      });
    }
    const collator = new Intl.Collator('zh-Hant', { numeric: true });
    for (const paper of papers.values()) {
      paper.regular.sort((a, b) => collator.compare(a.name, b.name));
      paper.rough.sort((a, b) => collator.compare(a.name, b.name));
    }
    return Array.from(papers.values()).sort((a, b) => collator.compare(a.title, b.title));
  }

  async function readTree(config, sha, signal, recursive = false) {
    const path = `/git/trees/${encodeURIComponent(sha)}${recursive ? '?recursive=1' : ''}`;
    const tree = await request(config, path, undefined, signal);
    if (!Array.isArray(tree.tree) || (tree.truncated && !recursive)) {
      throw Error('GitHub 未回傳完整目錄，請稍後重新載入。');
    }
    return tree;
  }

  async function listHandwriting(config, signal) {
    const info = await request(config, '', undefined, signal);
    const rootTree = await readTree(config, 'main', signal);
    const dataset = rootTree.tree.find(entry => entry.type === 'tree' && entry.path === 'font_dataset');
    if (!dataset) {
      return { papers: [], private: Boolean(info.private) };
    }
    const result = await readTree(config, dataset.sha, signal, true);
    let entries = result.tree;
    if (result.truncated) {
      entries = [];
      const pending = [{ sha: dataset.sha, path: '' }];
      while (pending.length) {
        const directory = pending.shift();
        const tree = await readTree(config, directory.sha, signal);
        for (const entry of tree.tree) {
          const path = directory.path ? `${directory.path}/${entry.path}` : entry.path;
          const parts = path.split('/');
          const isPaperDirectory = parts.length === 1;
          const isHandwritingDirectory = parts.length === 2 && ['工整', '潦草'].includes(parts[1]);
          if (entry.type === 'tree' && (isPaperDirectory || isHandwritingDirectory)) {
            pending.push({ sha: entry.sha, path });
          } else if (entry.type === 'blob') {
            entries.push({ ...entry, path });
          }
        }
      }
    }
    return { papers: groupHandwriting(entries), private: Boolean(info.private) };
  }

  async function readSvg(config, sha, signal) {
    const file = await request(config, `/git/blobs/${encodeURIComponent(sha)}`, undefined, signal);
    if (file.encoding !== 'base64' || typeof file.content !== 'string') {
      throw Error('無法讀取 SVG 內容。');
    }
    const bytes = Uint8Array.from(atob(file.content.replace(/\s/g, '')), character => character.charCodeAt(0));
    return new Blob([bytes], { type: 'image/svg+xml' });
  }

  // 寫入權限確認與 SVG 上傳。
  async function check(config) {
    const repo = await request(config, '');
    if (repo.archived || repo.permissions?.push === false) {
      throw Error('倉庫唯讀或沒有寫入權限。');
    }
    await request(config, '/branches/main');
  }

  async function upload(config, title, character, side, svg, filename = root.InkTrace.name(character)) {
    const folders = ['font_dataset', root.InkTrace.title(title)];
    if (side === 'rough') {
      folders.push('潦草');
    } else {
      folders.push('工整');
    }
    const path = [...folders, filename].map(encodeURIComponent).join('/');
    const endpoint = `/contents/${path}`;
    let sha;
    try {
      const old = await request(config, `${endpoint}?ref=main`);
      if (old.type !== 'file' || !old.sha) {
        throw Error('目標路徑不是一般檔案。');
      }
      sha = old.sha;
    } catch (error) {
      if (error.status !== 404) {
        throw error;
      }
    }
    // Generated SVG contains only ASCII XML markup and numeric coordinates.
    const body = { message: `Update ${side} SVG for ${character}`, content: btoa(svg), branch: 'main' };
    if (sha) {
      body.sha = sha;
    }
    const result = await request(config, endpoint, body);
    if (!result.content?.sha) {
      throw Error('GitHub 未確認檔案，請到倉庫檢查。');
    }
    return { sha: result.content.sha, url: `https://github.com/${config.owner}/${config.repo}/blob/main/${path}` };
  }

  root.InkTraceGitHub = { configure, configureRead, check, upload, listHandwriting, readSvg };
})(globalThis);
