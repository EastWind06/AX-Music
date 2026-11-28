/**
 * App - 渲染进程主逻辑
 * 负责：界面渲染、视图切换、事件绑定、推荐流程编排
 */
const App = (() => {
  const $ = sel => document.querySelector(sel);
  const $$ = sel => Array.from(document.querySelectorAll(sel));
  const content = $('#content');
  let currentView = 'discover';
  let currentPlaylists = [];
  let lastSearchResults = [];
  let candidatePool = []; // 推荐候选池缓存
  let searchTimer = null;
  let toastTimer = null;
  let lyricLines = [];
  let lyricTimer = null;
  let lyricManualUntil = 0;   // 手动滚动歌词后暂停自动跟随的时间戳

  /* ---------- 主题 ---------- */
  const THEMES = [
    { id: 'coral', name: '珊瑚', color: '#e8604c', desc: '默认暖红' },
    { id: 'azure', name: '晴空', color: '#3b7cf6', desc: '清爽蓝调' },
    { id: 'jade', name: '竹青', color: '#12a179', desc: '静谧青绿' },
    { id: 'violet', name: '紫鸢', color: '#7c5cf7', desc: '柔和紫调' },
    { id: 'amber', name: '暖阳', color: '#dd8a15', desc: '暖杏橘色' },
    { id: 'dark', name: '暗夜', color: '#f0654f', desc: '深色护眼' }
  ];
  function applyTheme(id) {
    if (!THEMES.some(t => t.id === id)) id = 'coral';
    document.documentElement.dataset.theme = id;
    try { localStorage.setItem('ax-theme', id); } catch (e) {}
    $$('.theme-card').forEach(c => c.classList.toggle('active', c.dataset.themeId === id));
  }
  function setTheme(id) {
    applyTheme(id);
    Store.setSetting('theme', id);
  }

  /* ---------- 工具 ---------- */
  function showToast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
  }
  window.showToast = showToast;

  function esc(str) {
    return String(str || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function fmtPlayCount(n) {
    if (!n) return '';
    if (n > 100000000) return (n / 100000000).toFixed(1) + '亿';
    if (n > 10000) return (n / 10000).toFixed(1) + '万';
    return String(n);
  }

  /* ---------- 从封面提取主色调（类似波点音乐） ---------- */
  const colorCache = {};
  function applyCoverTint(coverUrl, fallback) {
    if (!coverUrl) { setTint(fallback || [43, 36, 34]); return; }
    if (colorCache[coverUrl]) { setTint(colorCache[coverUrl]); return; }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const cv = document.createElement('canvas');
        cv.width = cv.height = 24;
        const cx = cv.getContext('2d');
        cx.drawImage(img, 0, 0, 24, 24);
        const px = cx.getImageData(0, 0, 24, 24).data;
        // 过滤接近黑/白的像素，取加权平均作为主色调
        let r = 0, g = 0, b = 0, n = 0;
        for (let i = 0; i < px.length; i += 4) {
          const R = px[i], G = px[i + 1], B = px[i + 2];
          const max = Math.max(R, G, B), min = Math.min(R, G, B);
          if (max < 25 || min > 235 || max - min < 12) continue;
          r += R; g += G; b += B; n++;
        }
        if (!n) { setTint(fallback || [43, 36, 34]); return; }
        r = Math.round(r / n); g = Math.round(g / n); b = Math.round(b / n);
        // 暗化到适合做背景的深度（保留色调倾向）
        const k = 0.32;
        const tint = [
          Math.round(Math.min(255, r * k + 18)),
          Math.round(Math.min(255, g * k + 14)),
          Math.round(Math.min(255, b * k + 14))
        ];
        colorCache[coverUrl] = tint;
        setTint(tint);
      } catch (e) {
        // 跨域封面无法读取像素，回退到默认
        setTint(fallback || [43, 36, 34]);
      }
    };
    img.onerror = () => setTint(fallback || [43, 36, 34]);
    img.src = coverUrl;
    // 立即用回退色，图片加载后再切换
    setTint(fallback || [43, 36, 34]);
  }

  function setTint(rgb) {
    document.documentElement.style.setProperty('--imm-rgb', rgb.join(','));
    document.documentElement.style.setProperty('--imm-accent', `rgb(${Math.min(255, Math.round(rgb[0] * 1.9 + 70))},${Math.min(255, Math.round(rgb[1] * 1.9 + 100))},${Math.min(255, Math.round(rgb[2] * 1.9 + 110))})`);
  }

  // 无法从封面取色时，按歌曲标签推断一个兜底色调
  function defaultTintFor(song) {
    const tags = (song && song.tags) || [];
    if (tags.includes('电子') || tags.includes('舞曲')) return [52, 38, 78];
    if (tags.includes('古风') || tags.includes('古典')) return [58, 50, 74];
    if (tags.includes('民谣') || tags.includes('轻音乐')) return [40, 58, 52];
    if (tags.includes('摇滚') || tags.includes('励志')) return [72, 42, 40];
    if (tags.includes('伤感') || tags.includes('抒情')) return [44, 44, 68];
    return [43, 36, 34];
  }

  /* ---------- 歌曲行渲染 ---------- */
  function songRowHTML(song, idx, showReason = false) {
    const playing = Player.currentSong() && String(Player.currentSong().id) === String(song.id);
    const liked = Store.isFavorite(song.id);
    const reasonHTML = showReason && song.recoReason
      ? `<span class="reco-reason">✦ ${esc(song.recoReason)}</span>` : '';
    const scoreHTML = showReason && song.recoScore !== undefined
      ? `<div class="score-bar"><div class="bar-bg"><div class="bar-fill" style="width:${song.recoScore}%"></div></div><span class="bar-num">${song.recoScore}</span></div>` : '';
    return `
      <div class="song-row ${playing ? 'playing' : ''}" data-idx="${idx}" data-songid="${song.id}">
        <div class="idx">${playing ? '♪' : idx + 1}</div>
        <div class="song-main">
          <button class="song-cover-btn" data-act="detail" title="查看歌曲封面与歌词">
            ${song.cover ? `<img class="song-cover" src="${esc(song.cover)}" loading="lazy" onerror="this.style.display='none'">` : '<span class="song-cover-ph">♪</span>'}
          </button>
          <div class="song-name" title="${esc(song.title)}">${esc(song.title)}${reasonHTML}</div>
        </div>
        <div class="song-artist" title="${esc(song.artist || '')}">${esc(song.artist || '')}</div>
        <div class="song-album" title="${esc(song.album)}">${esc(song.album)}</div>
        <div class="song-dur">${Player.fmtTime(song.duration / 1000)}</div>
        <div class="song-actions">
          ${showReason ? '' : scoreHTML}
          <button class="mini-btn like-btn ${liked ? 'liked' : ''}" data-act="like" title="喜欢">
            <svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
          </button>
          <button class="mini-btn" data-act="add" title="添加到播放列表">
            <svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>
          </button>
          <button class="mini-btn" data-act="addpl" title="加入歌单">
            <svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M3 10h12v2H3zm0-4h12v2H3zm0 8h8v2H3zm14-1v3h-3v2h3v3h2v-3h3v-2h-3v-3z"/></svg>
          </button>
        </div>
      </div>`;
  }

  function bindSongRows(songs, opts = {}) {
    $$('.song-row').forEach(row => {
      row.addEventListener('dblclick', () => {
        const idx = parseInt(row.dataset.idx);
        Player.setQueue(songs, idx);
        updatePlayerBar();
      });
      row.addEventListener('click', e => {
        const btn = e.target.closest('[data-act]');
        if (btn) {
          e.stopPropagation();
          const song = songs[parseInt(row.dataset.idx)];
          if (btn.dataset.act === 'like') {
            const liked = Store.toggleFavorite(song);
            btn.classList.toggle('liked', liked);
            showToast(liked ? '已加入我喜欢的' : '已取消喜欢');
          } else if (btn.dataset.act === 'add') {
            Player.addToQueue([song]);
            updateDrawer();
            showToast('已添加到播放列表');
          } else if (btn.dataset.act === 'addpl') {
            openAddToPlaylist(song);
          } else if (btn.dataset.act === 'removepl' && opts.playlistId) {
            Store.removeSongFromPlaylist(opts.playlistId, song.songId || song.id);
            showToast('已从歌单移除');
            renderPlaylistSongs(Store.getPlaylist(opts.playlistId));
          } else if (btn.dataset.act === 'detail') {
            openSongDetail(song, songs);
          }
        }
      });
    });
  }

  /* ---------- 各视图渲染 ---------- */
  async function renderDiscover() {
    currentView = 'discover';
    $$('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.view === 'discover'));
    content.innerHTML = `
      <div class="discover-grid">
        <div class="disc-banner green clickable" id="discHotBanner" title="查看潮趣日推全部歌曲">
          <div class="disc-text">
            <h2>潮趣日推</h2>
            <p>「为你量身打造的专属歌单」</p>
            <button class="disc-play" id="discHotPlay" title="播放全部"><svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M8 5v14l11-7z"/></svg></button>
          </div>
          <div class="disc-cover" id="discHotCover"></div>
        </div>
        <div class="disc-banner purple clickable" id="discNewBanner" title="查看新歌大赏全部歌曲">
          <div class="disc-text">
            <h2>新歌大赏</h2>
            <p>「为你量身打造的专属歌单」</p>
            <button class="disc-play" id="discNewPlay" title="播放全部"><svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M8 5v14l11-7z"/></svg></button>
          </div>
          <div class="disc-cover" id="discNewCover"></div>
        </div>
      </div>
      <div class="section-heading"><h2>宝藏歌单库</h2><span class="heading-sub">网友真实合集 · 持续更新</span><button class="icon-btn" id="treasureMore" title="换一批"><svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M17.65 6.35A7.95 7.95 0 0 0 12 4a8 8 0 1 0 8 8h-2a6 6 0 1 1-1.76-4.24L13 11h7V4l-2.35 2.35z"/></svg></button></div>
      <div class="treasure-grid" id="treasureGrid"><div class="loading-small">加载中...</div></div>
      <div class="chart-columns">
        <div class="chart-col">
          <div class="chart-head"><h2>热歌榜 <button class="icon-btn chart-play" id="chartHotPlay" title="播放全部"><svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M8 5v14l11-7z"/></svg></button></h2><span class="chart-time" id="chartHotTime"></span></div>
          <div id="chartHot"><div class="loading-small">加载中...</div></div>
        </div>
        <div class="chart-col">
          <div class="chart-head"><h2>新歌榜 <button class="icon-btn chart-play" id="chartNewPlay" title="播放全部"><svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M8 5v14l11-7z"/></svg></button></h2><span class="chart-time" id="chartNewTime"></span></div>
          <div id="chartNew"><div class="loading-small">加载中...</div></div>
        </div>
      </div>
    `;
    await loadDiscoverData();
  }

  function dedupeSongs(list) {
    const seen = new Set();
    return list.filter(s => { const k = String(s.id) + '|' + s.source; if (seen.has(k)) return false; seen.add(k); return true; });
  }

  function chartRowHTML(song, idx) {
    return `
      <div class="chart-row" data-idx="${idx}">
        <span class="cr-num ${idx < 3 ? 'top' : ''}">${idx + 1}</span>
        <div class="cr-cover">${song.cover ? `<img src="${esc(song.cover)}" loading="lazy" onerror="this.style.display='none'">` : '<span>♪</span>'}</div>
        <div class="cr-info">
          <div class="cr-name" title="${esc(song.title)}">${esc(song.title)}</div>
          <div class="cr-artist" title="${esc(song.artist)}">${esc(song.artist)}</div>
        </div>
      </div>`;
  }

  /** 每日个性化「潮趣日推」：基于听歌画像从候选池生成，当天内稳定不变 */
  let dailyDiscoverCache = { date: '', songs: null };
  async function getDailyDiscoverSongs() {
    const today = new Date().toDateString();
    if (dailyDiscoverCache.date === today && dailyDiscoverCache.songs && dailyDiscoverCache.songs.length) {
      return dailyDiscoverCache.songs;
    }
    let songs = [];
    try {
      const pool = dedupeSongs(await ensureCandidatePool());
      const events = Store.getEvents();
      const favorites = Store.getFavorites();
      // 15% 探索度：大部分根据口味推，少量热歌惊喜
      songs = Recommender.recommend(pool, events, favorites, 30, 0.15);
    } catch (e) { console.error('daily discover failed', e); }
    if (!songs.length) {
      // 无画像时兜底：热门经典
      try { songs = dedupeSongs(await ensureCandidatePool()).slice(0, 30); } catch (e) {}
    }
    dailyDiscoverCache = { date: today, songs };
    return songs;
  }

  async function loadDiscoverData() {
    try {
      const charts = await MusicAPI.getCharts();
      const hot = charts.hot || [];
      const nw = charts.new || [];

      // 推荐候选池只放热歌榜前 20（新歌榜仅用于页面展示，避免小众新歌混入推荐）
      candidatePool = dedupeSongs(hot.slice(0, 20));

      if (charts.error) showToast('榜单加载失败，请检查网络');

      // Discover 大卡：潮趣日推（个性化每日推荐）/ 新歌大赏（新歌榜）
      const dailySongs = await getDailyDiscoverSongs();
      const hotCoverEl = $('#discHotCover');
      if (hotCoverEl && dailySongs[0]) hotCoverEl.innerHTML = dailySongs[0].cover ? `<img src="${esc(dailySongs[0].cover)}">` : '';
      const newCoverEl = $('#discNewCover');
      if (newCoverEl && nw[0]) newCoverEl.innerHTML = nw[0].cover ? `<img src="${esc(nw[0].cover)}">` : '';
      $('#discHotPlay').addEventListener('click', e => {
        e.stopPropagation();
        if (!dailySongs.length) return;
        Player.setQueue(dailySongs.slice(0, 30), 0); updatePlayerBar(); showToast('开始播放潮趣日推');
      });
      $('#discNewPlay').addEventListener('click', e => {
        e.stopPropagation();
        if (!nw.length) return;
        Player.setQueue(nw.slice(0, 30), 0); updatePlayerBar(); showToast('开始播放新歌大赏');
      });
      // 大卡整体可点：进入歌单详情页
      $('#discHotBanner').addEventListener('click', () => {
        if (!dailySongs.length) { showToast('推荐加载中，请稍候'); return; }
        openPlaylistView({
          name: '潮趣日推',
          cover: dailySongs[0] && dailySongs[0].cover,
          sub: '为你量身打造的专属歌单 · 根据你的听歌口味每日生成',
          songs: dailySongs.slice(0, 30)
        });
      });
      $('#discNewBanner').addEventListener('click', () => {
        if (!nw.length) { showToast('榜单加载中，请稍候'); return; }
        openPlaylistView({
          name: '新歌大赏',
          cover: nw[0] && nw[0].cover,
          sub: '为你量身打造的专属歌单 · 每日更新' + (charts.updateTime ? ' · 更新于 ' + charts.updateTime : ''),
          songs: nw.slice(0, 30)
        });
      });

      // 宝藏歌单库：网易云歌单广场的真实网友合集（带播放量，实时更新，支持换一批）
      // 每次进入页面从随机页开始，避免每次打开都是同样的歌单
      const TREASURE_MAX_PAGE = 40;
      const randTreasureOffset = (exclude) => {
        let o;
        do { o = Math.floor(Math.random() * TREASURE_MAX_PAGE) * 10; } while (o === exclude);
        return o;
      };
      let treasureOffset = randTreasureOffset(-1);
      async function renderTreasure() {
        const grid = $('#treasureGrid');
        if (!grid) return;
        grid.innerHTML = '<div class="loading-small">加载中...</div>';
        let pls = [];
        // 启动初期接口未就绪会拿不到数据，自动重试 3 次（间隔 3s）
        for (let i = 0; i < 3 && !pls.length; i++) {
          if (i) await new Promise(r => setTimeout(r, 3000));
          pls = await MusicAPI.treasurePlaylists(10, treasureOffset).catch(() => []);
        }
        if (!pls.length) {
          grid.innerHTML = '<div class="empty-state">歌单加载失败，请点右上角刷新重试</div>';
          return;
        }
        grid.innerHTML = pls.map((p, i) => `
          <div class="treasure-card" data-pidx="${i}" title="${esc(p.name)}${p.creator ? '\n创建者: ' + p.creator : ''}">
            <div class="tc-cover">${p.cover ? `<img src="${esc(p.cover)}" loading="lazy">` : '<span>♪</span>'}
              <span class="tc-count"><svg viewBox="0 0 24 24" width="10" height="10"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>${MusicAPI.fmtPlayCount(p.playCount)}</span>
            </div>
            <div class="tc-name" title="${esc(p.name)}">${esc(p.name)}</div>
            <div class="tc-sub">${p.trackCount ? p.trackCount + ' 首' : ''}${p.creator ? (p.trackCount ? ' · ' : '') + 'by ' + esc(p.creator) : ''}</div>
          </div>`).join('');
        $$('.treasure-card').forEach(card => {
          card.addEventListener('click', async () => {
            const p = pls[parseInt(card.dataset.pidx)];
            showToast('正在打开歌单「' + p.name + '」...');
            try {
              const detail = await MusicAPI.playlistDetail(p.id);
              if (!detail.songs || !detail.songs.length) { showToast('歌单暂时加载不出来，请稍后再试'); return; }
              openPlaylistView({
                name: p.name,
                cover: p.cover || detail.cover,
                sub: (p.creator ? 'by ' + p.creator + ' · ' : '') + (p.trackCount || detail.songs.length) + ' 首 · 网友合集',
                description: detail.description,
                songs: detail.songs.slice(0, 60),
                fromView: 'discover'
              });
            } catch (e) { showToast('歌单加载失败：' + (e.message || '网络异常')); }
          });
        });
      }
      renderTreasure();
      const tmore = $('#treasureMore');
      if (tmore) tmore.addEventListener('click', async () => {
        // 换一批 = 跳到新的随机页，每次看到的内容都不同
        treasureOffset = randTreasureOffset(treasureOffset);
        renderTreasure();
      });

      // 热歌榜 / 新歌榜（前 10）
      const hotEl = $('#chartHot');
      if (hotEl) hotEl.innerHTML = hot.length
        ? hot.slice(0, 10).map((s, i) => chartRowHTML(s, i)).join('')
        : '<div class="empty-state">榜单加载失败</div>';
      const nwEl = $('#chartNew');
      if (nwEl) nwEl.innerHTML = nw.length
        ? nw.slice(0, 10).map((s, i) => chartRowHTML(s, i)).join('')
        : '<div class="empty-state">榜单加载失败</div>';
      $('#chartHotTime').textContent = charts.updateTime ? `更新时间: ${charts.updateTime}` : '';
      $('#chartNewTime').textContent = charts.updateTime ? `更新时间: ${charts.updateTime}` : '';
      $('#chartHotPlay').addEventListener('click', () => { if (hot.length) { Player.setQueue(hot.slice(0, 30), 0); updatePlayerBar(); } });
      $('#chartNewPlay').addEventListener('click', () => { if (nw.length) { Player.setQueue(nw.slice(0, 30), 0); updatePlayerBar(); } });
      $$('.chart-row').forEach(row => {
        row.addEventListener('click', () => {
          const idx = parseInt(row.dataset.idx);
          const isHot = row.closest('#chartHot');
          const list = isHot ? hot : nw;
          openSongDetail(list[idx], list.slice(0, 30));
        });
      });
    } catch (e) {
      console.error(e);
      showToast('加载数据失败，请检查网络连接');
      const hotEl = $('#chartHot');
      if (hotEl) hotEl.innerHTML = '<div class="empty-state">加载失败</div>';
      const nwEl = $('#chartNew');
      if (nwEl) nwEl.innerHTML = '<div class="empty-state">加载失败</div>';
    }
  }

  function updateSidebarPlaylists(playlists) {
    const el = $('#sidebarPlaylists');
    el.innerHTML = playlists.slice(0, 12).map((pl, i) => `
      <div class="sidebar-playlist" data-plidx="${i}">
        ${pl.cover ? `<img class="sp-cover" src="${esc(pl.cover)}" loading="lazy">` : '<div class="sp-cover"></div>'}
        <span class="sp-name" title="${esc(pl.name)}">${esc(pl.name)}</span>
      </div>`).join('');
    $$('.sidebar-playlist').forEach(item => {
      item.addEventListener('click', async () => {
        const pl = currentPlaylists[parseInt(item.dataset.plidx)];
        const detail = await MusicAPI.playlistDetail(pl.id);
        openPlaylistView(detail);
      });
    });
  }

  /** 渲染歌单搜索结果（卡片网格） */
  function renderPlaylistResults(pls, keyword, resultBox) {
    if (!pls || !pls.length) {
      resultBox.innerHTML = `<div class="empty-state"><h3>没有找到相关歌单</h3><p>换个关键词试试，比如「周杰伦」「华语」「民谣」「夜跑」<br>也可以切换到「单曲」搜索歌曲</p></div>`;
      return;
    }
    resultBox.innerHTML = `
      <div class="pl-result-head">共 ${pls.length} 个歌单 · 点开可一键收藏到我的歌单</div>
      <div class="pl-result-grid">
        ${pls.map(p => `<div class="pl-result-card" data-plid="${esc(p.id)}" data-plname="${esc(p.name)}">
          <div class="prc-cover">
            ${p.cover ? `<img src="${esc(p.cover)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none'">` : '<span>♪</span>'}
            <span class="prc-play">${MusicAPI.fmtPlayCount(p.playCount || 0)}</span>
          </div>
          <div class="prc-name" title="${esc(p.name)}">${esc(p.name)}</div>
          <div class="prc-meta">${p.count ? p.count + ' 首' : ''}</div>
        </div>`).join('')}
      </div>`;
    $$('.pl-result-card').forEach(card => {
      card.addEventListener('click', async () => {
        const id = card.dataset.plid;
        showToast('正在打开歌单...');
        let d = null;
        try { d = await MusicAPI.playlistDetail(id); } catch (e) { d = null; }
        if (!d || !d.songs || !d.songs.length) { showToast('歌单加载失败或为空，请重试'); return; }
        openPlaylistView({
          name: d.name || card.dataset.plname,
          cover: d.cover,
          sub: (d.description || '').slice(0, 50) || '来自歌单广场',
          songs: d.songs,
          fromView: 'search',
          externalId: id
        });
      });
    });
  }

  function openPlaylistView(detail) {
    const fromView = detail.fromView || (currentView !== 'playlist' ? currentView : 'discover');
    currentView = 'playlist';
    exitImmersive();
    $$('.nav-item').forEach(n => n.classList.remove('active'));
    content.innerHTML = `
      <div class="playlist-page">
        <button class="detail-back" id="playlistBack" title="返回"><svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/></svg>返回</button>
        <div class="playlist-hero">
          <div class="ph-cover">${detail.cover ? `<img src="${esc(detail.cover)}" onerror="this.parentElement.classList.add('ph-fallback');this.remove()">` : '<span>♪</span>'}</div>
          <div class="ph-info">
            <h1>${esc(detail.name)}</h1>
            <p class="ph-sub">[ ${esc(detail.sub || '为你量身打造的专属歌单')} ]</p>
            <div class="ph-actions">
              <button class="hero-btn" id="playAllBtn"><svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M8 5v14l11-7z"/></svg> 播放全部</button>
              <button class="hero-btn ghost" id="collectPlBtn">＋ 收藏到我的歌单</button>
              <span class="ph-count">共 ${detail.songs.length} 首</span>
            </div>
          </div>
        </div>
        <div class="song-list">
          <div class="list-header"><span>#</span><span>歌曲</span><span>歌手</span><span>专辑</span><span>时长</span><span></span></div>
          ${detail.songs.map((s, i) => songRowHTML(s, i)).join('')}
        </div>
      </div>
    `;
    $('#playlistBack').addEventListener('click', () => {
      if (fromView === 'favorite') renderFavorites();
      else if (fromView === 'recommend') renderRecommend();
      else if (fromView === 'recent') renderRecent();
      else if (fromView === 'search') doSearch(currentSearchKeyword, currentSearchSource, 'playlist');
      else renderDiscover();
    });
    $('#playAllBtn').addEventListener('click', () => {
      Player.setQueue(detail.songs, 0); updatePlayerBar(); showToast('开始播放歌单');
    });
    // 收藏他人歌单到我的歌单（整份歌曲复制，自动去重、重名自动编号）
    const collectBtn = $('#collectPlBtn');
    if (collectBtn) collectBtn.addEventListener('click', () => {
      const base = String(detail.name || '收藏的歌单').slice(0, 34);
      let name = base, n = 2;
      while (Store.getPlaylists().some(p => p.name === name)) name = base + ' (' + (n++) + ')';
      const pl = Store.createPlaylist(name);
      let added = 0;
      detail.songs.forEach(s => { const r = Store.addSongToPlaylist(pl.id, s); if (r && r.ok) added++; });
      collectBtn.textContent = '✓ 已收藏';
      collectBtn.disabled = true;
      collectBtn.style.opacity = '.65';
      showToast(added ? `已收藏到「${name}」· ${added} 首` : `「${name}」里的歌都已在我的歌单中`);
    });
    bindSongRows(detail.songs);
    content.scrollTop = 0;
  }

  /* ---------- 推荐视图 ---------- */
  async function renderRecommend() {
    currentView = 'recommend';
    $$('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.view === 'recommend'));

    const stats = Store.getStats();
    const profile = (() => { Recommender.buildProfile(Store.getEvents(), Store.getFavorites()); return Recommender.getProfileSummary(); })();

    content.innerHTML = `
      <div class="page-header" style="display:flex;align-items:center;justify-content:space-between">
        <div>
          <h1>✦ 私人推荐</h1>
          <p>基于你的听歌习惯智能生成，每次推荐都不一样。听得越多，推荐越准。</p>
        </div>
        <button class="hero-btn" id="startRoamBtn" style="padding:11px 22px;font-size:13px">▶ 开启私人漫游</button>
      </div>
      <div class="profile-card">
        <h3><svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm0 18a8 8 0 1 1 8-8 8 8 0 0 1-8 8zm-1-13h2v6h-2zm0 8h2v2h-2z"/></svg> 你的音乐画像</h3>
        <div class="profile-stats">
          <div class="stat-item"><div class="stat-num">${stats.plays}</div><div class="stat-label">播放次数</div></div>
          <div class="stat-item"><div class="stat-num">${stats.completes}</div><div class="stat-label">完整播放</div></div>
          <div class="stat-item"><div class="stat-num">${stats.favorites}</div><div class="stat-label">收藏歌曲</div></div>
          <div class="stat-item"><div class="stat-num">${stats.uniqueArtists}</div><div class="stat-label">听过歌手</div></div>
        </div>
        <div class="tag-cloud" id="profileTags">
          ${profile.topTags.length ? profile.topTags.map((t, i) => `<span class="tag-chip ${i < 3 ? 'hot' : ''}">${esc(t.tag)}</span>`).join('') : '<span class="tag-chip">还没有足够数据，多听几首歌吧</span>'}
        </div>
      </div>
      <div class="section-heading">
        <h2>为你推荐</h2>
        <div style="display:flex;gap:10px;align-items:center">
          <span style="font-size:12px;color:var(--text-sub)">探索度</span>
          <input type="range" id="exploreSlider" min="0" max="60" value="10" style="width:90px">
          <button class="hero-btn" id="regenBtn" style="padding:7px 15px;font-size:12px">↻ 换一批</button>
        </div>
      </div>
      <div id="recoList"><div class="loading-small">正在分析你的喜好并生成推荐...</div></div>
    `;

    $('#regenBtn').addEventListener('click', () => generateRecommendations());
    $('#exploreSlider').addEventListener('change', () => generateRecommendations());
    $('#startRoamBtn').addEventListener('click', () => startRoaming());

    await generateRecommendations();
  }

  async function generateRecommendations() {
    const listEl = $('#recoList');
    if (!listEl) return;
    listEl.innerHTML = '<div class="loading-small">正在分析你的喜好并生成推荐...</div>';

    try {
      // 候选池：真实热歌榜 + 新歌榜 + 经典金曲搜索（全部是知名歌曲，无演示假歌）
      const pool = dedupeSongs((await ensureCandidatePool()).concat(Store.getFavorites()));
      const exploreRate = parseInt($('#exploreSlider') ? $('#exploreSlider').value : 10) / 100;
      const events = Store.getEvents();
      const favorites = Store.getFavorites();

      const songs = Recommender.recommend(pool, events, favorites, 40, exploreRate);
      if (!songs.length) {
        listEl.innerHTML = '<div class="empty-state"><h3>暂时没有可推荐的歌曲</h3><p>请检查音源连接后重试</p></div>';
        return;
      }

      listEl.innerHTML = `
        <div class="song-list">
          <div class="list-header"><span>#</span><span>歌曲（推荐理由）</span><span>歌手</span><span>专辑</span><span>时长</span><span></span></div>
          ${songs.map((s, i) => songRowHTML(s, i, true)).join('')}
        </div>`;
      bindSongRows(songs);

      // 双击推荐歌曲时，把整个推荐列表设为播放队列（类似 QQ 音乐私人漫游）
      $$('.song-row', listEl).forEach(row => {
        row.addEventListener('dblclick', () => {
          Store.recordEvent('search', null, { query: 'recommend-play' });
        }, { once: true });
      });
    } catch (e) {
      console.error(e);
      listEl.innerHTML = '<div class="empty-state"><h3>推荐生成失败</h3><p>' + esc(e.message) + '</p></div>';
    }
  }

  /* ---------- 沉浸式推荐播放（私人漫游） ---------- */
  let roamSongs = [];
  let roamIndex = 0;
  let extraPool = []; // 经典金曲补充池（缓存）

  /** 推荐候选池：热歌榜 + 经典金曲搜索，全是真实知名歌曲（新歌榜仅用于发现页展示，避免小众新歌混入推荐） */
  async function ensureCandidatePool() {
    if (candidatePool.length < 100) {
      const charts = await MusicAPI.getCharts().catch(() => ({ hot: [], new: [] }));
      candidatePool = dedupeSongs(candidatePool.concat((charts.hot || []).slice(0, 20)));
    }
    if (extraPool.length < 30) {
      try { extraPool = dedupeSongs(extraPool.concat(await MusicAPI.search('怀旧金曲', 12, 1, 'wy'))); } catch (e) { /* 忽略 */ }
      try { extraPool = dedupeSongs(extraPool.concat(await MusicAPI.search('经典老歌', 12, 1, 'wy'))); } catch (e) { /* 忽略 */ }
      try { extraPool = dedupeSongs(extraPool.concat(await MusicAPI.search('流行老歌', 12, 1, 'wy'))); } catch (e) { /* 忽略 */ }
      try { extraPool = dedupeSongs(extraPool.concat(await MusicAPI.search('热门金曲', 12, 1, 'wy'))); } catch (e) { /* 忽略 */ }
    }
    return candidatePool.concat(extraPool);
  }

  async function buildRoamQueue() {
    const favorites = Store.getFavorites();
    const pool = dedupeSongs((await ensureCandidatePool()).concat(favorites));
    const exploreRate = parseInt($('#exploreSlider') ? $('#exploreSlider').value : 10) / 100;
    return Recommender.recommend(pool, Store.getEvents(), favorites, 30, exploreRate);
  }

  async function startRoaming() {
    showToast('正在生成私人漫游队列...');
    let songs = await buildRoamQueue();
    if (!songs.length) { showToast('暂无可推荐歌曲'); return; }

    roamSongs = songs;
    roamIndex = 0;
    enterImmersive();
    Player.setMode('loop');
    Player.setQueue(songs, 0);
    renderImmersive();
  }

  function enterImmersive() {
    document.body.classList.add('immersive');
    currentView = 'immersive';
    $$('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.view === 'recommend'));
    content.innerHTML = `
      <div class="imm-topbar">
        <button id="immBack" title="返回推荐列表"><svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/></svg></button>
        <button id="immRefresh" title="换一批推荐"><svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M17.65 6.35A7.958 7.958 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/></svg></button>
      </div>
      <div class="imm-wrap" id="immWrap"></div>
      <div class="imm-counter" id="immCounter"></div>
    `;
    $('#immBack').addEventListener('click', () => { exitImmersive(); renderRecommend(); });
    $('#immRefresh').addEventListener('click', async () => {
      const songs = await buildRoamQueue();
      if (songs.length) {
        roamSongs = songs; roamIndex = 0;
        Player.setQueue(songs, 0);
        renderImmersive();
        showToast('已换一批推荐');
      }
    });
  }

  function exitImmersive() {
    document.body.classList.remove('immersive');
    $('#immBgLayer').style.backgroundImage = '';
  }

  function renderImmersive() {
    const song = Player.currentSong();
    const wrap = $('#immWrap');
    if (!wrap || !song) return;

    // 词曲作者从 raw 元数据中提取（演示曲库无此信息则留空）
    const raw = song.raw || {};
    const lyricist = raw.lrcBy || raw.lyricist || '';
    const composer = raw.composer || '';

    wrap.innerHTML = `
      <img class="imm-cover" src="${esc(song.cover)}" alt="封面">
      <div class="imm-info">
        <div class="imm-small-title">${esc(song.title)}</div>
        <div class="imm-small-artist">${esc(song.artist)}</div>
        <div class="imm-big-title">${esc(song.title)} - ${esc(song.artist)}</div>
        ${lyricist ? `<div class="imm-meta-row"><span class="imm-label">词：</span>${esc(lyricist)}</div>` : ''}
        ${composer ? `<div class="imm-meta-row dim"><span class="imm-label">曲：</span>${esc(composer)}</div>` : ''}
        ${song.recoReason ? `<div class="imm-reason">✦ ${esc(song.recoReason)} · 为你推荐</div>` : ''}
      </div>
    `;

    // 背景封面（模糊放大）+ 从封面提取主色调
    if (song.cover) {
      $('#immBgLayer').style.backgroundImage = `url("${song.cover}")`;
      applyCoverTint(song.cover, defaultTintFor(song));
    } else {
      $('#immBgLayer').style.backgroundImage = '';
      setTint(defaultTintFor(song));
    }

    const counter = $('#immCounter');
    if (counter) counter.textContent = `${roamIndex + 1} / ${roamSongs.length} · 私人漫游`;
    updatePlayerBar();
  }

  /* ---------- 我喜欢的 ---------- */
  function renderFavorites() {
    currentView = 'favorite';
    $$('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.view === 'favorite'));
    const favorites = Store.getFavorites();
    if (!favorites.length) {
      content.innerHTML = '<div class="empty-state"><svg viewBox="0 0 24 24" width="56" height="56"><path fill="currentColor" d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg><h3>还没有喜欢的歌曲</h3><p>点击歌曲列表中的 ♡ 收藏你喜欢的音乐</p></div>';
      return;
    }
    content.innerHTML = `
      <div class="page-header">
        <h1>我喜欢的音乐</h1>
        <p>共 ${favorites.length} 首 · 这些歌曲会显著提升推荐准确度</p>
        <button class="hero-btn" id="playFavs" style="margin-top:14px">▶ 播放全部</button>
      </div>
      <div class="song-list">
        <div class="list-header"><span>#</span><span>歌曲</span><span>歌手</span><span>专辑</span><span>时长</span><span></span></div>
        ${favorites.map((s, i) => songRowHTML(s, i)).join('')}
      </div>`;
    $('#playFavs').addEventListener('click', () => { Player.setQueue(favorites, 0); updatePlayerBar(); });
    bindSongRows(favorites);
  }

  /* ---------- 加入歌单 ---------- */
  let pendingAddSong = null;
  function openAddToPlaylist(song) {
    if (!song) return;
    pendingAddSong = song;
    const nameEl = $('#addPlSongName');
    if (nameEl) nameEl.textContent = `${song.title || ''}${song.artist ? ' · ' + song.artist : ''}`;
    renderAddPlList();
    const ov = $('#addPlOverlay');
    if (ov) ov.style.display = 'flex';
    const inp = $('#addPlNewName');
    if (inp) { inp.value = ''; setTimeout(() => inp.focus(), 60); }
  }
  function closeAddPl() {
    const ov = $('#addPlOverlay');
    if (ov) ov.style.display = 'none';
    pendingAddSong = null;
  }
  function renderAddPlList() {
    const box = $('#addPlList');
    if (!box) return;
    const pls = Store.getPlaylists();
    const key = s => String(s && s.source || '') + '|' + String(s && (s.songId || s.id) || '');
    const k = key(pendingAddSong);
    box.innerHTML = pls.length
      ? pls.map(pl => {
          const inIt = (pl.songs || []).some(s => key(s) === k);
          return `<div class="add-pl-item ${inIt ? 'in-it' : ''}" data-plid="${esc(pl.id)}">
            <span class="add-pl-item-name">${esc(pl.name)}</span>
            <span class="add-pl-item-count">${(pl.songs || []).length} 首${inIt ? ' · 已加入' : ''}</span>
          </div>`;
        }).join('')
      : '<div class="add-pl-empty">还没有歌单，在下面输入名字新建一个吧</div>';
    $$('#addPlList .add-pl-item').forEach(item => {
      item.addEventListener('click', () => {
        const pl = Store.getPlaylist(item.dataset.plid);
        const r = Store.addSongToPlaylist(item.dataset.plid, pendingAddSong);
        if (r.ok) { showToast(`已加入「${pl ? pl.name : '歌单'}」`); closeAddPl(); }
        else if (r.reason === 'duplicate') { showToast('这首歌已经在歌单里了'); renderAddPlList(); }
        else showToast('歌单不存在，请重新选择');
      });
    });
  }
  function doCreateAndAdd() {
    if (!pendingAddSong) return;
    const inp = $('#addPlNewName');
    const name = (inp && inp.value.trim()) || `我的歌单 ${Store.getPlaylists().length + 1}`;
    const pl = Store.createPlaylist(name);
    Store.addSongToPlaylist(pl.id, pendingAddSong);
    showToast(`已新建「${name}」并加入这首歌`);
    closeAddPl();
  }

  /* ---------- 我的歌单 ---------- */
  function renderMyPlaylists() {
    currentView = 'playlists';
    currentPlaylistDetailId = null;
    $$('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.view === 'playlists'));
    const pls = Store.getPlaylists();
    content.innerHTML = `
      <div class="page-header">
        <h1>我的歌单</h1>
        <p>${pls.length ? `共 ${pls.length} 个歌单 · 保存在本机` : '先建一个空歌单，之后把喜欢的歌逐首加进来'}</p>
      </div>
      <div class="pl-save-bar">
        <input id="plNameInput" class="pl-name-input" type="text" maxlength="40" placeholder="给新歌单起个名字（留空自动命名）">
        <button class="hero-btn" id="plCreateEmpty">＋ 新建空歌单</button>
      </div>
      ${pls.length ? `<div class="my-pl-grid">${pls.map((pl, i) => {
        const songs = Array.isArray(pl.songs) ? pl.songs : [];
        const coverSong = songs.find(s => s && s.cover) || null;
        const d = new Date(pl.ts || Date.now());
        return `<div class="my-pl-card" data-plid="${esc(pl.id)}">
          <div class="my-pl-cover" data-act="open">${coverSong
            ? `<img src="${esc(coverSong.cover)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none'">`
            : '<span>♪</span>'}
            <div class="my-pl-count">${songs.length} 首</div>
          </div>
          <div class="my-pl-name" data-act="open" title="${esc(pl.name)}">${esc(pl.name)}</div>
          <div class="my-pl-meta">${d.getMonth() + 1}月${d.getDate()}日创建</div>
          <div class="my-pl-actions">
            <button class="mini-btn" data-act="open" title="查看/添加歌曲">＋ 加歌</button>
            <button class="mini-btn" data-act="play" title="播放歌单">▶ 播放</button>
            <button class="mini-btn del" data-act="del" title="删除歌单">删除</button>
          </div>
        </div>`;
      }).join('')}</div>` : '<div class="empty-state"><h3>还没有歌单</h3><p>先新建一个空歌单，再在歌曲列表里点「加入歌单」逐首收藏</p></div>'}`;

    const nameInput = $('#plNameInput');
    const createBtn = $('#plCreateEmpty');
    if (createBtn) createBtn.addEventListener('click', () => {
      const name = (nameInput && nameInput.value.trim()) || `我的歌单 ${Store.getPlaylists().length + 1}`;
      const pl = Store.createPlaylist(name);
      showToast(`已创建「${name}」`);
      renderPlaylistSongs(pl);
    });

    $$('.my-pl-card').forEach(card => {
      card.addEventListener('click', e => {
        const pl = Store.getPlaylist(card.dataset.plid);
        if (!pl) return;
        const act = (e.target.closest('[data-act]') || {}).dataset?.act;
        const songs = Array.isArray(pl.songs) ? pl.songs : [];
        if (act === 'del') {
          const t = e.target.closest('[data-act="del"]');
          if (t.dataset.confirm === '1') { Store.deletePlaylist(pl.id); showToast('已删除歌单'); renderMyPlaylists(); }
          else {
            t.dataset.confirm = '1';
            t.textContent = '确认删除?';
            setTimeout(() => { if (t.isConnected) { t.dataset.confirm = ''; t.textContent = '删除'; } }, 3000);
          }
          return;
        }
        if (act === 'play') {
          if (!songs.length) { showToast('歌单还是空的，先加几首歌吧'); return; }
          Player.setQueue(songs, 0); updatePlayerBar(); showToast(`开始播放「${pl.name}」`);
          return;
        }
        renderPlaylistSongs(pl);
      });
    });
  }

  function renderPlaylistSongs(pl) {
    const cur = Store.getPlaylist(pl.id) || pl;
    const songs = Array.isArray(cur.songs) ? cur.songs : [];
    currentView = 'playlists';
    currentPlaylistDetailId = cur.id;
    content.innerHTML = `
      <div class="page-header">
        <button class="pl-back" id="plBack">← 返回我的歌单</button>
        <div class="pl-detail-head">
          <h1 id="plTitle">${esc(cur.name)}</h1>
          <button class="mini-btn" id="plRename" title="重命名歌单">重命名</button>
        </div>
        <p>共 ${songs.length} 首 · 保存在本机</p>
        <div class="pl-detail-btns">
          <button class="hero-btn" id="plPlayAll" ${songs.length ? '' : 'disabled'}>▶ 播放全部</button>
          <button class="hero-btn ghost" id="plGoDiscover">＋ 去发现歌曲</button>
        </div>
      </div>
      ${songs.length ? `<div class="song-list">
        <div class="list-header"><span>#</span><span>歌曲</span><span>歌手</span><span>专辑</span><span>时长</span><span></span></div>
        ${songs.map((s, i) => songRowHTML(s, i)).join('')}
      </div>` : `<div class="empty-state"><h3>这个歌单还是空的</h3><p>去发现、搜索或推荐里，点每首歌的「加入歌单」按钮，把它收进来</p><button class="mini-btn" id="plGoDiscover2">去发现歌曲</button></div>`}`;
    $('#plBack').addEventListener('click', renderMyPlaylists);
    const goDiscover = () => { exitImmersive(); renderDiscover(); };
    const b1 = $('#plGoDiscover'), b2 = $('#plGoDiscover2');
    if (b1) b1.addEventListener('click', goDiscover);
    if (b2) b2.addEventListener('click', goDiscover);
    const playAll = $('#plPlayAll');
    if (playAll) playAll.addEventListener('click', () => {
      if (!songs.length) return;
      Player.setQueue(songs, 0); updatePlayerBar(); showToast(`开始播放「${cur.name}」`);
    });
    const renameBtn = $('#plRename');
    if (renameBtn) renameBtn.addEventListener('click', () => {
      const titleEl = $('#plTitle');
      if (!titleEl) return;
      const input = document.createElement('input');
      input.type = 'text'; input.maxLength = 40; input.value = cur.name;
      input.className = 'pl-rename-input';
      titleEl.replaceWith(input);
      input.focus(); input.select();
      let done = false;
      const commit = (saveIt) => {
        if (done) return; done = true;
        if (saveIt && input.value.trim()) { Store.renamePlaylist(cur.id, input.value.trim()); showToast('已重命名'); }
        renderPlaylistSongs(cur.id ? Store.getPlaylist(cur.id) || cur : cur);
      };
      input.addEventListener('keydown', e => {
        if (e.key === 'Enter') commit(true);
        else if (e.key === 'Escape') commit(false);
      });
      input.addEventListener('blur', () => commit(true));
    });
    // 每首歌追加「从歌单移除」按钮
    $$('.song-row').forEach(row => {
      const acts = row.querySelector('.song-actions');
      if (!acts) return;
      const btn = document.createElement('button');
      btn.className = 'mini-btn'; btn.dataset.act = 'removepl'; btn.title = '从歌单移除';
      btn.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M3 10h12v2H3zm0-4h12v2H3zm0 8h8v2H3zm14 1v6h-6v-2h4v-4z"/></svg>';
      acts.appendChild(btn);
    });
    bindSongRows(songs, { playlistId: cur.id });
    content.scrollTop = 0;
  }

  /* ---------- 最近播放视图 ---------- */
  function renderRecent() {
    currentView = 'recent';
    $$('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.view === 'recent'));

    // 从播放事件中按歌曲去重，保留最近一次播放时间
    const seen = new Map();
    Store.getEvents().filter(e => e.type === 'play' && e.id).forEach(e => {
      const key = String(e.id);
      const prev = seen.get(key);
      if (!prev || e.ts > prev.ts) seen.set(key, e);
    });
    const recents = [...seen.values()].sort((a, b) => b.ts - a.ts).slice(0, 100).map(e => ({
      id: e.id, title: e.title || '未知歌曲', artist: e.artist || '未知歌手',
      album: e.album || '', cover: e.cover || '', online: true, ts: e.ts
    }));

    if (!recents.length) {
      content.innerHTML = '<div class="empty-state"><svg viewBox="0 0 24 24" width="56" height="56"><path fill="currentColor" d="M13 3c-4.97 0-9 4.03-9 9H1l3.89 3.89.07.14L8.9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42C8.27 19.99 10.51 21 13 21c4.97 0 9-4.03 9-9s-4.03-9-9-9zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z"/></svg><h3>还没有播放记录</h3><p>播放的歌曲会出现在这里</p></div>';
      return;
    }

    const fmtTs = ts => {
      const d = new Date(ts);
      const pad = n => String(n).padStart(2, '0');
      const hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
      const today = new Date();
      if (d.toDateString() === today.toDateString()) return '今天 ' + hm;
      const y = new Date(today.getTime() - 86400000);
      if (d.toDateString() === y.toDateString()) return '昨天 ' + hm;
      return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hm;
    };

    content.innerHTML = `
      <div class="page-header">
        <h1>最近播放</h1>
        <p>共 ${recents.length} 首 · 按最近播放时间排序</p>
        <button class="hero-btn" id="playRecents" style="margin-top:14px">▶ 播放全部</button>
      </div>
      <div class="song-list">
        <div class="list-header"><span>#</span><span>歌曲</span><span>歌手</span><span>专辑</span><span>最近播放</span><span></span></div>
        ${recents.map((s, i) => `
          <div class="song-row" data-idx="${i}" data-songid="${s.id}">
            <div class="idx">${i + 1}</div>
            <div class="song-main">
              <button class="song-cover-btn" data-act="detail" title="查看歌曲封面与歌词">
                ${s.cover ? `<img class="song-cover" src="${esc(s.cover)}" loading="lazy" onerror="this.style.display='none'">` : '<span class="song-cover-ph">♪</span>'}
              </button>
              <div class="song-name" title="${esc(s.title)}">${esc(s.title)}</div>
            </div>
            <div class="song-artist">${esc(s.artist)}</div>
            <div class="song-album">${esc(s.album || '')}</div>
            <div class="song-dur">${fmtTs(s.ts)}</div>
            <div class="song-actions">
              <button class="mini-btn like-btn" data-act="like" title="喜欢"><svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg></button>
              <button class="mini-btn" data-act="add" title="添加到播放列表"><svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg></button>
              <button class="mini-btn" data-act="addpl" title="加入歌单"><svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M3 10h12v2H3zm0-4h12v2H3zm0 8h8v2H3zm14-1v3h-3v2h3v3h2v-3h3v-2h-3v-3z"/></svg></button>
            </div>
          </div>`).join('')}
      </div>`;

    $('#playRecents').addEventListener('click', () => { Player.setQueue(recents, 0); updatePlayerBar(); });
    bindSongRows(recents);

    // 事件里没存封面的，异步跨平台补齐
    recents.forEach(s => {
      if (s.cover) return;
      MusicAPI.getCover(s).then(url => {
        if (!url) return;
        s.cover = url;
        const row = content.querySelector(`.song-row[data-idx="${recents.indexOf(s)}"] .song-cover-btn`);
        if (row && currentView === 'recent') row.innerHTML = `<img class="song-cover" src="${esc(url)}" loading="lazy" onerror="this.style.display='none'">`;
      }).catch(() => {});
    });
  }

  /* ---------- 侧边栏底部：音源快速切换 ---------- */
  async function refreshSourceFooter() {
    const nameEl = $('#sourceQuickName');
    const dot = $('#apiStatusDot');
    if (!nameEl) return;
    let status = { ready: false, meta: null };
    let list = [];
    let disabledCount = 0;
    try {
      const st = await window.melody.lxStatus();
      const li = await window.melody.lxSourceList();
      status = st || status;
      list = (li && li.list) || [];
      disabledCount = (li && li.disabledCount) || 0;
    } catch (e) {}
    nameEl.textContent = (status.meta && status.meta.name)
      || (status.active && status.active.file ? status.active.file.replace(/\.js$/i, '') : '')
      || (list.length ? '音源未就绪' : '未加载音源');
    if (dot) { dot.classList.remove('online', 'offline'); dot.classList.add(status.ready ? 'online' : 'offline'); }
    const menu = $('#sourceQuickMenu');
    if (!menu) return;
    menu.innerHTML = list.map(s => `
      <div class="sqm-item ${s.active ? 'active' : ''}" data-dir="${s.dir}" data-file="${esc(s.file)}">
        <span class="sqm-check">${s.active ? '✓' : ''}</span>
        <span class="sqm-name">${esc(s.name)}</span>
        <span class="sqm-sub">${s.dir === 'user' ? '已导入' : '内置'}</span>
      </div>`).join('') + '<div class="sqm-manage" id="sqmManage">⚙ 音源管理与导入…</div>';
    $$('#sourceQuickMenu .sqm-item').forEach(item => {
      item.addEventListener('click', async e => {
        e.stopPropagation();
        if (item.classList.contains('active')) { closeSourceMenu(); return; }
        showToast('正在切换音源...');
        const res = await window.melody.lxSourceSwitch(item.dataset.dir, item.dataset.file);
        closeSourceMenu();
        if (res && res.ok) {
          showToast(res.ready ? '音源已切换：' + ((res.meta && res.meta.name) || item.dataset.file) : '音源已切换（脚本未就绪，请到设置查看日志）');
          // 同步刷新：侧边栏快切菜单 + 设置页音源列表（若在设置页）
          await Promise.all([refreshSourceFooter(), refreshSourceList()]);
        } else {
          showToast('切换失败：' + ((res && res.error) || '未知错误'));
        }
      });
    });
    const mg = $('#sqmManage');
    if (mg) mg.addEventListener('click', e => { e.stopPropagation(); closeSourceMenu(); renderSettings(); });
  }
  function closeSourceMenu() {
    const m = $('#sourceQuickMenu');
    if (m) m.classList.remove('open');
  }

  /** 刷新设置页音源列表（模块级：快切菜单与设置页共用，元素不存在时自动跳过） */
  async function refreshSourceList() {
    const el = $('#sourceList');
    if (!el) return;
    let list = [];
    let disabledCount = 0;
    try {
      const li = await window.melody.lxSourceList();
      list = (li && li.list) || [];
      disabledCount = (li && li.disabledCount) || 0;
    } catch (e) {}
    el.innerHTML = (list.length ? list.map(s => `
      <div class="source-row ${s.active ? 'active' : ''}">
        <div class="sr-info">
          <div class="sr-name">${esc(s.name)}${s.active ? '<span class="sr-active">当前使用</span>' : ''}</div>
          <div class="sr-meta">v${esc(s.version || '-')} · ${esc(s.author || '未知作者')} · ${s.dir === 'user' ? '已导入' : '内置'} · ${esc(s.file)}</div>
        </div>
        <div class="sr-actions">
          ${s.active ? '' : `<button class="mini-btn sr-use" data-dir="${s.dir}" data-file="${esc(s.file)}">使用</button>`}
          <button class="mini-btn sr-del" data-dir="${s.dir}" data-file="${esc(s.file)}" title="${s.dir === 'user' ? '删除该音源文件' : '从列表移除（可随时恢复）'}">${s.dir === 'user' ? '删除' : '移除'}</button>
        </div>
      </div>`).join('') : '<div class="empty-state">暂无音源，请导入 .js 音源脚本</div>')
      + (disabledCount ? `<div class="sr-restore" id="srRestore">已移除 ${disabledCount} 个内置音源 · 点击恢复显示</div>` : '');
    $$('#sourceList .sr-use').forEach(b => b.addEventListener('click', async () => {
      showToast('正在切换音源...');
      const res = await window.melody.lxSourceSwitch(b.dataset.dir, b.dataset.file);
      if (res && res.ok) {
        showToast(res.ready ? '音源已切换并生效' : '音源已切换（脚本未就绪，请查看运行日志）');
        await Promise.all([refreshSourceList(), refreshSourceFooter()]);
      } else {
        showToast('切换失败：' + ((res && res.error) || '未知错误'));
      }
    }));
    $$('#sourceList .sr-del').forEach(b => b.addEventListener('click', async () => {
      const res = await window.melody.lxSourceDelete(b.dataset.dir, b.dataset.file);
      if (res && res.ok) {
        showToast(b.dataset.dir === 'user' ? '已删除音源文件' : '已从列表移除内置音源（可在下方恢复）');
        await Promise.all([refreshSourceList(), refreshSourceFooter()]);
      } else showToast((res && res.error) || '删除失败');
    }));
    const restore = $('#srRestore');
    if (restore) restore.addEventListener('click', async () => {
      const res = await window.melody.lxSourceRestore();
      if (res && res.ok) { showToast('已恢复全部内置音源'); await Promise.all([refreshSourceList(), refreshSourceFooter()]); }
    });
  }

  /* ---------- 设置视图（音源管理 + 软件关于） ---------- */
  async function renderSettings() {
    currentView = 'settings';
    $$('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.view === 'settings'));
    let status = { ready: false, meta: null };
    try { status = await window.melody.lxStatus(); } catch (e) {}

    const meta = status.meta || {};
    const platforms = [['wy','网易云音乐'],['tx','QQ音乐'],['kw','酷我音乐'],['kg','酷狗音乐'],['mg','咪咕音乐']];

    content.innerHTML = `
      <div class="page-header">
        <h1>设置</h1>
        <p>音源管理、播放测试与软件信息</p>
      </div>

      <div class="profile-card">
        <h3>🎨 主题外观</h3>
        <p style="color:var(--text-sub);font-size:12px;margin-bottom:14px">选择喜欢的配色，立即生效并记住选择</p>
        <div class="theme-grid">
          ${THEMES.map(t => `<div class="theme-card" data-theme-id="${t.id}" title="${t.desc}">
            <span class="theme-swatch" style="background:${t.color}"></span>
            <span class="theme-name">${t.name}</span>
          </div>`).join('')}
        </div>
      </div>

      <div class="profile-card">
        <h3>🎵 音源列表</h3>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
          <span style="color:var(--text-sub);font-size:12px">点击「使用」切换音源，立即生效并记住选择</span>
          <button class="hero-btn" id="importSourceBtn" style="padding:7px 16px;font-size:12px">📁 导入音源脚本</button>
        </div>
        <div id="sourceList" class="source-list"><div class="loading-small">加载中...</div></div>
      </div>

      <div class="profile-card">
        <h3>📦 当前音源状态</h3>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px 24px;font-size:13px">
          <div><span style="color:var(--text-sub)">名称：</span><b>${esc(meta.name || '未加载')}</b></div>
          <div><span style="color:var(--text-sub)">版本：</span><b>${esc(meta.version || '-')}</b></div>
          <div><span style="color:var(--text-sub)">作者：</span><b>${esc(meta.author || '-')}</b></div>
          <div><span style="color:var(--text-sub)">状态：</span><b style="color:${status.ready ? '#34c759' : '#ff3b30'}">${status.ready ? '✓ 已就绪' : '✗ 未就绪'}</b></div>
        </div>
        <div style="margin-top:12px;font-size:12px;color:var(--text-sub)">${esc(meta.desc || '')}</div>
      </div>

      <div class="profile-card">
        <h3>🧪 播放链接测试</h3>
        <p style="color:var(--text-sub);font-size:12px;margin-bottom:14px">输入歌曲信息，测试音源能否解析出播放链接（歌名有助于妖狐等 API 匹配）</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:14px">
          <select id="testPlatform" style="padding:8px 12px;border:1px solid var(--border);border-radius:6px;background:var(--panel);color:var(--text)">
            ${platforms.map(p => `<option value="${p[0]}">${p[1]}</option>`).join('')}
          </select>
          <input type="text" id="testSongId" placeholder="歌曲 ID，如 186661" value="186661"
            style="padding:8px 12px;border:1px solid var(--border);border-radius:6px;width:170px;background:var(--panel);color:var(--text)">
          <input type="text" id="testSongName" placeholder="歌名（可选）" value="稻香"
            style="padding:8px 12px;border:1px solid var(--border);border-radius:6px;width:150px;background:var(--panel);color:var(--text)">
          <select id="testQuality" style="padding:8px 12px;border:1px solid var(--border);border-radius:6px;background:var(--panel);color:var(--text)">
            <option value="128k">128k</option><option value="320k">320k</option><option value="flac">FLAC</option><option value="master">母带</option>
          </select>
          <button class="hero-btn" id="runTest" style="padding:8px 18px;font-size:12px">开始测试</button>
        </div>
        <div id="testResult" style="background:var(--bg);border-radius:8px;padding:14px;font-size:12px;min-height:60px;font-family:monospace;white-space:pre-wrap;word-break:break-all">
          点击"开始测试"运行...
        </div>
      </div>

      <div class="profile-card">
        <h3>ℹ️ 关于软件</h3>
        <div class="about-row"><span class="about-label">软件名称</span><b>AX Music</b></div>
        <div class="about-row"><span class="about-label">版本</span><b>v2.0.14</b></div>
        <div class="about-row"><span class="about-label">软件作用</span><b>本地音乐播放器：多平台搜索播放、歌词与封面、个性化推荐、沉浸式漫游</b></div>
        <div class="about-row"><span class="about-label">作者</span><b>by 东风敬我桂花酒</b></div>
        <div class="about-row"><span class="about-label">开源许可</span><b>Apache License 2.0</b></div>
        <div class="about-row"><span class="about-label">内核</span><b>${/Chrome\/([\d.]+)/.exec(navigator.userAgent) ? 'Chromium ' + /Chrome\/([\d.]+)/.exec(navigator.userAgent)[1] : 'Electron'}</b></div>
        <div class="about-row"><span class="about-label">音源框架</span><b>LX Music 音源脚本兼容沙箱（不内置音源，用户自备导入）</b></div>
        <div class="about-row"><span class="about-label">搜索模块</span><b>洛雪 renderer.js 内置搜索 1:1 移植（小蜗/小枸/小秋/小芸/小蜜/聚合大会）</b></div>
        <div class="about-row"><span class="about-label">推荐引擎</span><b>画像 + 时间衰减 + 内容相似度 + ε-greedy 探索 + MMR 多样性</b></div>
        <div class="about-row"><span class="about-label">功能特性</span><b>沉浸式歌词漫游 · 封面取色背景 · 多音源切换 · 智能推荐播放</b></div>
        <div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border);color:var(--text-sub);font-size:11px">
          本软件仅供学习交流使用，音乐版权归各平台及版权方所有，请支持正版音乐。
        </div>
      </div>
    `;

    // 主题选择
    applyTheme(document.documentElement.dataset.theme || 'coral');
    $$('.theme-card').forEach(card => {
      card.addEventListener('click', () => {
        const id = card.dataset.themeId;
        setTheme(id);
        const t = THEMES.find(x => x.id === id);
        showToast('已切换主题：' + (t ? t.name : id));
      });
    });

    $('#importSourceBtn').addEventListener('click', async () => {
      const res = await window.melody.lxSourceImport();
      if (res && res.imported) showToast(`已导入 ${res.imported} 个音源脚本`);
      else if (res && res.error) showToast('导入失败：' + res.error);
      await Promise.all([refreshSourceList(), refreshSourceFooter()]);
    });
    refreshSourceList();

    $('#runTest').addEventListener('click', async () => {
      const src = $('#testPlatform').value;
      const id = $('#testSongId').value.trim();
      const name = ($('#testSongName')?.value || '').trim();
      const quality = $('#testQuality').value;
      if (!id) { showToast('请输入歌曲 ID'); return; }
      const resultEl = $('#testResult');
      resultEl.textContent = `正在测试 ${src} / ${id} / ${quality} ...`;

      const t0 = Date.now();
      const resp = await window.melody.lxCall('musicUrl', src, {
        musicInfo: { id, songId: id, source: src, name }, type: quality
      });
      const elapsed = Date.now() - t0;

      if (resp.error) {
        resultEl.textContent = `✗ 失败 (${elapsed}ms)\n错误: ${resp.error}`;
      } else if (resp.result && String(resp.result).startsWith('http')) {
        const url = String(resp.result);
        resultEl.textContent = `✓ 成功 (${elapsed}ms)\n音质: ${quality}\n链接: ${url.substring(0, 150)}${url.length > 150 ? '...' : ''}`;
        showToast('播放链接解析成功');
      } else {
        resultEl.textContent = `✗ 无有效链接 (${elapsed}ms)\n返回: ${JSON.stringify(resp.result)}`;
      }
    });

  }

  /* ---------- 搜索结果 ---------- */
  // 搜索音源标签（对齐洛雪：小枸=酷狗、小芸=网易、小秋=QQ、小蜗=酷我、聚合大会）
  const SEARCH_SOURCES = [
    { id: 'kw', label: '小蜗音乐' },
    { id: 'kg', label: '小枸音乐' },
    { id: 'tx', label: '小秋音乐' },
    { id: 'wy', label: '小芸音乐' },
    { id: 'mg', label: '小蜜音乐' },
    { id: 'all', label: '聚合大会' }
  ];
  let currentSearchKeyword = '';
  let currentSearchSource = 'kg';
  let currentSearchScope = 'song';   // song | playlist
  /** 搜索成功结果缓存：网络抖动时兜底，避免「有时候没结果、等会又有了」 */
  const searchResultCache = new Map();
  let lastSearchToken = 0;

  function qualityLabel(q) {
    if (q === 'flac24bit') return '24bit';
    if (q === 'flac') return 'SQ';
    return '';
  }

  /* ---------- 封面补齐与校正 ---------- */
  // 封面加载失败（防盗链/失效链接）时兜底：换跨平台准确封面
  window.__coverFix = (img) => {
    try {
      const row = img.closest('.song-row');
      if (!row) return;
      const song = lastSearchResults && lastSearchResults[parseInt(row.dataset.idx)];
      if (!song) return;
      MusicAPI.getCover({ ...song, force: true }).then(url => {
        if (!url || !img.isConnected) return;
        img.classList.remove('cover-broken');
        img.style.display = '';
        img.src = url;
        song.cover = url;
      }).catch(() => {});
    } catch (e) {}
  };

  // 搜索结果渲染后的批量校正通道：并发 6（同曲请求自动去重），逐行从 QQ 音乐等官方渠道取准确专辑图，
  // 替换音源（小秋等）自带的非原版封面；磁盘缓存命中时 0ms 出图
  let coverEnrichSeq = 0;
  function enrichSearchCovers(songs, resultBox) {
    const seq = ++coverEnrichSeq;
    const items = songs.map((s, i) => ({ s, i })).filter(x => x.s);
    // 同歌名+歌手只校正一次，结果同步应用到所有重复行
    const seen = new Map();
    const unique = items.filter(x => {
      const k = String(x.s.title || '') + '|' + String(x.s.artist || '');
      if (seen.has(k)) return false;
      seen.set(k, []); return true;
    });
    items.forEach(x => {
      const k = String(x.s.title || '') + '|' + String(x.s.artist || '');
      if (seen.has(k)) seen.get(k).push(x);
    });
    let cursor = 0;
    const worker = async () => {
      while (cursor < unique.length) {
        if (seq !== coverEnrichSeq || lastSearchResults !== songs) return;
        const { s } = unique[cursor++];
        const group = seen.get(String(s.title || '') + '|' + String(s.artist || '')) || [{ s }];
        try {
          const url = await MusicAPI.getCover({ ...s, force: true });
          if (seq !== coverEnrichSeq || lastSearchResults !== songs) return;
          if (!url) continue;
          let isPlaying = false;
          group.forEach(({ s: one, i }) => {
            if (Player.currentSong() && String(Player.currentSong().id) === String(one.id)) isPlaying = true;
            one.cover = url;
            const btn = resultBox.querySelector(`.song-row[data-idx="${i}"] .song-cover-btn`);
            if (!btn) return;
            const img = btn.querySelector('.song-cover');
            if (img) {
              if (img.src !== url) { img.src = url; img.classList.remove('cover-broken'); img.style.display = ''; }
            } else {
              // 占位符 → 真封面
              btn.innerHTML = `<img class="song-cover" src="${esc(url)}" loading="lazy" referrerpolicy="no-referrer" data-cover="${esc(url)}">`;
            }
          });
          // 正在播放的这首：底部栏/详情页封面同步换成校正后的官方图
          if (isPlaying) updatePlayerBar();
        } catch (e) { /* 单行失败不阻塞后续 */ }
      }
    };
    for (let k = 0; k < 6; k++) worker();
  }

  /** 洛雪搜索页同款列表行：# / 歌曲名 / 艺术家 / 专辑名 / 时长 */
  function lxSongRowHTML(song, idx) {
    const playing = Player.currentSong() && String(Player.currentSong().id) === String(song.id);
    const liked = Store.isFavorite(song.id);
    const badges = (song.qualities || []).map(q => qualityLabel(q)).filter(Boolean);
    return `
      <div class="song-row lx-row ${playing ? 'playing' : ''}" data-idx="${idx}" data-songid="${song.id}">
        <div class="idx">${playing ? '♪' : idx + 1}</div>
        <div class="song-main">
          <button class="song-cover-btn" data-act="detail" title="查看歌曲封面与歌词">
            ${song.cover
              ? `<img class="song-cover" src="${esc(song.cover)}" loading="lazy" referrerpolicy="no-referrer" data-cover="${esc(song.cover)}" onerror="this.onerror=null;this.classList.add('cover-broken');if(window.__coverFix)window.__coverFix(this)">`
              : '<span class="song-cover-ph">♪</span>'}
          </button>
          <div class="song-name" title="${esc(song.title)}">${esc(song.title)}</div>
          ${badges.map(b => `<span class="quality-badge">${b}</span>`).join('')}
        </div>
        <div class="song-artist" title="${esc(song.artist)}">${esc(song.artist)}</div>
        <div class="song-album" title="${esc(song.album)}">${esc(song.album)}</div>
        <div class="song-dur">${Player.fmtTime(song.duration / 1000)}</div>
        <div class="song-actions">
          <button class="mini-btn like-btn ${liked ? 'liked' : ''}" data-act="like" title="喜欢">
            <svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
          </button>
          <button class="mini-btn" data-act="add" title="添加到播放列表">
            <svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>
          </button>
          <button class="mini-btn" data-act="addpl" title="加入歌单">
            <svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M3 10h12v2H3zm0-4h12v2H3zm0 8h8v2H3zm14-1v3h-3v2h3v3h2v-3h3v-2h-3v-3z"/></svg>
          </button>
        </div>
      </div>`;
  }

  async function doSearch(keyword, source, scope) {
    if (!keyword || !keyword.trim()) return;
    if (recState !== 'idle') abortRecording();
    if (scope) currentSearchScope = scope;
    const searchToken = ++lastSearchToken;
    const cacheKey = currentSearchScope + '|' + (source || currentSearchSource) + '|' + keyword.trim().toLowerCase();
    currentSearchKeyword = keyword.trim();
    if (source) currentSearchSource = source;
    currentView = 'search';
    $$('.nav-item').forEach(n => n.classList.remove('active'));
    if (currentSearchSource === 'all' && currentSearchScope === 'song') Store.recordEvent('search', null, { query: keyword });

    // 保留标签栏，只更新结果区
    let resultBox = $('#searchResults');
    if (!resultBox) {
      content.innerHTML = `
        <div class="search-bar-row">
          <div class="scope-tabs" id="scopeTabs">
            <button class="scope-tab${currentSearchScope === 'song' ? ' active' : ''}" data-scope="song">单曲</button>
            <button class="scope-tab${currentSearchScope === 'playlist' ? ' active' : ''}" data-scope="playlist">歌单</button>
          </div>
          <div class="source-tabs" id="sourceTabs"${currentSearchScope === 'playlist' ? ' style="display:none"' : ''}>
            ${SEARCH_SOURCES.map(s => `<button class="source-tab${s.id === currentSearchSource ? ' active' : ''}" data-source="${s.id}">${s.label}</button>`).join('')}
          </div>
        </div>
        <div id="searchResults"></div>`;
      $$('#sourceTabs .source-tab').forEach(tab => {
        tab.addEventListener('click', () => {
          if (tab.dataset.source === currentSearchSource) return;
          doSearch(currentSearchKeyword, tab.dataset.source, 'song');
        });
      });
      $$('#scopeTabs .scope-tab').forEach(tab => {
        tab.addEventListener('click', () => {
          if (tab.dataset.scope === currentSearchScope) return;
          doSearch(currentSearchKeyword, null, tab.dataset.scope);
        });
      });
      resultBox = $('#searchResults');
    } else {
      $$('#scopeTabs .scope-tab').forEach(t => t.classList.toggle('active', t.dataset.scope === currentSearchScope));
      $$('#sourceTabs .source-tab').forEach(t => t.classList.toggle('active', t.dataset.source === currentSearchSource));
      const st = $('#sourceTabs');
      if (st) st.style.display = currentSearchScope === 'playlist' ? 'none' : '';
    }

    // ---- 歌单搜索 ----
    if (currentSearchScope === 'playlist') {
      resultBox.innerHTML = `<div class="loading-small">正在搜索歌单「${esc(keyword)}」...</div>`;
      let pls = [];
      try { pls = await MusicAPI.searchPlaylists(keyword.trim(), 24); } catch (e) { pls = []; }
      if (searchToken !== lastSearchToken) return;
      renderPlaylistResults(pls, keyword, resultBox);
      return;
    }

    resultBox.innerHTML = `<div class="loading-small">正在${sourceLabel(currentSearchSource)}搜索「${esc(keyword)}」...</div>`;

    // 命中缓存：立即渲染上次成功的结果（视图往返/重复搜索秒出，不再重复请求音源，避免限流）
    const cachedHits = searchResultCache.get(cacheKey);
    if (cachedHits && cachedHits.length && searchToken === lastSearchToken) {
      lastSearchResults = cachedHits;
      renderSearchList(cachedHits, resultBox);
      return;
    }

    try {
      // 音源脚本重试 2 次（抖动常是瞬时的）
      let songs = [];
      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt > 0) {
          if (searchToken !== lastSearchToken) return;
          resultBox.innerHTML = `<div class="loading-small">正在重试搜索「${esc(keyword)}」...</div>`;
          await new Promise(r => setTimeout(r, 400));
        }
        try {
          songs = await MusicAPI.search(keyword, 40, 1, currentSearchSource);
        } catch (e) { songs = []; }
        if (songs.length) break;
        const cached = searchResultCache.get(cacheKey);
        if (cached && cached.length) { songs = cached; break; }
      }
      // 根治空结果：音源渠道全挂时走内置多平台搜索（不依赖导入的音源脚本）
      let fallbackNote = '';
      if (!songs.length) {
        if (searchToken !== lastSearchToken) return;
        resultBox.innerHTML = `<div class="loading-small">音源暂不可用，正在从内置渠道查找...</div>`;
        songs = await MusicAPI.searchBuiltin(keyword, currentSearchSource, 40).catch(() => []);
        if (songs.length) fallbackNote = '音源暂不可用，已自动使用内置平台数据';
      }
      if (!songs.length && currentSearchSource !== 'all') {
        // 单平台内置搜索也空时，最后用聚合搜索兜底
        songs = await MusicAPI.searchBuiltin(keyword, 'all', 40).catch(() => []);
        if (songs.length) fallbackNote = '已自动切换到内置聚合搜索结果';
      }
      if (!songs.length) {
        const cached = searchResultCache.get(cacheKey);
        if (cached && cached.length) songs = cached;
      }
      if (searchToken !== lastSearchToken) return;
      if (songs.length) searchResultCache.set(cacheKey, songs);
      lastSearchResults = songs;
      if (!songs.length) {
        resultBox.innerHTML = `<div class="empty-state"><h3>暂无搜索结果</h3><p>音源与内置渠道均未找到「${esc(keyword)}」<br>可尝试更换关键词、切换平台标签，或检查网络代理</p>
          <button class="mini-btn" id="searchRetryBtn" style="margin-top:10px">重试搜索</button></div>`;
        const rb = $('#searchRetryBtn');
        if (rb) rb.addEventListener('click', () => doSearch(currentSearchKeyword, currentSearchSource));
        return;
      }
      renderSearchList(songs, resultBox);
      if (fallbackNote) {
        const note = document.createElement('div');
        note.className = 'search-fallback-note';
        note.textContent = 'ℹ️ ' + fallbackNote;
        resultBox.insertBefore(note, resultBox.firstChild);
      }
    } catch (e) {
      resultBox.innerHTML = `<div class="empty-state"><h3>搜索失败</h3><p>${esc(e.message || '网络异常')}</p>
        <button class="mini-btn" id="searchRetryBtn" style="margin-top:10px">重试搜索</button></div>`;
      const rb = $('#searchRetryBtn');
      if (rb) rb.addEventListener('click', () => doSearch(currentSearchKeyword, currentSearchSource));
    }
  }

  function sourceLabel(id) {
    const s = SEARCH_SOURCES.find(x => x.id === id);
    return s ? s.label : '聚合大会';
  }

  /** 渲染搜索结果列表 + 封面补齐/校正（不阻塞列表显示） */
  function renderSearchList(songs, resultBox) {
    resultBox.innerHTML = `
      <div class="lx-song-list">
        <div class="list-header lx-header"><span>#</span><span>歌曲名</span><span>艺术家</span><span>专辑名</span><span>时长</span></div>
        ${songs.map((s, i) => lxSongRowHTML(s, i)).join('')}
      </div>`;
    bindSongRows(songs);
    // 封面校正：全部改用 QQ 音乐等官方渠道的准确专辑图（不信音源自带图）
    enrichSearchCovers(songs, resultBox);
  }

  /* ---------- 歌曲详情（点封面进入，大封面 + 歌词） ---------- */
  let detailSong = null;
  let detailFromSearch = false;
  let detailFromView = 'discover';
  let currentPlaylistDetailId = null;  // 当前打开的自建歌单，供详情页返回时定位
  async function openSongDetail(song, list) {
    if (!song) return;
    detailSong = song;
    detailFromSearch = currentView === 'search';
    detailFromView = currentView;
    currentView = 'detail';
    $$('.nav-item').forEach(n => n.classList.remove('active'));

    // 无封面时异步跨平台补齐
    if (!song.cover && window.melody && window.melody.lxCover) {
      MusicAPI.getCover(song).then(url => {
        if (!url || detailSong !== song) return;
        song.cover = url;
        const img = $('#detailCover');
        if (img) img.src = url;
        applyCoverTint(url, defaultTintFor(song));
        const bg = $('#immBgLayer');
        if (bg) bg.style.backgroundImage = `url("${url}")`;
      }).catch(() => {});
    }

    const liked = Store.isFavorite(song.id);
    content.innerHTML = `
      <div class="detail-page">
        <button class="detail-back" id="detailBack" title="返回"><svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/></svg>返回</button>
        <div class="detail-main">
          <div class="detail-left">
            <div class="detail-cover-wrap" id="detailCoverWrap">
              ${song.cover ? `<img id="detailCover" class="detail-cover" src="${esc(song.cover)}" alt="封面" referrerpolicy="no-referrer">` : '<div id="detailCover" class="detail-cover detail-cover-ph">♪</div>'}
            </div>
            <div class="detail-meta">
              <h1 id="detailTitle">${esc(song.title)}</h1>
              <p id="detailArtist">${esc(song.artist || '未知歌手')}${song.album ? ' · ' + esc(song.album) : ''}</p>
              <div class="detail-actions">
                <button class="hero-btn" id="detailPlay">▶ 播放</button>
                <button class="hero-btn ghost" id="detailLike">${liked ? '♥ 已喜欢' : '♡ 喜欢'}</button>
                <button class="hero-btn ghost" id="detailShare"><svg viewBox="0 0 24 24" width="13" height="13" style="vertical-align:-2px"><path fill="currentColor" d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92s2.92-1.31 2.92-2.92-1.31-2.92-2.92-2.92z"/></svg> 分享</button>
                <button class="hero-btn ghost" id="detailAddPl">＋ 加入歌单</button>
              </div>
            </div>
          </div>
          <div class="detail-lyric">
            <div class="detail-tabs">
              <button class="detail-tab active" data-tab="lyric">歌词</button>
              <button class="detail-tab" data-tab="comments">评论<span id="cmtCount"></span></button>
              <span class="cmt-sort" id="cmtSortWrap" style="display:none">
                <button class="cmt-sort-btn active" data-sort="hot">热门</button>
                <button class="cmt-sort-btn" data-sort="new">最新</button>
              </span>
            </div>
            <div class="detail-lyric-body" id="detailLyricBody"><div class="no-lyric">加载歌词中...</div></div>
            <div class="detail-cmt-body" id="detailCmtBody" style="display:none"><div class="no-lyric">加载评论中...</div></div>
          </div>
        </div>
      </div>`;

    $('#detailBack').addEventListener('click', () => {
      exitImmersive();
      if (detailFromSearch && currentSearchKeyword && lastSearchResults.length) {
        doSearch(currentSearchKeyword, currentSearchSource);
      } else if (detailFromView === 'favorite') renderFavorites();
      else if (detailFromView === 'playlists') {
        const pl = currentPlaylistDetailId && Store.getPlaylist(currentPlaylistDetailId);
        if (pl) renderPlaylistSongs(pl); else renderMyPlaylists();
      }
      else if (detailFromView === 'recommend') renderRecommend();
      else renderDiscover();
    });
    $('#detailPlay').addEventListener('click', () => {
      const queue = list && list.length ? list : [song];
      const idx = Math.max(0, queue.findIndex(s => String(s.id) === String(song.id)));
      Player.setQueue(queue, idx);
      updatePlayerBar();
      showToast('开始播放');
    });
    $('#detailLike').addEventListener('click', () => {
      const isLiked = Store.toggleFavorite(song);
      $('#detailLike').textContent = isLiked ? '♥ 已喜欢' : '♡ 喜欢';
      showToast(isLiked ? '已加入我喜欢的' : '已取消喜欢');
    });
    $('#detailShare').addEventListener('click', () => shareSong(song));
    $('#detailAddPl').addEventListener('click', () => openAddToPlaylist(song));

    // 歌词 / 评论 Tab 切换；评论每次打开都实时从网易云拉取
    let cmtLoadedFor = null;
    $$('.detail-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        $$('.detail-tab').forEach(t => t.classList.toggle('active', t === tab));
        const isLyric = tab.dataset.tab === 'lyric';
        $('#detailLyricBody').style.display = isLyric ? '' : 'none';
        $('#detailCmtBody').style.display = isLyric ? 'none' : '';
        const sortWrap = $('#cmtSortWrap');
        if (sortWrap) sortWrap.style.display = isLyric ? 'none' : '';
        if (!isLyric && cmtLoadedFor !== song.title + '|' + song.artist) {
          cmtLoadedFor = song.title + '|' + song.artist;
          loadSongComments(song);
        }
      });
    });
    // 评论排序切换：热门 / 最新
    $$('#cmtSortWrap .cmt-sort-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        if (btn.dataset.sort === cmtSort) return;
        cmtSort = btn.dataset.sort;
        $$('#cmtSortWrap .cmt-sort-btn').forEach(b => b.classList.toggle('active', b === btn));
        loadSongComments(song);
      });
    });
    // 无限滚动：接近底部自动加载下一页
    $('#detailCmtBody').addEventListener('scroll', () => {
      const box = $('#detailCmtBody');
      if (!box || box.style.display === 'none') return;
      if (box.scrollTop + box.clientHeight >= box.scrollHeight - 280 && cmtHasMore && !cmtLoading) {
        loadSongComments(song, { append: true });
      }
    });

    // 封面取色做背景
    const bg = $('#immBgLayer');
    if (bg) bg.style.backgroundImage = song.cover ? `url("${song.cover}")` : '';
    if (song.cover) applyCoverTint(song.cover, defaultTintFor(song));
    else setTint(defaultTintFor(song));
    document.body.classList.add('immersive');

    // 加载歌词
    loadDetailLyric(song);

    // 歌词交互：手动滚动暂停自动跟随（3 秒后恢复）；点击歌词行跳转对应播放进度
    const lyricBox = $('#detailLyricBody');
    if (lyricBox) {
      const markManual = () => { lyricManualUntil = Date.now() + 3000; };
      lyricBox.addEventListener('wheel', markManual, { passive: true });
      lyricBox.addEventListener('touchmove', markManual, { passive: true });
      lyricBox.addEventListener('mousedown', markManual);
      lyricBox.addEventListener('click', e => {
        const line = e.target.closest('.lyric-line');
        if (!line) return;
        const l = lyricLines[parseInt(line.dataset.i)];
        if (!l || l.time === undefined) return;
        const a = Player.getAudio();
        a.currentTime = l.time;
        if (a.paused) { a.play().catch(() => {}); showToast('已跳转并开始播放'); }
        else showToast('已跳转到歌词对应进度');
        lyricManualUntil = 0;
      });
    }
  }

  async function loadDetailLyric(song) {
    const box = $('#detailLyricBody');
    if (!box) return;
    try {
      const text = await MusicAPI.getLyric(song.id, song);
      const lines = MusicAPI.parseLyric(text);
      lyricLines = lines;
      box.innerHTML = lines.length
        ? lines.map((l, i) => `<div class="lyric-line" data-i="${i}">${esc(l.text)}</div>`).join('')
        : '<div class="no-lyric">暂无歌词</div>';
    } catch (e) {
      box.innerHTML = '<div class="no-lyric">暂无歌词</div>';
    }
  }

  /* ---------- 听歌识曲 ---------- */
  let recState = 'idle';       // idle | recording | recognizing
  let recStream = null;
  let recCtx = null;
  let recRaf = null;
  let recTimer = null;

  function recToken() {
    try { return (Store.getSettings() || {}).auddToken || ''; } catch (e) { return ''; }
  }

  function renderRecognize() {
    currentView = 'recognize';
    $$('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.view === 'recognize'));
    const hasToken = !!recToken();
    content.innerHTML = `
      <div class="page-header">
        <h1>听歌识曲</h1>
        <p>把正在播放的音乐凑近麦克风，点一下按钮，几秒内告诉你这是什么歌</p>
      </div>

      <div class="rec-card">
        <div class="rec-visual">
          <canvas id="recWave" class="rec-wave" width="760" height="120"></canvas>
          <button class="rec-btn" id="recBtn" title="开始识别">
            <svg viewBox="0 0 24 24" width="34" height="34"><path fill="currentColor" d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2z"/></svg>
          </button>
        </div>
        <div class="rec-tip" id="recTip">${hasToken ? '点击麦克风开始识别（约 8 秒）' : '首次使用需填写识别服务 Token，见下方说明'}</div>
        <div id="recResult" class="rec-result"></div>
      </div>

      <div class="profile-card rec-token-card">
        <h3>🔑 识别服务 Token</h3>
        <p style="color:var(--text-sub);font-size:12px;margin-bottom:12px">
          听歌识曲由音频识别服务完成，需要一个免费 Token（注册后在后台即可看到，每月有免费额度）。
        </p>
        <div class="rec-token-row">
          <input id="recTokenInput" class="pl-name-input" type="text" placeholder="粘贴 API Token"
            value="${esc(recToken())}">
          <button class="hero-btn" id="recTokenSave" style="padding:8px 18px;font-size:12px">保存</button>
          <button class="hero-btn ghost" id="recTokenHelp" style="padding:8px 18px;font-size:12px">获取 Token</button>
        </div>
        <div class="rec-note">Token 只保存在本机，不会上传到任何地方；录音仅用于本次识别，不落盘、不上传云端存储。</div>
      </div>
    `;

    const tokenInput = $('#recTokenInput');
    $('#recTokenSave').addEventListener('click', () => {
      const v = (tokenInput.value || '').trim();
      Store.setSetting('auddToken', v);
      showToast(v ? 'Token 已保存，可以开始识别了' : '已清空 Token');
      renderRecognize();
    });
    $('#recTokenHelp').addEventListener('click', () => {
      window.melody.openExternal('https://dashboard.audd.io/');
      showToast('注册后在 Dashboard 里复制 API Token');
    });
    $('#recBtn').addEventListener('click', () => {
      if (recState === 'recording') { stopRecording(); return; }
      if (recState === 'recognizing') return;
      startRecording();
    });
  }

  function abortRecording() {
    clearTimeout(recTimer);
    const mr = window._axRecorder;
    window._axRecorder = null;
    if (mr) {
      try { mr.onstop = null; mr.ondataavailable = null; if (mr.state === 'recording') mr.stop(); } catch (e) {}
    }
    cleanupRecording();
    recState = 'idle';
  }

  function drawRecWave(level) {
    const cv = $('#recWave');
    if (!cv) return;
    const g = cv.getContext('2d');
    const w = cv.width, h = cv.height;
    g.clearRect(0, 0, w, h);
    const bars = 56;
    const bw = w / bars;
    const t = Date.now() / 220;
    for (let i = 0; i < bars; i++) {
      const seed = Math.sin(i * 1.7 + t) * 0.5 + Math.sin(i * 0.6 - t * 1.3) * 0.5;
      const hh = Math.max(3, (level * 0.75 + 0.12) * h * (0.45 + Math.abs(seed) * 0.75));
      const x = i * bw + bw * 0.22;
      const y = (h - hh) / 2;
      g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--primary').trim() || '#e8604c';
      g.globalAlpha = 0.28 + Math.abs(seed) * 0.5;
      const r = Math.min(bw * 0.32, 4);
      g.beginPath();
      if (g.roundRect) g.roundRect(x, y, bw * 0.56, hh, r);
      else g.rect(x, y, bw * 0.56, hh);
      g.fill();
    }
    g.globalAlpha = 1;
  }

  function recSetState(st, tip) {
    recState = st;
    const btn = $('#recBtn');
    const tipEl = $('#recTip');
    if (btn) {
      btn.classList.toggle('recording', st === 'recording');
      btn.classList.toggle('busy', st === 'recognizing');
      btn.disabled = st === 'recognizing';
    }
    if (tipEl && tip) tipEl.textContent = tip;
  }

  async function startRecording() {
    if (!recToken()) {
      showToast('请先在下方填写识别服务 Token');
      const inp = $('#recTokenInput');
      if (inp) { inp.focus(); inp.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast('当前环境不支持麦克风录音');
      return;
    }
    recSetState('recording', '正在聆听…请让音乐靠近麦克风（8 秒）');
    const resultBox = $('#recResult');
    if (resultBox) resultBox.innerHTML = '';

    try {
      recStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }
      });
    } catch (e) {
      recSetState('idle', '无法访问麦克风，请检查系统麦克风权限');
      showToast('麦克风被拒绝或不可用');
      return;
    }

    // 波形动画
    try {
      recCtx = new AudioContext();
      const src = recCtx.createMediaStreamSource(recStream);
      const analyser = recCtx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const buf = new Uint8Array(analyser.frequencyBinCount);
      const loop = () => {
        if (!recStream) return;
        analyser.getByteFrequencyData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i];
        drawRecWave(Math.min(1, sum / buf.length / 90));
        recRaf = requestAnimationFrame(loop);
      };
      loop();
    } catch (e) {}

    // 录音
    const chunks = [];
    let mr = null;
    try {
      const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
      mr = new MediaRecorder(recStream, mime ? { mimeType: mime, audioBitsPerSecond: 128000 } : undefined);
      mr.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
      mr.onstop = () => finishRecording(chunks, (mr && mr.mimeType) || 'audio/webm');
      mr.start();
    } catch (e) {
      recSetState('idle', '录音初始化失败：' + e.message);
      cleanupRecording();
      return;
    }

    clearTimeout(recTimer);
    recTimer = setTimeout(() => stopRecording(), 8000);
    window._axRecorder = mr;
  }

  function stopRecording() {
    clearTimeout(recTimer);
    const mr = window._axRecorder;
    if (mr && mr.state === 'recording') {
      recSetState('recognizing', '正在识别，请稍候…');
      try { mr.stop(); } catch (e) {}
    }
    cleanupRecording();
  }

  function cleanupRecording() {
    if (recRaf) { cancelAnimationFrame(recRaf); recRaf = null; }
    if (recStream) { recStream.getTracks().forEach(t => t.stop()); recStream = null; }
    if (recCtx) { try { recCtx.close(); } catch (e) {} recCtx = null; }
    drawRecWave(0);
  }

  async function finishRecording(chunks, mime) {
    const resultBox = $('#recResult');
    if (!chunks.length) {
      recSetState('idle', '没有录到声音，请重试');
      return;
    }
    const blob = new Blob(chunks, { type: mime });
    const base64 = await new Promise(resolve => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ''));
      fr.readAsDataURL(blob);
    });
    if (resultBox) resultBox.innerHTML = '<div class="rec-loading"><span class="rec-spin"></span> 正在比对全球曲库…</div>';
    let res = null;
    try {
      res = await window.melody.recognizeAudio(base64, mime, recToken());
    } catch (e) {
      res = { ok: false, error: e.message };
    }
    recSetState('idle', '识别完成 · 再点一次可以继续识别');

    if (!res || !res.ok) {
      let msg = (res && res.error) || '识别失败';
      // 服务端英文错误转成可操作的提示
      if (/api_token/i.test(msg)) msg = 'Token 无效或已失效，请重新填写';
      else if (/network|ERR_|ECONN|timed? ?out|fetch/i.test(msg)) msg = '网络请求失败，请检查网络或代理设置';
      else if (/no.?match|没有听出来/i.test(msg)) msg = '没有听出来是哪首歌';
      const hint = res && res.code === 'no-token' ? '请先填写识别服务 Token'
        : res && res.code === 'too-short' ? '录音太短，请靠近音源重新录制'
        : '换个安静点的环境再试，或直接搜索歌名';
      if (resultBox) resultBox.innerHTML = `<div class="rec-fail"><b>${esc(msg)}</b><span>${esc(hint)}</span></div>`;
      return;
    }
    const r = res.result;
    if (resultBox) {
      resultBox.innerHTML = `
        <div class="rec-hit">
          <div class="rec-hit-cover">${r.cover ? `<img src="${esc(r.cover)}" referrerpolicy="no-referrer" onerror="this.style.display='none'">` : '<span>♪</span>'}</div>
          <div class="rec-hit-info">
            <div class="rec-hit-title">${esc(r.title || '未知歌曲')}</div>
            <div class="rec-hit-artist">${esc(r.artist || '未知歌手')}${r.album ? ' · ' + esc(r.album) : ''}</div>
            <div class="rec-hit-badge">✔ 识别成功</div>
          </div>
          <div class="rec-hit-acts">
            <button class="hero-btn" id="recPlayBtn">▶ 播放这首歌</button>
            <button class="hero-btn ghost" id="recFavBtn">加入我喜欢的</button>
          </div>
        </div>`;
      const songStub = { title: r.title, artist: r.artist, album: r.album, cover: r.cover };
      const pb = $('#recPlayBtn');
      if (pb) pb.addEventListener('click', async () => {
        pb.disabled = true; pb.textContent = '正在搜索…';
        const kw = [r.title, r.artist].filter(Boolean).join(' ');
        let songs = [];
        try { songs = await MusicAPI.search(kw, 20, 1, 'all'); } catch (e) { songs = []; }
        if (!songs.length) { try { songs = await MusicAPI.searchBuiltin(kw, 'all', 20); } catch (e) {} }
        pb.disabled = false; pb.textContent = '▶ 播放这首歌';
        if (!songs.length) { showToast('没找到可播放的音源，试试手动搜索'); return; }
        const norm = str => String(str || '').toLowerCase().replace(/[\s\-_'’·]/g, '');
        const hit = songs.find(s => norm(s.title).includes(norm(r.title))) || songs[0];
        Player.setQueue(songs, songs.indexOf(hit)); updatePlayerBar();
        showToast('正在播放：' + hit.title);
      });
      const fb = $('#recFavBtn');
      if (fb) fb.addEventListener('click', () => {
        const s = { ...songStub, id: 'rec_' + Date.now() };
        const liked = Store.toggleFavorite(s);
        fb.textContent = liked ? '✓ 已加入' : '加入我喜欢的';
        showToast(liked ? '已加入我喜欢的' : '已取消');
      });
    }
  }


  /* ---------- 分享歌曲 ---------- */
  async function shareSong(song) {
    if (!song) return;
    showToast('正在生成分享文案...');
    try {
      const text = await MusicAPI.getShareText(song);
      await copyToClipboard(text);
      showToast('分享文案已复制，去粘贴给朋友吧');
    } catch (e) {
      showToast('复制失败，请重试');
    }
  }

  async function copyToClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch (e) { /* 回落方案 */ }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } finally { ta.remove(); }
  }

  /* ---------- 歌曲评论（网易云，支持热门/最新排序 + 无限滚动分页） ---------- */
  let cmtSort = 'hot';
  let cmtPageNo = 1;
  let cmtCursor = 0;
  let cmtHasMore = false;
  let cmtLoading = false;
  let cmtHotShown = false;
  let cmtSeen = new Set(); // 跨页去重（网易云热门排序游标会返回少量重复）
  let cmtObserver = null;
  /** 哨兵可见性触发加载下一页（IntersectionObserver，不依赖 scroll 事件，最可靠） */
  function watchCmtSentinel(song) {
    if (cmtObserver) cmtObserver.disconnect();
    const lm = $('#cmtLoadMore');
    const root = $('#detailCmtBody');
    if (!lm || !root) return;
    cmtObserver = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting) && cmtHasMore && !cmtLoading) {
        loadSongComments(song, { append: true });
      }
    }, { root, rootMargin: '160px 0px' });
    cmtObserver.observe(lm);
  }
  async function loadSongComments(song, opts = {}) {
    const box = $('#detailCmtBody');
    if (!box) return;
    const append = !!opts.append;
    if (append && cmtLoading) return;
    cmtLoading = true;
    if (!append) {
      cmtPageNo = 1;
      cmtCursor = 0;
      cmtHasMore = false;
      cmtHotShown = false;
      cmtSeen = new Set();
      box.innerHTML = '<div class="no-lyric">正在加载评论...</div>';
    } else {
      const lm = $('#cmtLoadMore');
      if (lm) lm.innerHTML = '<div class="no-lyric">正在加载更多评论...</div>';
    }
    try {
      const data = await MusicAPI.getComments(song, { limit: 20, pageNo: cmtPageNo, sort: cmtSort, cursor: cmtCursor });
      if (!box.isConnected) return;
      cmtLoading = false;
      const lm = $('#cmtLoadMore');
      if (lm) lm.remove();
      if (!data.found) {
        cmtHasMore = false;
        box.innerHTML = '<div class="no-lyric">没有找到这首歌的网易云评论</div>';
        return;
      }
      cmtHasMore = !!data.hasMore;
      const countEl = $('#cmtCount');
      if (countEl && data.total) countEl.textContent = ' ' + (data.total > 9999 ? Math.floor(data.total / 10000) + 'w+' : data.total);
      // 跨页去重
      const freshHot = [], freshNew = [];
      const take = (arr, into) => (arr || []).forEach(c => {
        const k = (c.user || '') + '|' + String(c.content || '').slice(0, 80) + '|' + (c.time || '');
        if (!cmtSeen.has(k)) { cmtSeen.add(k); into.push(c); }
      });
      take(data.hot, freshHot);
      take(data.comments, freshNew);
      // 空页自动续拉（热门游标偶发重复页，跳过继续取）
      if (append && !freshNew.length && cmtHasMore && (opts.retry || 0) < 3) {
        return loadSongComments(song, { append: true, retry: (opts.retry || 0) + 1 });
      }
      const item = (c, cls) => `
        <div class="cmt-item ${cls || ''}">
          ${c.avatar ? `<img class="cmt-avatar" src="${esc(c.avatar)}" loading="lazy" referrerpolicy="no-referrer">` : '<div class="cmt-avatar cmt-avatar-ph">♪</div>'}
          <div class="cmt-main">
            <div class="cmt-head"><span class="cmt-user">${esc(c.user)}</span><span class="cmt-like">👍 ${c.liked > 9999 ? Math.floor(c.liked / 10000) + 'w+' : c.liked}</span></div>
            <div class="cmt-content">${esc(c.content)}</div>
            <div class="cmt-time">${esc(c.time)}</div>
          </div>
        </div>`;
      let html = '';
      if (!append) {
        if (freshNew.length) {
          // 热门排序的列表本身就是按热度排（接口 sortType=2），直接标注
          html += '<div class="cmt-section-title">' + (cmtSort === 'new' ? '⏱ 最新评论' : '🔥 热门评论') + '</div>' + freshNew.map(c => item(c)).join('');
        }
        if (!html) {
          box.innerHTML = '<div class="no-lyric">暂无评论</div>';
          return;
        }
      } else if (freshNew.length) {
        html = freshNew.map(c => item(c)).join('');
      }
      if (cmtHasMore && html) {
        html += '<div class="cmt-load-more" id="cmtLoadMore"><div class="no-lyric">上滑自动加载更多评论...</div></div>';
      }
      if (append) box.insertAdjacentHTML('beforeend', html);
      else box.innerHTML = `<div class="cmt-list">${html}</div>`;
      cmtPageNo += 1;
      if (data.nextCursor) cmtCursor = data.nextCursor;
      watchCmtSentinel(song);
    } catch (e) {
      cmtLoading = false;
      if (!append) box.innerHTML = '<div class="no-lyric">评论加载失败，请稍后再试</div>';
      else {
        const lm2 = $('#cmtLoadMore');
        if (lm2) lm2.innerHTML = '<div class="no-lyric">加载失败，上滑重试</div>';
        cmtHasMore = true; // 允许再次上滑重试
      }
    }
  }

  /** 详情页跟随播放换歌：更新歌名 / 歌手 / 封面 / 背景取色 / 喜欢状态 */
  function updateDetailForSong(song) {
    if (currentView !== 'detail' || !song) return;
    detailSong = song;
    const t = $('#detailTitle');
    if (t) t.textContent = song.title;
    const a = $('#detailArtist');
    if (a) a.textContent = (song.artist || '未知歌手') + (song.album ? ' · ' + song.album : '');
    const wrap = $('#detailCoverWrap');
    if (wrap) wrap.innerHTML = song.cover
      ? `<img id="detailCover" class="detail-cover" src="${esc(song.cover)}" alt="封面">`
      : '<div id="detailCover" class="detail-cover detail-cover-ph">♪</div>';
    const like = $('#detailLike');
    if (like) like.textContent = Store.isFavorite(song.id) ? '♥ 已喜欢' : '♡ 喜欢';
    const bg = $('#immBgLayer');
    if (bg) bg.style.backgroundImage = song.cover ? `url("${song.cover}")` : '';
    if (song.cover) applyCoverTint(song.cover, defaultTintFor(song));
    else setTint(defaultTintFor(song));
    // 无封面时异步跨平台补齐
    if (!song.cover && window.melody && window.melody.lxCover) {
      MusicAPI.getCover(song).then(url => {
        if (!url || detailSong !== song) return;
        song.cover = url;
        const w = $('#detailCoverWrap');
        if (w) w.innerHTML = `<img id="detailCover" class="detail-cover" src="${esc(url)}" alt="封面">`;
        applyCoverTint(url, defaultTintFor(song));
        const bgEl = $('#immBgLayer');
        if (bgEl) bgEl.style.backgroundImage = `url("${url}")`;
      }).catch(() => {});
    }
  }

  /* ---------- 播放栏 ---------- */
  function updatePlayerBar() {
    const song = Player.currentSong();
    if (song) {
      $('#barTitle').textContent = song.title;
      $('#barArtist').textContent = song.artist;
      const cover = $('#barCover');
      cover.innerHTML = song.cover ? `<img src="${esc(song.cover)}" loading="lazy" referrerpolicy="no-referrer">` : '<svg viewBox="0 0 24 24" width="28" height="28"><path fill="currentColor" d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg>';
      $('#barLike').classList.toggle('active', Store.isFavorite(song.id));
    }
    updateDrawer();
  }

  function updateDrawer() {
    const queue = Player.getQueue();
    const idx = Player.getCurrentIndex();
    $('#playlistCount').textContent = `(${queue.length})`;
    $('#drawerList').innerHTML = queue.length ? queue.map((q, i) => `
      <div class="drawer-song ${i === idx ? 'playing' : ''}" data-idx="${i}">
        <span class="ds-idx">${i === idx ? '♪' : i + 1}</span>
        <span class="ds-name">${esc(q.song.title)}</span>
        <span class="ds-artist">${esc(q.song.artist)}</span>
        <button class="ds-addpl" data-addpl="${i}" title="加入歌单">＋</button>
      </div>`).join('') : '<div class="empty-state">播放列表为空</div>';
    $$('.drawer-song').forEach(row => {
      row.addEventListener('click', e => {
        const b = e.target.closest('[data-addpl]');
        if (b) { e.stopPropagation(); openAddToPlaylist(queue[parseInt(b.dataset.addpl)].song); return; }
        Player.playAt(parseInt(row.dataset.idx)); updatePlayerBar();
      });
    });
  }

  /* ---------- 播放会话持久化（重启后恢复上次听的歌曲 / 列表 / 进度） ---------- */
  let lastSessionSaveTs = 0;
  function saveSessionNow(sync) {
    try {
      const st = Player.getState();
      if (!st.songs || !st.songs.length) return;
      const sess = { songs: st.songs, index: st.index, mode: st.mode, position: st.position, ts: Date.now() };
      if (sync) Store.saveSessionSync(sess); else Store.saveSession(sess);
    } catch (e) {}
  }
  function throttleSaveSession() {
    const now = Date.now();
    if (now - lastSessionSaveTs > 10000) { lastSessionSaveTs = now; saveSessionNow(); }
  }

  function onPlayerUpdate(info) {
    info = info || {};
    if (info.currentTime !== undefined) {
      $('#curTime').textContent = info.currentTime;
      $('#totalTime').textContent = info.totalTime;
      if (!seeking) {
        $('#progress').value = info.progress;
        paintRange($('#progress'));
      }
      throttleSaveSession(); // 播放中每 10 秒记录一次进度
    }
    if (info.playing !== undefined) {
      $('#playBtn').innerHTML = info.playing
        ? '<svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>'
        : '<svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>';
    }
    if (info.playing === false) saveSessionNow(); // 暂停时立即记录（进度/切歌状态）
    if (info.loading !== undefined) {
      $('#playBtn').classList.toggle('loading', info.loading);
    }
  }

  async function onSongChange(song) {
    saveSessionNow(); // 换歌立即记录新歌与队列
    updatePlayerBar();
    // 沉浸式漫游：同步更新封面、标题、背景
    if (currentView === 'immersive') {
      roamIndex = Player.getCurrentIndex();
      renderImmersive();
    }
    // 歌曲详情页：跟随当前播放歌曲（歌名 / 封面 / 背景）
    if (currentView === 'detail') updateDetailForSong(song);
    // 加载歌词（换歌竞态保护：只应用当前播放歌曲的歌词）
    try {
      const text = await MusicAPI.getLyric(song.id, song);
      const cur = Player.currentSong();
      if (!cur || String(cur.id) !== String(song.id)) return;
      lyricLines = MusicAPI.parseLyric(text);
      const html = lyricLines.length
        ? lyricLines.map((l, i) => `<div class="lyric-line" data-i="${i}">${esc(l.text)}</div>`).join('')
        : '<div class="no-lyric">暂无歌词</div>';
      $('#lyricBody').innerHTML = html;
      const detailBox = $('#detailLyricBody');
      if (detailBox && currentView === 'detail') detailBox.innerHTML = html;
      // 字幕层开着时同步刷新
      const wlBox = $('#wordLyric');
      if (wlBox && wlBox.classList.contains('show')) { syncWlMeta(); renderWordLyric(); }
    } catch (e) {
      const cur = Player.currentSong();
      if (!cur || String(cur.id) !== String(song.id)) return;
      $('#lyricBody').innerHTML = '<div class="no-lyric">暂无歌词</div>';
      const detailBox = $('#detailLyricBody');
      if (detailBox) detailBox.innerHTML = '<div class="no-lyric">暂无歌词</div>';
      const wlBox = $('#wordLyric');
      if (wlBox && wlBox.classList.contains('show')) {
        lyricLines = [];
        syncWlMeta(); renderWordLyric();
      }
    }
  }

  /* ---------- 歌词滚动 ---------- */
  function startLyricSync() {
    clearInterval(lyricTimer);
    lyricTimer = setInterval(() => {
      if (!lyricLines.length) return;
      const t = Player.getAudio().currentTime;
      let activeIdx = -1;
      for (let i = 0; i < lyricLines.length; i++) {
        if (lyricLines[i].time <= t) activeIdx = i; else break;
      }
      $$('.lyric-line').forEach((el, i) => {
        el.classList.toggle('active', i === activeIdx);
        if (i === activeIdx && el.closest('.detail-lyric-body') && Date.now() > lyricManualUntil) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      });
    }, 300);
  }

  /* ---------- 歌词字幕（酷狗风格：大字逐句 + 逐字扫光） ---------- */
  let wlEls = [];
  let wlRaf = null;
  let wlOffset = 0;
  let wlLastIdx = -1;
  let wlManualUntil = 0;

  function wlFontBase() {
    return Math.max(18, Math.min(40, Math.round(window.innerHeight * 0.05)));
  }

  function syncWlMeta() {
    const s = Player.currentSong();
    const title = $('#wlTitle'), artist = $('#wlArtist'), img = $('#wlCover'), bg = $('#wlBg');
    if (title) title.textContent = s ? s.title : '未播放';
    if (artist) artist.textContent = s ? (s.artist || '') : '-';
    const cover = (s && s.cover) || '';
    if (img) {
      if (cover) { img.src = cover; img.style.display = ''; }
      else { img.removeAttribute('src'); img.style.display = 'none'; }
    }
    if (bg) bg.style.backgroundImage = cover ? `url("${cover}")` : 'none';
  }

  function renderWordLyric() {
    const track = $('#wlTrack');
    if (!track) return;
    wlEls = [];
    wlLastIdx = -1;
    wlOffset = 0;
    if (!lyricLines.length) {
      track.innerHTML = '<div class="wl-empty">暂无歌词</div>';
      return;
    }
    const base = wlFontBase();
    track.innerHTML = lyricLines.map((l, i) => {
      const text = l.text || '';
      const len = [...text].length;
      const scale = len > 14 ? Math.max(0.56, 14 / len) : 1;
      const fs = Math.round(base * scale);
      if (!text.trim()) {
        return `<div class="wl-line" data-i="${i}" style="font-size:${fs}px;min-height:${Math.round(fs * 0.9)}px"><span class="wl-txt">&nbsp;</span></div>`;
      }
      return `<div class="wl-line" data-i="${i}" style="font-size:${fs}px"><span class="wl-txt"><span class="wl-base">${esc(text)}</span><span class="wl-fill">${esc(text)}</span></span></div>`;
    }).join('');
    wlEls = $$('#wlTrack .wl-line');
    wlEls.forEach(el => {
      el.addEventListener('dblclick', () => {
        const l = lyricLines[parseInt(el.dataset.i)];
        const a = Player.getAudio();
        if (l && isFinite(a.duration)) { a.currentTime = l.time; showToast('已跳转到歌词进度'); }
      });
    });
    wlFollow(true);
  }

  function wlFollow(instant) {
    const stage = $('#wlStage'), track = $('#wlTrack');
    const el = wlLastIdx >= 0 ? wlEls[wlLastIdx] : null;
    if (!el || !stage || !track) return;
    const base = el.offsetTop + el.offsetHeight / 2 - stage.clientHeight / 2;
    if (instant) track.style.transition = 'none';
    track.style.transform = `translateY(${-(base - wlOffset)}px)`;
    if (instant) requestAnimationFrame(() => { if (track) track.style.transition = ''; });
  }

  function updateWordLyric(t) {
    if (!wlEls.length) return;
    let idx = -1;
    for (let i = 0; i < lyricLines.length; i++) {
      if (lyricLines[i].time <= t + 0.12) idx = i; else break;
    }
    if (idx !== wlLastIdx) {
      wlEls.forEach(el => el.classList.remove('active'));
      if (wlEls[idx]) wlEls[idx].classList.add('active');
      wlLastIdx = idx;
      if (Date.now() > wlManualUntil) { wlOffset = 0; wlFollow(false); }
    }
    if (idx >= 0 && wlEls[idx]) {
      const st = lyricLines[idx].time;
      const nx = lyricLines[idx + 1] ? lyricLines[idx + 1].time : st + 4;
      const span = Math.max(0.5, nx - st);
      const p = Math.min(100, Math.max(0, ((t - st) / span) * 100));
      const fill = wlEls[idx].querySelector('.wl-fill');
      if (fill) fill.style.setProperty('--p', p.toFixed(1) + '%');
    }
  }

  function startWlLoop() {
    cancelAnimationFrame(wlRaf);
    const tick = () => {
      const box = $('#wordLyric');
      if (!box || !box.classList.contains('show')) { wlRaf = null; return; }
      updateWordLyric(Player.getAudio().currentTime || 0);
      if (Date.now() > wlManualUntil && wlOffset !== 0) { wlOffset = 0; wlFollow(false); }
      wlRaf = requestAnimationFrame(tick);
    };
    wlRaf = requestAnimationFrame(tick);
  }

  function toggleWordLyric(force) {
    const box = $('#wordLyric');
    if (!box) return;
    const on = force === undefined ? !box.classList.contains('show') : !!force;
    box.classList.toggle('show', on);
    document.body.classList.toggle('wl-on', on);
    if (on) {
      syncWlMeta();
      renderWordLyric();
      startWlLoop();
    } else if (wlRaf) {
      cancelAnimationFrame(wlRaf);
      wlRaf = null;
    }
  }

  /* ---------- 进度条 / 音量条已填充段着色 ---------- */
  function paintRange(el) {
    if (!el) return;
    const min = Number(el.min) || 0;
    const max = Number(el.max) || 100;
    const pct = ((Number(el.value) - min) / ((max - min) || 1)) * 100;
    el.style.setProperty('--fill', pct + '%');
  }

  /* ---------- 事件绑定 ---------- */
  let seeking = false;
  function bindEvents() {
    // 窗口控制
    $('#minBtn').addEventListener('click', () => window.melody.minimize());
    $('#maxBtn').addEventListener('click', () => window.melody.maximize());
    $('#closeBtn').addEventListener('click', () => window.melody.close());
    // 点 ×（或 Alt+F4）：主进程拦截后弹窗二选一
    if (window.melody.onCloseRequest) {
      window.melody.onCloseRequest(() => {
        const ov = $('#closeOverlay');
        if (ov) ov.style.display = 'flex';
      });
    }
    const hideCloseDialog = () => { const ov = $('#closeOverlay'); if (ov) ov.style.display = 'none'; };
    const closeToTray = $('#closeToTrayBtn');
    if (closeToTray) closeToTray.addEventListener('click', () => {
      hideCloseDialog();
      showToast('已最小化到托盘，音乐继续播放');
      window.melody.hideToTray();
    });
    const closeQuit = $('#closeQuitBtn');
    if (closeQuit) closeQuit.addEventListener('click', () => { hideCloseDialog(); window.melody.quit(); });
    const closeCancel = $('#closeCancelBtn');
    if (closeCancel) closeCancel.addEventListener('click', hideCloseDialog);
    const closeOv = $('#closeOverlay');
    if (closeOv) closeOv.addEventListener('click', e => { if (e.target === closeOv) hideCloseDialog(); });

    // 加入歌单弹窗
    const addPlOv = $('#addPlOverlay');
    if (addPlOv) addPlOv.addEventListener('click', e => { if (e.target === addPlOv) closeAddPl(); });
    const addPlCancel = $('#addPlCancel');
    if (addPlCancel) addPlCancel.addEventListener('click', closeAddPl);
    const addPlCreate = $('#addPlCreate');
    if (addPlCreate) addPlCreate.addEventListener('click', doCreateAndAdd);
    const addPlNewName = $('#addPlNewName');
    if (addPlNewName) addPlNewName.addEventListener('keydown', e => { if (e.key === 'Enter') doCreateAndAdd(); });
    // 播放栏「把当前歌曲加入歌单」
    const barAddPl = $('#barAddPl');
    if (barAddPl) barAddPl.addEventListener('click', () => {
      const song = Player.currentSong();
      if (!song) { showToast('还没有正在播放的歌曲'); return; }
      openAddToPlaylist(song);
    });
    // Esc 关闭弹窗 / 退出歌词字幕
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      if (addPlOv && addPlOv.style.display !== 'none') { closeAddPl(); return; }
      const wl = $('#wordLyric');
      if (wl && wl.classList.contains('show')) { toggleWordLyric(false); return; }
      if (currentView === 'immersive') exitImmersive();
    });

    // 歌词字幕：按钮 / 关闭 / 滚轮手动翻阅
    const wlBtn = $('#wordLyricBtn');
    if (wlBtn) wlBtn.addEventListener('click', () => {
      if (!Player.currentSong()) { showToast('先播放一首歌再开字幕吧'); return; }
      toggleWordLyric();
    });
    const wlClose = $('#wlClose');
    if (wlClose) wlClose.addEventListener('click', () => toggleWordLyric(false));
    const wlStage = $('#wlStage');
    if (wlStage) wlStage.addEventListener('wheel', e => {
      e.preventDefault();
      wlManualUntil = Date.now() + 3200;
      wlOffset -= e.deltaY;
      wlFollow(false);
    }, { passive: false });

    // 播放栏封面/曲名点击 → 歌曲详情（封面 + 歌词）
    $('#barCover').addEventListener('click', () => {
      const song = Player.currentSong();
      if (!song) return;
      const queue = Player.getQueue().map(q => q.song);
      openSongDetail(song, queue);
    });

    // 导航
    $$('.nav-item').forEach(item => {
      item.addEventListener('click', () => {
        const view = item.dataset.view;
        if (view !== 'recognize') abortRecording();
        exitImmersive();
        if (view === 'discover') renderDiscover();
        else if (view === 'recommend') renderRecommend();
        else if (view === 'favorite') renderFavorites();
        else if (view === 'playlists') renderMyPlaylists();
        else if (view === 'recent') renderRecent();
        else if (view === 'recognize') renderRecognize();
        else if (view === 'settings') renderSettings();
      });
    });

    // 侧边栏底部音源快速切换
    $('#sourceQuick').addEventListener('click', e => {
      e.stopPropagation();
      const m = $('#sourceQuickMenu');
      if (!m.classList.contains('open')) refreshSourceFooter(); // 每次打开菜单前刷新，保证高亮与主进程一致
      m.classList.toggle('open');
    });
    document.addEventListener('click', e => {
      const m = $('#sourceQuickMenu');
      if (m && m.classList.contains('open') && !m.contains(e.target) && !e.target.closest('#sourceQuick')) closeSourceMenu();
    });

    // 搜索 + 联想词下拉
    const input = $('#searchInput');
    const panel = $('#suggestPanel');
    const box = $('#searchBox');
    let suggestWords = [];
    let suggestActive = -1;
    let suggestSeq = 0;

    function searchHistory() {
      try {
        return (Store.getEvents() || [])
          .filter(e => e.type === 'search' && e.query && e.query !== 'recommend-play')
          .map(e => e.query)
          .reverse()
          .filter((q, i, a) => a.indexOf(q) === i)
          .slice(0, 20);
      } catch (e) { return []; }
    }

    function closeSuggest() {
      panel.classList.remove('open');
      panel.innerHTML = '';
      suggestWords = [];
      suggestActive = -1;
    }

    function hlWord(word, kw) {
      if (!kw) return esc(word);
      const i = word.toLowerCase().indexOf(kw.toLowerCase());
      if (i < 0) return esc(word);
      return esc(word.slice(0, i)) + '<span class="sg-hl">' + esc(word.slice(i, i + kw.length)) + '</span>' + esc(word.slice(i + kw.length));
    }

    function renderSuggest(words, kw) {
      suggestWords = words;
      suggestActive = -1;
      if (!words.length) { closeSuggest(); return; }
      panel.innerHTML = words.map((w, i) =>
        `<div class="suggest-item" data-i="${i}" role="option"><svg class="sg-mark" viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/></svg><span>${hlWord(w, kw)}</span></div>`
      ).join('');
      panel.classList.add('open');
      $$('#suggestPanel .suggest-item').forEach(it => {
        it.addEventListener('mousedown', e => {
          e.preventDefault(); // 避免 input 失焦先关闭
          const w = suggestWords[parseInt(it.dataset.i)];
          if (w) { input.value = w; box.classList.toggle('has-text', !!w); closeSuggest(); doSearch(w); }
        });
      });
    }

    async function fetchSuggest(kw) {
      const seq = ++suggestSeq;
      try {
        const res = await window.melody.lxSuggest(kw, searchHistory());
        if (seq !== suggestSeq || input.value.trim() !== kw) return; // 输入已变化，丢弃旧结果
        renderSuggest((res && res.list) || [], kw);
      } catch (e) { if (seq === suggestSeq) closeSuggest(); }
    }

    function doSuggest() {
      const kw = input.value.trim();
      box.classList.toggle('has-text', !!input.value);
      clearTimeout(searchTimer);
      if (!kw) { suggestSeq++; closeSuggest(); return; }
      // 先用本地历史即时给个反馈，再异步补在线联想
      const local = searchHistory().filter(q => q.toLowerCase().includes(kw.toLowerCase()));
      if (local.length) renderSuggest(local.slice(0, 10), kw);
      searchTimer = setTimeout(() => fetchSuggest(kw), 260);
    }

    function pickSuggest(i) {
      if (!suggestWords.length) return;
      suggestActive = (i + suggestWords.length) % suggestWords.length;
      $$('#suggestPanel .suggest-item').forEach((el, idx) => el.classList.toggle('active', idx === suggestActive));
      const el = panel.querySelector('.suggest-item.active');
      if (el) el.scrollIntoView({ block: 'nearest' });
    }

    function commitSearch() {
      const kw = input.value.trim();
      closeSuggest();
      if (kw) doSearch(kw);
    }

    $('#searchBtn').addEventListener('click', commitSearch);
    $('#searchClear').addEventListener('click', () => {
      input.value = '';
      box.classList.remove('has-text');
      suggestSeq++; closeSuggest();
      input.focus();
    });
    input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' && suggestWords.length) { e.preventDefault(); pickSuggest(suggestActive + 1); }
      else if (e.key === 'ArrowUp' && suggestWords.length) { e.preventDefault(); pickSuggest(suggestActive - 1); }
      else if (e.key === 'Escape') { closeSuggest(); input.blur(); }
      else if (e.key === 'Enter') {
        if (suggestActive >= 0 && suggestWords[suggestActive]) {
          input.value = suggestWords[suggestActive];
          box.classList.add('has-text');
        }
        commitSearch();
      }
    });
    input.addEventListener('input', doSuggest);
    input.addEventListener('focus', () => { if (input.value.trim()) doSuggest(); });
    document.addEventListener('mousedown', e => {
      if (!box.contains(e.target)) closeSuggest();
    });

    // 播放控制
    $('#playBtn').addEventListener('click', () => Player.toggle());
    $('#nextBtn').addEventListener('click', () => { Player.next(); updatePlayerBar(); });
    $('#prevBtn').addEventListener('click', () => { Player.prev(); updatePlayerBar(); });
    $('#barLike').addEventListener('click', () => {
      const song = Player.currentSong();
      if (!song) return;
      const liked = Store.toggleFavorite(song);
      $('#barLike').classList.toggle('active', liked);
      showToast(liked ? '已加入我喜欢的' : '已取消喜欢');
    });

    $('#barShare').addEventListener('click', () => shareSong(Player.currentSong()));

    $('#modeBtn').addEventListener('click', () => {
      const modes = ['loop', 'shuffle', 'single', 'smart'];
      const icons = ['loop', 'shuffle', 'single', 'smart'];
      const labels = { loop: '列表循环', shuffle: '随机播放', single: '单曲循环', smart: '智能推荐播放' };
      const idx = modes.indexOf(Player.getMode());
      const nextMode = modes[(idx + 1) % modes.length];
      Player.setMode(nextMode);
      showToast('播放模式：' + labels[nextMode]);
      $('#modeBtn').title = labels[nextMode];
    });

    $('#recommendBtn').addEventListener('click', () => startRoaming());

    $('#progress').addEventListener('mousedown', () => seeking = true);
    $('#progress').addEventListener('input', e => {
      paintRange(e.target);
      $('#curTime').textContent = Player.fmtTime((e.target.value / 100) * (Player.getAudio().duration || 0));
    });
    $('#progress').addEventListener('change', e => {
      Player.seek(parseFloat(e.target.value)); seeking = false; paintRange(e.target);
    });
    $('#volume').addEventListener('input', e => { paintRange(e.target); Player.setVolume(parseInt(e.target.value)); });
    paintRange($('#progress'));
    paintRange($('#volume'));

    // 抽屉
    $('#playlistBtn').addEventListener('click', () => { updateDrawer(); $('#playlistDrawer').classList.toggle('open'); });
    $('#queueBtn').addEventListener('click', () => { updateDrawer(); $('#playlistDrawer').classList.toggle('open'); });
    $('#closeDrawer').addEventListener('click', () => $('#playlistDrawer').classList.remove('open'));

    // 键盘快捷键
    document.addEventListener('keydown', e => {
      if (e.target.tagName === 'INPUT') return;
      if (e.code === 'Space') { e.preventDefault(); Player.toggle(); }
      if (e.code === 'ArrowRight') Player.next();
      if (e.code === 'ArrowLeft') Player.prev();
    });
  }

  /* ---------- 初始化 ---------- */
  /* ---------- 用户协议（首次启动，类似洛雪音乐） ---------- */
  const AGREEMENT_KEY = 'ax_agreement_accepted_v1';

  function bindAgreement() {
    const overlay = $('#agreementOverlay');
    if (!overlay) return;
    const accepted = localStorage.getItem(AGREEMENT_KEY) === 'yes';
    if (!accepted) {
      overlay.style.display = 'flex';
      document.body.style.overflow = 'hidden';
    }
    $('#agreementAccept').addEventListener('click', () => {
      localStorage.setItem(AGREEMENT_KEY, 'yes');
      overlay.style.display = 'none';
      document.body.style.overflow = '';
      showToast('感谢你的信任，开始使用 AX Music 吧');
    });
    $('#agreementRefuse').addEventListener('click', async () => {
      if (confirm('你拒绝了许可协议，AX Music 将退出。确定退出吗？')) {
        await window.melody.quitApp();
      }
    });
  }

  async function init() {
    bindAgreement();
    await Store.init();
    // 应用上次选择的主题（localStorage 已在 head 内联脚本中先行设置，这里以本地数据为准）
    try { applyTheme((Store.getSettings() || {}).theme || localStorage.getItem('ax-theme') || 'coral'); }
    catch (e) { applyTheme('coral'); }
    Player.setCallbacks(onPlayerUpdate, onSongChange);
    bindEvents();
    startLyricSync();

    // 恢复上次播放状态：底部栏直接显示上次听的歌曲，点播放继续并跳回上次进度
    try {
      const sess = Store.getSession();
      if (sess && Array.isArray(sess.songs) && sess.songs.length) {
        Player.restore(sess.songs, sess.index || 0, sess.position || 0, sess.mode);
        const labels = { loop: '列表循环', shuffle: '随机播放', single: '单曲循环', smart: '智能推荐播放' };
        const mb = $('#modeBtn');
        if (mb && sess.mode && labels[sess.mode]) mb.title = labels[sess.mode];
      }
    } catch (e) {}
    // 关闭窗口前同步保存会话，保证进度落盘
    window.addEventListener('beforeunload', () => { saveSessionNow(true); });

    // 侧边栏底部音源状态 + 快切菜单
    await refreshSourceFooter();
    // 音源加载完成时（可能晚于界面初始化）主动刷新状态，避免一直显示「未加载音源」
    if (window.melody.onSourceReady) {
      window.melody.onSourceReady(() => { refreshSourceFooter(); });
    }

    await renderDiscover();
  }

  return { init, showToast };
})();

document.addEventListener('DOMContentLoaded', () => App.init());
