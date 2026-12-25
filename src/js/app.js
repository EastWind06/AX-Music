/**
 * App - 渲染进程主逻辑
 * 负责：界面渲染、视图切换、事件绑定、推荐流程编排
 */
const App = (() => {
  const {
    $, $$, DEFAULT_THEME, THEMES, applyTheme, showToast, updateModeIcon,
    esc, fmtPlayCount, paintRange, applyCoverTint, defaultTintFor,
    skeletonSongs, skeletonCards, emptyStateHtml, initSidebarUX
  } = window.UIUtils;
  const { FX_MODES, applyWeatherFx, setWeatherFx } = window.AmbientFX;
  const content = $('#content');
  let currentView = 'discover';
  let currentPlaylists = [];
  let lastSearchResults = [];
  let candidatePool = []; // 推荐候选池缓存
  let searchTimer = null;
  let lyricLines = [];
  let lyricTimer = null;
  let lyricManualUntil = 0;   // 手动滚动歌词后暂停自动跟随的时间戳

  function setTheme(id) {
    applyTheme(id);
    Store.setSetting('theme', id);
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
            ${song.cover ? `<img class="song-cover" src="${esc(song.cover)}" loading="lazy" decoding="async" onerror="this.style.display='none'">` : '<span class="song-cover-ph">♪</span>'}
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
          ${showReason ? `<button class="mini-btn dislike-btn" data-act="dislike" title="不感兴趣，减少此类推荐"><svg viewBox="0 0 24 24" width="15" height="15"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm5 11H7v-2h10v2z"/></svg></button>` : ''}
        </div>
      </div>`;
  }

  let batchAnchorIdx = -1;   // Shift 范围选择的基准行
  let lastBoundSongs = [];   // 当前列表数据（全选用）

  function bindSongRows(songs, opts = {}) {
    lastBoundSongs = songs || [];
    $$('.song-row').forEach(row => {
      row.addEventListener('dblclick', () => {
        const idx = parseInt(row.dataset.idx);
        Player.setQueue(songs, idx);
        updatePlayerBar();
      });
      row.addEventListener('click', e => {
        if (e.shiftKey && batchAnchorIdx >= 0) {
          // Shift 范围选择：从基准行到当前行全部选中
          e.preventDefault();
          e.stopPropagation();
          const curIdx = parseInt(row.dataset.idx);
          const lo = Math.min(batchAnchorIdx, curIdx);
          const hi = Math.max(batchAnchorIdx, curIdx);
          const pairs = $$('.song-row')
            .map(r => ({ row: r, idx: parseInt(r.dataset.idx) }))
            .filter(p => p.idx >= lo && p.idx <= hi)
            .map(p => ({ row: p.row, song: songs[p.idx] }));
          BatchBar.selectRows(pairs);
          return;
        }
        if (e.ctrlKey || e.metaKey || (BatchBar.isBatchMode && BatchBar.isBatchMode() && !e.target.closest('[data-act]'))) {
          e.preventDefault();
          e.stopPropagation();
          batchAnchorIdx = parseInt(row.dataset.idx);
          BatchBar.toggleRow(row, songs[parseInt(row.dataset.idx)]);
          return;
        }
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
          } else if (btn.dataset.act === 'dislike') {
            Store.addDislike(song);
            row.style.transition = 'opacity .25s, transform .25s';
            row.style.opacity = '0';
            row.style.transform = 'translateX(20px)';
            setTimeout(() => row.remove(), 240);
            showToast('已减少此类推荐');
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
  /** 当前发现页激活的大卡来源（'daily' | 'new' | ''） */
  let activeDiscoverSource = '';
  let discoverNewSongs = [];

  /** 同步发现页大卡（潮趣日推/新歌大赏）与热歌/新歌榜单的实时播放状态 */
  function syncDiscoverPlayingState() {
    if (currentView !== 'discover') return;
    const cur = Player.currentSong();
    const audio = Player.getAudio();
    const isPlaying = !!(cur && audio && !audio.paused);
    const isLoading = !!(cur && $('#playBtn') && $('#playBtn').classList.contains('loading'));

    const dailyList = (dailyDiscoverCache && dailyDiscoverCache.songs) || [];
    const inDaily = !!(cur && dailyList.some(s => String(s.id) === String(cur.id)));
    const inNew = !!(cur && discoverNewSongs.some(s => String(s.id) === String(cur.id)));

    const PAUSE_SVG = '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>';
    const PLAY_SVG = '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>';

    const updateBanner = (bannerId, btnId, statusId, coverId, isActive) => {
      const banner = $(bannerId);
      const btn = $(btnId);
      const status = $(statusId);
      if (!banner || !btn) return;
      banner.classList.toggle('is-active', isActive);
      banner.classList.toggle('is-playing', isActive && isPlaying);
      btn.innerHTML = (isActive && isPlaying) ? PAUSE_SVG : PLAY_SVG;
      btn.title = isActive ? (isPlaying ? '暂停播放' : '继续播放') : '播放全部';
      if (status) {
        const txt = status.querySelector('.disc-now-txt');
        if (isActive && cur) {
          const stateLabel = isLoading ? '加载中' : (isPlaying ? '正在播放' : '已暂停');
          if (txt) txt.textContent = `${stateLabel} · ${cur.title}`;
          status.classList.add('show');
        } else {
          status.classList.remove('show');
        }
      }
      // 播放该推荐大卡时，封面实时同步为当前曲目封面
      if (isActive && cur && cur.cover) {
        const cov = $(coverId);
        if (cov) {
          const img = cov.querySelector('img');
          if (!img || img.getAttribute('src') !== cur.cover) {
            cov.innerHTML = `<img src="${esc(cur.cover)}">`;
          }
        }
      }
    };

    const hotActive = !!(cur && (activeDiscoverSource === 'daily' ? inDaily : (activeDiscoverSource === '' && inDaily && !inNew)));
    const newActive = !!(cur && (activeDiscoverSource === 'new' ? inNew : (activeDiscoverSource === '' && inNew && !inDaily)));
    updateBanner('#discHotBanner', '#discHotPlay', '#discHotStatus', '#discHotCover', hotActive);
    updateBanner('#discNewBanner', '#discNewPlay', '#discNewStatus', '#discNewCover', newActive);

    // 同步发现页热歌榜 / 新歌榜的当前播放高亮
    $$('.chart-row').forEach(row => {
      const hit = !!(cur && row.dataset.songId && String(row.dataset.songId) === String(cur.id));
      row.classList.toggle('playing', hit);
    });
  }

  async function renderDiscover() {
    currentView = 'discover';
    $$('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.view === 'discover'));
    content.innerHTML = `
      <div class="discover-grid">
        <div class="disc-banner green clickable" id="discHotBanner" title="查看潮趣日推全部歌曲">
          <div class="disc-text">
            <h2>潮趣日推</h2>
            <p>「为你量身打造的专属歌单」</p>
            <div class="disc-controls">
              <button class="disc-play" id="discHotPlay" title="播放全部"><svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M8 5v14l11-7z"/></svg></button>
              <div class="disc-now-pill" id="discHotStatus">
                <span class="disc-eq"><i></i><i></i><i></i></span>
                <span class="disc-now-txt"></span>
              </div>
            </div>
          </div>
          <div class="disc-cover" id="discHotCover"></div>
        </div>
        <div class="disc-banner purple clickable" id="discNewBanner" title="查看新歌大赏全部歌曲">
          <div class="disc-text">
            <h2>新歌大赏</h2>
            <p>「新鲜出炉的华语与全球新曲」</p>
            <div class="disc-controls">
              <button class="disc-play" id="discNewPlay" title="播放全部"><svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M8 5v14l11-7z"/></svg></button>
              <div class="disc-now-pill" id="discNewStatus">
                <span class="disc-eq"><i></i><i></i><i></i></span>
                <span class="disc-now-txt"></span>
              </div>
            </div>
          </div>
          <div class="disc-cover" id="discNewCover"></div>
        </div>
      </div>
      <div class="section-heading"><h2>宝藏歌单库</h2><span class="heading-sub">网友真实合集 · 持续更新</span><button class="icon-btn" id="treasureMore" title="换一批"><svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M17.65 6.35A7.95 7.95 0 0 0 12 4a8 8 0 1 0 8 8h-2a6 6 0 1 1-1.76-4.24L13 11h7V4l-2.35 2.35z"/></svg></button></div>
      <div class="treasure-grid" id="treasureGrid">${skeletonCards(6)}</div>
      <div class="chart-columns">
        <div class="chart-col">
          <div class="chart-head"><h2>热歌榜 <button class="icon-btn chart-play" id="chartHotPlay" title="播放全部"><svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M8 5v14l11-7z"/></svg></button></h2><span class="chart-time" id="chartHotTime"></span></div>
          <div id="chartHot">${skeletonSongs(5)}</div>
        </div>
        <div class="chart-col">
          <div class="chart-head"><h2>新歌榜 <button class="icon-btn chart-play" id="chartNewPlay" title="播放全部"><svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M8 5v14l11-7z"/></svg></button></h2><span class="chart-time" id="chartNewTime"></span></div>
          <div id="chartNew">${skeletonSongs(5)}</div>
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
      <div class="chart-row" data-idx="${idx}" data-song-id="${esc(song.id)}">
        <span class="cr-num ${idx < 3 ? 'top' : ''}">${idx + 1}</span>
        <div class="cr-cover">${song.cover ? `<img src="${esc(song.cover)}" loading="lazy" decoding="async" onerror="this.style.display='none'">` : '<span>♪</span>'}</div>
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
      // 15% 探索度：大部分根据口味推，少量热歌惊喜；负反馈降权
      songs = Recommender.recommend(pool, events, favorites, 30, 0.15, Store.getDislikes());
    } catch (e) { console.error('daily discover failed', e); }
    if (!songs.length) {
      // 无画像时兜底：热门经典
      try { songs = dedupeSongs(await ensureCandidatePool()).slice(0, 30); } catch (e) { Logger.warn('discover', '推荐候选池生成失败', e); }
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
      discoverNewSongs = nw.slice(0, 30);
      const dailySongs = await getDailyDiscoverSongs();
      const hotCoverEl = $('#discHotCover');
      if (hotCoverEl && dailySongs[0]) hotCoverEl.innerHTML = dailySongs[0].cover ? `<img src="${esc(dailySongs[0].cover)}">` : '';
      const newCoverEl = $('#discNewCover');
      if (newCoverEl && nw[0]) newCoverEl.innerHTML = nw[0].cover ? `<img src="${esc(nw[0].cover)}">` : '';
      $('#discHotPlay').addEventListener('click', e => {
        e.stopPropagation();
        if (!dailySongs.length) return;
        const cur = Player.currentSong();
        if (activeDiscoverSource === 'daily' && cur && dailySongs.some(s => String(s.id) === String(cur.id))) {
          Player.toggle();
          syncDiscoverPlayingState();
          return;
        }
        activeDiscoverSource = 'daily';
        Player.setAutoSkipNoSource(true);
        Player.setQueue(dailySongs.slice(0, 30), 0); updatePlayerBar(); syncDiscoverPlayingState(); showToast('开始播放潮趣日推');
      });
      $('#discNewPlay').addEventListener('click', e => {
        e.stopPropagation();
        if (!nw.length) return;
        const cur = Player.currentSong();
        if (activeDiscoverSource === 'new' && cur && discoverNewSongs.some(s => String(s.id) === String(cur.id))) {
          Player.toggle();
          syncDiscoverPlayingState();
          return;
        }
        activeDiscoverSource = 'new';
        Player.setQueue(nw.slice(0, 30), 0); updatePlayerBar(); syncDiscoverPlayingState(); showToast('开始播放新歌大赏');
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
          sub: '新鲜出炉的华语与全球新曲 · 每日更新' + (charts.updateTime ? ' · 更新于 ' + charts.updateTime : ''),
          songs: nw.slice(0, 30)
        });
      });

      // 宝藏歌单库：网易云歌单广场的真实网友合集（带播放量，支持换一批）
      // v2.0.16：整批结果持久缓存到 localStorage——重进软件不重新抓取，
      // 只有点右上角「换一批」才换页请求，避免每次启动都刷一遍
      const TREASURE_MAX_PAGE = 40;
      const randTreasureOffset = (exclude) => {
        let o;
        do { o = Math.floor(Math.random() * TREASURE_MAX_PAGE) * 10; } while (o === exclude);
        return o;
      };
      let treasureCache = null;
      try { treasureCache = JSON.parse(localStorage.getItem('ax-treasure') || 'null'); } catch (e) {}
      if (!treasureCache || !Array.isArray(treasureCache.pls)) treasureCache = null;
      let treasureOffset = treasureCache ? treasureCache.offset : randTreasureOffset(-1);

      async function fetchTreasure() {
        let pls = [];
        // 启动初期接口未就绪会拿不到数据，自动重试 3 次（间隔 3s）
        for (let i = 0; i < 3 && !pls.length; i++) {
          if (i) await new Promise(r => setTimeout(r, 3000));
          pls = await MusicAPI.treasurePlaylists(10, treasureOffset).catch(() => []);
        }
        return pls;
      }

      function renderTreasureCards(pls) {
        const grid = $('#treasureGrid');
        if (!grid) return;
        grid.innerHTML = pls.map((p, i) => `
          <div class="treasure-card" data-pidx="${i}" title="${esc(p.name)}${p.creator ? '\n创建者: ' + p.creator : ''}">
            <div class="tc-cover">${p.cover ? `<img src="${esc(p.cover)}" loading="lazy" decoding="async">` : '<span>♪</span>'}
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
      async function renderTreasure() {
        const grid = $('#treasureGrid');
        if (!grid) return;
        // 有缓存直接渲染，不重新请求（重进软件看到的仍是同一批）
        if (treasureCache && treasureCache.pls.length) { renderTreasureCards(treasureCache.pls); return; }
        grid.innerHTML = skeletonCards(6);
        const pls = await fetchTreasure();
        if (pls.length) {
          treasureCache = { offset: treasureOffset, pls };
          try { localStorage.setItem('ax-treasure', JSON.stringify(treasureCache)); } catch (e) {}
          renderTreasureCards(pls);
        } else {
          grid.innerHTML = '<div class="empty-state">歌单加载失败，请点右上角刷新重试</div>';
        }
      }
      renderTreasure();
      const tmore = $('#treasureMore');
      if (tmore) tmore.addEventListener('click', async () => {
        // 手动刷新：换一批 = 跳到新的随机页重新抓取并更新缓存
        const grid = $('#treasureGrid');
        if (grid) grid.innerHTML = skeletonCards(6);
        treasureOffset = randTreasureOffset(treasureOffset);
        const pls = await fetchTreasure();
        if (pls.length) {
          treasureCache = { offset: treasureOffset, pls };
          try { localStorage.setItem('ax-treasure', JSON.stringify(treasureCache)); } catch (e) {}
        }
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
          activeDiscoverSource = '';
          openSongDetail(list[idx], list.slice(0, 30));
        });
      });
      syncDiscoverPlayingState();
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

  /** 渲染歌单搜索结果（卡片网格，支持多平台） */
  /** 搜索结果：歌手卡片网格（头像圆形 + 名字 + 别名 + 歌曲/专辑数） */
  function renderArtistResults(artists, keyword, resultBox) {
    if (!artists || !artists.length) {
      resultBox.innerHTML = `<div class="empty-state"><h3>没有找到相关歌手</h3><p>换个关键词试试，比如「周杰伦」「林俊杰」「Taylor Swift」</p></div>`;
      return;
    }
    resultBox.innerHTML = `
      <div class="pl-result-head">共找到 ${artists.length} 位歌手 · 来自${plPlatformLabel(currentArtistPlatform)} · 点开查看歌曲与专辑</div>
      <div class="artist-result-grid">
        ${artists.map((a, idx) => {
          const pf = a.platform || currentArtistPlatform;
          return `<div class="artist-card" data-artistid="${esc(a.id)}" data-idx="${idx}" data-platform="${esc(pf)}">
            <div class="artist-avatar">
              ${a.cover
                ? `<img src="${esc(a.cover)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none';this.nextElementSibling.style.display=''">`
                  + `<span class="artist-initial" style="display:none">${esc(String(a.name || '♪').slice(0, 1))}</span>`
                : `<span class="artist-initial">${esc(String(a.name || '♪').slice(0, 1))}</span>`}
              <span class="artist-plat-badge">${esc(plPlatformLabel(pf))}</span>
            </div>
            <div class="artist-card-name" title="${esc(a.name)}">${esc(a.name)}</div>
            <div class="artist-card-alias">${esc((a.alias || []).slice(0, 2).join(' · '))}</div>
            <div class="artist-card-meta">${a.musicSize ? a.musicSize + ' 首歌曲' : ''}${a.albumSize ? ' · ' + a.albumSize + ' 张专辑' : ''}</div>
          </div>`;
        }).join('')}
      </div>`;
    $$('.artist-card').forEach(card => {
      card.addEventListener('click', () => {
        const idx = parseInt(card.dataset.idx);
        const a = artists[idx];
        openArtistView(a.id, 'songs', a.platform || currentArtistPlatform, a);
      });
    });
  }

  function renderPlaylistResults(pls, keyword, resultBox) {
    const label = plPlatformLabel(currentPlPlatform);
    if (!pls || !pls.length) {
      const tip = currentPlPlatform === 'wy'
        ? '换个关键词试试，比如「周杰伦」「华语」「民谣」「夜跑」'
        : `「${label}」暂时没有搜到：可能是接口短时限流，等十几秒再点一次，或先切到「酷狗音乐 / 网易云」`;
      resultBox.innerHTML = `<div class="empty-state"><h3>没有找到相关歌单</h3><p>${tip}<br>也可以切换到「单曲」搜索歌曲</p></div>`;
      return;
    }
    resultBox.innerHTML = `
      <div class="pl-result-head">共 ${pls.length} 个歌单 · 来自${label} · 点开可一键收藏到我的歌单</div>
      <div class="pl-result-grid">
        ${pls.map(p => {
          const pf = p.platform || currentPlPlatform;
          return `<div class="pl-result-card" data-plid="${esc(p.id)}" data-plname="${esc(p.name)}" data-plplatform="${esc(pf)}">
          <div class="prc-cover">
            ${p.cover ? `<img src="${esc(p.cover)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none'">` : '<span>♪</span>'}
            <span class="prc-play">${MusicAPI.fmtPlayCount(p.playCount || 0)}</span>
            <span class="prc-plat">${esc(plPlatformLabel(pf))}</span>
          </div>
          <div class="prc-name" title="${esc(p.name)}">${esc(p.name)}</div>
          <div class="prc-meta">${p.count ? p.count + ' 首' : ''}</div>
        </div>`;
        }).join('')}
      </div>`;
    $$('.pl-result-card').forEach(card => {
      card.addEventListener('click', async () => {
        const id = card.dataset.plid;
        const pf = card.dataset.plplatform || currentPlPlatform;
        showToast('正在打开歌单...');
        let d = null;
        try { d = await MusicAPI.playlistDetail(id, pf); } catch (e) { d = null; }
        if (!d || !d.songs || !d.songs.length) { showToast('歌单加载失败或为空，请重试'); return; }
        openPlaylistView({
          name: d.name || card.dataset.plname,
          cover: d.cover,
          sub: (d.description || '').slice(0, 50) || ('来自' + plPlatformLabel(pf)),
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

  /* ---------- 歌手详情（热门歌曲 + 专辑） ---------- */
  let artistViewState = null; // { id, tab, songs, albums, loaded }
  let currentAlbumId = null;  // 当前专辑页 id，供歌曲详情返回时定位
  let currentAlbumPlatform = 'wy'; // 当前专辑页平台，供歌曲详情返回时定位

  async function openArtistView(id, tab, platform, meta, from) {
    if (!id) return;
    const pf = platform || 'wy';
    const src = from || (currentView === 'detail' ? 'detail' : 'search');
    currentView = 'artist';
    exitImmersive();
    $$('.nav-item').forEach(n => n.classList.remove('active'));
    tab = tab || 'songs';
    const st = artistViewState && String(artistViewState.id) === String(id) && artistViewState.platform === pf ? artistViewState : null;
    artistViewState = {
      id, tab, platform: pf, from: src,
      meta: meta || (st && st.meta) || null,
      songs: st ? st.songs : null,
      albums: st ? st.albums : null,
      detail: st ? st.detail : null
    };
    content.innerHTML = `
      <div class="artist-page">
        <button class="detail-back" id="artistBack" title="返回"><svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/></svg>返回</button>
        <div class="artist-hero" id="artistHero">
          <div class="ah-avatar" id="artistAvatar"><span>♪</span></div>
          <div class="ah-info">
            <h1 id="artistName">歌手</h1>
            <div class="ah-alias" id="artistAlias"></div>
            <div class="ah-tags" id="artistTags"></div>
            <div class="ah-meta" id="artistMeta"></div>
            <div class="ah-actions">
              <button class="hero-btn" id="artistPlayAll"><svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M8 5v14l11-7z"/></svg> 播放热门歌曲</button>
            </div>
          </div>
        </div>
        <div class="artist-desc" id="artistDesc" style="display:none"></div>
        <div class="artist-tabs">
          <button class="artist-tab${tab === 'songs' ? ' active' : ''}" data-tab="songs">热门歌曲</button>
          <button class="artist-tab${tab === 'albums' ? ' active' : ''}" data-tab="albums">专辑</button>
          <button class="artist-tab${tab === 'intro' ? ' active' : ''}" data-tab="intro">简介</button>
        </div>
        <div id="artistTabContent"><div class="loading-small">正在加载歌手资料...</div></div>
      </div>`;

    $('#artistBack').addEventListener('click', () => {
      if (artistViewState && artistViewState.from === 'detail' && detailSong) {
        // 从歌曲详情页的歌手名点进来，返回详情页
        openSongDetail(detailSong, null);
      } else {
        // 回到歌手搜索结果（用缓存秒出，不重复打接口）
        doSearch(currentSearchKeyword, currentSearchSource, 'artist');
      }
    });
    $$('.artist-tab').forEach(t => t.addEventListener('click', () => {
      if (artistViewState.tab === t.dataset.tab) return;
      artistViewState.tab = t.dataset.tab;
      $$('.artist-tab').forEach(x => x.classList.toggle('active', x.dataset.tab === artistViewState.tab));
      renderArtistTab();
    }));
    $('#artistPlayAll').addEventListener('click', () => {
      const list = artistViewState.songs || [];
      if (!list.length) { showToast('热门歌曲还没加载好'); return; }
      Player.setQueue(list, 0); updatePlayerBar(); showToast('开始播放热门歌曲');
    });

    // 并行加载歌手详情 + 歌曲 + 专辑（QQ/酷狗走各自接口，网易云走原 API）
    const artistName = (artistViewState.meta && artistViewState.meta.name) || '';
    const [detail, songs, albums] = await Promise.all([
      st && st.detail ? Promise.resolve(st.detail) : MusicAPI.artistDetail(id, pf, artistViewState.meta),
      st && st.songs ? Promise.resolve(st.songs) : MusicAPI.artistSongs(id, 50, 0, pf, artistName),
      st && st.albums ? Promise.resolve(st.albums) : MusicAPI.artistAlbums(id, 60, 0, pf)
    ]);
    if (currentView !== 'artist' || !artistViewState || String(artistViewState.id) !== String(id)) return;
    artistViewState.detail = detail;
    artistViewState.songs = songs || [];
    artistViewState.albums = albums || [];

    // 头部信息
    const name = (detail && detail.name) || artistName || '';
    $('#artistName').textContent = name || '歌手';
    $('#artistAlias').textContent = (detail && detail.alias || []).slice(0, 3).join(' · ');
    $('#artistTags').innerHTML = (detail && detail.identifyTags || []).slice(0, 3).map(t => `<span class="ah-tag">${esc(t)}</span>`).join('');
    const metaLines = [];
    if (pf !== 'wy') metaLines.push(plPlatformLabel(pf));
    if (detail && detail.musicSize) metaLines.push(detail.musicSize + ' 首歌曲');
    else if (songs && songs.length) metaLines.push('热门 ' + songs.length + ' 首');
    if (detail && detail.albumSize) metaLines.push(detail.albumSize + ' 张专辑');
    else if (albums && albums.length) metaLines.push('专辑 ' + albums.length + ' 张');
    $('#artistMeta').textContent = metaLines.join(' · ');
    const cover = (detail && detail.cover) || (artistViewState.meta && artistViewState.meta.cover);
    const av = $('#artistAvatar');
    if (cover) {
      av.innerHTML = `<img src="${esc(cover)}" alt="歌手" referrerpolicy="no-referrer" onerror="this.style.display='none';this.nextElementSibling&&(this.nextElementSibling.style.display='')">`
        + `<span style="display:none">${esc((name || '♪').slice(0, 1))}</span>`;
    } else {
      av.innerHTML = `<span>${esc((name || '♪').slice(0, 1))}</span>`;
    }
    const descEl = $('#artistDesc');
    if (detail && detail.desc) { descEl.textContent = detail.desc; descEl.style.display = ''; } else descEl.style.display = 'none';
    document.title = (name || '歌手') + ' - AX Music';
    renderArtistTab();
    content.scrollTop = 0;
  }

  function renderArtistTab() {
    if (!artistViewState || currentView !== 'artist') return;
    const box = $('#artistTabContent');
    if (!box) return;
    const tab = artistViewState.tab;
    const songs = artistViewState.songs || [];
    const albums = artistViewState.albums || [];
    if (tab === 'songs') {
      if (!songs.length) { box.innerHTML = `<div class="empty-state"><h3>暂无热门歌曲</h3><p>换个歌手试试</p></div>`; return; }
      box.innerHTML = `<div class="song-list">
        <div class="list-header"><span>#</span><span>歌曲</span><span>歌手</span><span>专辑</span><span>时长</span><span></span></div>
        ${songs.map((s, i) => songRowHTML(s, i)).join('')}
      </div>`;
      // 歌手页歌曲已自带网易云官方封面，不走搜索页的封面校正通道（避免 lastSearchResults 索引错乱）
      bindSongRows(songs);
    } else if (tab === 'albums') {
      if (!albums.length) { box.innerHTML = `<div class="empty-state"><h3>暂无专辑</h3><p>换个歌手试试</p></div>`; return; }
      // 性能：网易云 picUrl 是原图（可达 3000px+），一批 60 张同时解码会明显卡顿。
      // 1) 缩略图参数把体积/解码开销降到 240px；2) data-src 分批挂载，每批 8 张错峰加载。
      const thumbOf = u => {
        const s = String(u || '');
        if (!s) return '';
        if (/music\.126\.net/.test(s)) return s + (s.includes('?') ? '&' : '?') + 'param=240y240';
        return s;
      };
      box.innerHTML = `<div class="album-grid">
        ${albums.map(a => `<div class="album-card" data-albumid="${esc(a.id)}">
          <div class="album-cover">
            ${a.cover ? `<img decoding="async" loading="lazy" data-src="${esc(thumbOf(a.cover))}" referrerpolicy="no-referrer" onerror="this.style.display='none'">` : '<span>♪</span>'}
          </div>
          <div class="album-card-name" title="${esc(a.name)}">${esc(a.name)}</div>
          <div class="album-card-meta">${a.size ? a.size + ' 首' : ''}${a.year ? ' · ' + esc(a.year) : ''}${a.type ? ' · ' + esc(a.type) : ''}</div>
        </div>`).join('')}
      </div>`;
      const gridImgs = $$('#artistTabContent .album-cover img[data-src]');
      let gi = 0;
      (function loadCoverBatch() {
        const end = Math.min(gi + 8, gridImgs.length);
        for (; gi < end; gi++) { gridImgs[gi].src = gridImgs[gi].dataset.src; gridImgs[gi].removeAttribute('data-src'); }
        if (gi < gridImgs.length) setTimeout(loadCoverBatch, 50);
      })();
      const apf = artistViewState.platform || 'wy';
      $$('.album-card').forEach(card => card.addEventListener('click', () => openAlbumView(card.dataset.albumid, apf)));
    } else if (tab === 'intro') {
      const d = artistViewState.detail || {};
      box.innerHTML = `<div class="artist-intro">
        <h3>${esc(d.name || '歌手')} 简介</h3>
        <p>${esc(d.desc || '暂无简介')}</p>
        ${(d.alias || []).length ? `<p class="intro-alias">别名：${esc(d.alias.join(' / '))}</p>` : ''}
      </div>`;
    }
  }

  /* ---------- 专辑详情（歌曲列表，可整张播放） ---------- */
  async function openAlbumView(id, platform) {
    if (!id) return;
    const apf = platform || 'wy';
    currentAlbumId = id;
    currentAlbumPlatform = apf;
    currentView = 'album';
    exitImmersive();
    $$('.nav-item').forEach(n => n.classList.remove('active'));
    content.innerHTML = `
      <div class="playlist-page album-page">
        <button class="detail-back" id="albumBack" title="返回"><svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/></svg>返回</button>
        <div class="playlist-hero">
          <div class="ph-cover" id="albumCover"><span>♪</span></div>
          <div class="ph-info">
            <h1 id="albumName">专辑</h1>
            <p class="ph-sub" id="albumSub"></p>
            <div class="ph-actions">
              <button class="hero-btn" id="albumPlayAll"><svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M8 5v14l11-7z"/></svg> 播放全部</button>
              <button class="hero-btn ghost" id="albumCollect">＋ 收藏到我的歌单</button>
              <span class="ph-count" id="albumCount"></span>
            </div>
          </div>
        </div>
        <div id="albumSongList"><div class="loading-small">正在加载专辑...</div></div>
      </div>`;
    $('#albumBack').addEventListener('click', () => {
      if (artistViewState && artistViewState.id) {
        openArtistView(artistViewState.id, 'albums', artistViewState.platform, artistViewState.meta, artistViewState.from);
      } else renderDiscover();
    });
    const detail = await MusicAPI.albumDetail(id, apf);
    if (currentView !== 'album') return;
    if (!detail || !detail.songs || !detail.songs.length) {
      $('#albumSongList').innerHTML = `<div class="empty-state"><h3>专辑加载失败</h3><p>请稍后重试</p></div>`;
      return;
    }
    if (detail.cover) $('#albumCover').innerHTML = `<img src="${esc(detail.cover)}" referrerpolicy="no-referrer" onerror="this.parentElement.classList.add('ph-fallback');this.remove()">`;
    $('#albumName').textContent = detail.name;
    $('#albumSub').textContent = `[ ${detail.artist || '未知歌手'}${detail.publishTime ? ' · ' + new Date(detail.publishTime).toLocaleDateString('zh-CN') : ''} ]`;
    $('#albumCount').textContent = `共 ${detail.songs.length} 首`;
    $('#albumSongList').innerHTML = `<div class="song-list">
      <div class="list-header"><span>#</span><span>歌曲</span><span>歌手</span><span>专辑</span><span>时长</span><span></span></div>
      ${detail.songs.map((s, i) => songRowHTML(s, i)).join('')}
    </div>`;
    bindSongRows(detail.songs);
    $('#albumPlayAll').addEventListener('click', () => {
      Player.setQueue(detail.songs, 0); updatePlayerBar(); showToast('开始播放专辑');
    });
    const collect = $('#albumCollect');
    collect.addEventListener('click', () => {
      const base = String(detail.name || '收藏的专辑').slice(0, 34);
      let name = base, n = 2;
      while (Store.getPlaylists().some(p => p.name === name)) name = base + ' (' + (n++) + ')';
      const pl = Store.createPlaylist(name);
      let added = 0;
      detail.songs.forEach(s => { const r = Store.addSongToPlaylist(pl.id, s); if (r && r.ok) added++; });
      collect.textContent = '✓ 已收藏';
      collect.disabled = true;
      collect.style.opacity = '.65';
      showToast(added ? `已收藏到「${name}」· ${added} 首` : `「${name}」里的歌都已在我的歌单中`);
    });
    content.scrollTop = 0;
  }

  /* ---------- 推荐视图 ---------- */
  async function renderRecommend() {
    currentView = 'recommend';
    $$('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.view === 'recommend'));

    const stats = Store.getStats();
    const dislikes = Store.getDislikes();
    const profile = (() => { Recommender.buildProfile(Store.getEvents(), Store.getFavorites(), dislikes); return Recommender.getProfileSummary(); })();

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
        ${dislikes.length ? `<div class="neg-feedback">
          <span class="neg-title">已减少推送</span>
          ${profile.negTags.slice(0, 4).map(t => `<span class="tag-chip neg">${esc(t.tag)}</span>`).join('')}
          ${profile.negArtists.slice(0, 3).map(a => `<span class="tag-chip neg">${esc(a.artist)}</span>`).join('')}
          <span class="neg-count">${dislikes.length} 条反馈 · 推荐时降权</span>
        </div>` : ''}
      </div>
      <div class="section-heading">
        <h2>为你推荐</h2>
        <div class="reco-toolbar">
          <span class="reco-explore-label">探索度 <b id="exploreVal">10%</b></span>
          <input type="range" id="exploreSlider" min="0" max="60" value="10" style="width:96px">
          ${BatchBar.toggleBtnHtml()}
          <button class="hero-btn" id="regenBtn" style="padding:7px 15px;font-size:12px">↻ 换一批</button>
        </div>
      </div>
      <div id="recoList">${skeletonSongs(6)}</div>
    `;

    const expSlider = $('#exploreSlider');
    const expVal = $('#exploreVal');
    paintRange(expSlider);
    expSlider.addEventListener('input', () => {
      paintRange(expSlider);
      if (expVal) expVal.textContent = expSlider.value + '%';
    });
    $('#regenBtn').addEventListener('click', () => generateRecommendations(true));
    expSlider.addEventListener('change', () => generateRecommendations(false));
    $('#startRoamBtn').addEventListener('click', () => startRoaming());

    await generateRecommendations(false);
  }

  /** 会话内已展示/已推过的推荐歌曲（换一批时优先排除，避免反复推同一批） */
  const sessionRecoShown = new Set();
  /** 会话内已确认暂无音源/错版的歌曲（推荐时自动剔除） */
  const unplayableSongIds = new Set();
  function markSongUnplayable(song) {
    if (!song) return;
    if (song.id != null) unplayableSongIds.add(String(song.id));
    if (song.songId != null) unplayableSongIds.add(String(song.songId));
  }
  function isLowQualityRecoSong(s) {
    if (!s || !s.title) return true;
    return /伴奏|instrumental|dj版|dj混音|串烧|喊麦|铃声|试听|片段|demo|翻唱|cover|1\.1x|0\.8x|降调|升调|加速版|变速版/i.test(
      String(s.title) + ' ' + String(s.album || '')
    );
  }

  async function generateRecommendations(forceFresh = false) {
    const listEl = $('#recoList');
    if (!listEl) return;
    listEl.innerHTML = skeletonSongs(6);

    try {
      // 候选池：热歌榜 + 多平台动态扩充池 + 收藏，过滤伴奏/DJ/已知无音源
      const rawPool = dedupeSongs((await ensureCandidatePool(forceFresh)).concat(Store.getFavorites()))
        .filter(s => !isLowQualityRecoSong(s) && !unplayableSongIds.has(String(s.id)) && !unplayableSongIds.has(String(s.songId || '')));
      const exploreRate = parseInt($('#exploreSlider') ? $('#exploreSlider').value : 10) / 100;
      const events = Store.getEvents();
      const favorites = Store.getFavorites();

      // 换一批时排除已展示过的歌曲；如果池子快消耗完则清零已展示记录重新轮换
      const exclude = new Set(unplayableSongIds);
      if (forceFresh) sessionRecoShown.forEach(id => exclude.add(id));
      let songs = Recommender.recommend(rawPool, events, favorites, 40, forceFresh ? Math.max(exploreRate, 0.25) : exploreRate, Store.getDislikes(), exclude);
      if (forceFresh && songs.length < 15 && sessionRecoShown.size > 0) {
        sessionRecoShown.clear();
        songs = Recommender.recommend(rawPool, events, favorites, 40, Math.max(exploreRate, 0.25), Store.getDislikes(), unplayableSongIds);
      }
      if (!songs.length) {
        listEl.innerHTML = '<div class="empty-state"><h3>暂时没有可推荐的歌曲</h3><p>请检查音源连接后重试</p></div>';
        return;
      }
      songs.forEach(s => sessionRecoShown.add(String(s.id)));
      if (sessionRecoShown.size > 400) sessionRecoShown.clear();

      listEl.innerHTML = `
        <div class="song-list">
          <div class="list-header"><span>#</span><span>歌曲（推荐理由）</span><span>歌手</span><span>专辑</span><span>时长</span><span></span></div>
          ${songs.map((s, i) => songRowHTML(s, i, true)).join('')}
        </div>`;
      bindSongRows(songs);

      // 双击推荐歌曲时，开启推荐队列自动跳无音源模式并记录事件
      $$('.song-row', listEl).forEach(row => {
        row.addEventListener('dblclick', () => {
          Player.setAutoSkipNoSource(true);
          Store.recordEvent('search', null, { query: 'recommend-play' });
        });
      });
    } catch (e) {
      console.error(e);
      listEl.innerHTML = '<div class="empty-state"><h3>推荐生成失败</h3><p>' + esc(e.message) + '</p></div>';
    }
  }

  /* ---------- 沉浸式推荐播放（私人漫游） ---------- */
  let roamSongs = [];
  let roamIndex = 0;
  let extraPool = []; // 多平台经典/风格补充池（动态增长）
  let profilePool = []; // 画像关键词候选池（动态增长）
  let poolBatchCursor = 0;
  let profileArtistCursor = 0;

  const DISCOVERY_SEEDS = [
    ['周杰伦', 'tx'], ['林俊杰', 'tx'], ['陈奕迅', 'tx'], ['邓紫棋', 'tx'],
    ['华语经典', 'tx'], ['粤语金曲', 'kg'], ['民谣精选', 'wy'], ['治愈系情歌', 'tx'],
    ['薛之谦', 'wy'], ['毛不易', 'wy'], ['五月天', 'tx'], ['孙燕姿', 'tx'],
    ['深夜听歌', 'wy'], ['欧美流行', 'tx'], ['温柔女声', 'kg'], ['轻快节奏', 'tx'],
    ['许嵩', 'wy'], ['陶喆', 'tx'], ['王菲', 'tx'], ['张学友', 'kg']
  ];

  /** 推荐候选池：热歌榜 + 多平台(QQ/酷狗/网易)动态轮换扩充 + 画像歌手轮换，避免永远在固定百首歌里打转 */
  async function ensureCandidatePool(forceExpand = false) {
    if (candidatePool.length < 60) {
      const charts = await MusicAPI.getCharts().catch(() => ({ hot: [], new: [] }));
      candidatePool = dedupeSongs(candidatePool.concat((charts.hot || []).slice(0, 80)));
    }

    // 首次加载或强制扩充时，拉取 2 组轮换种子（并发，混合 tx/kg/wy 提高音源可用率）
    if (extraPool.length < 40 || forceExpand) {
      const picks = [];
      for (let i = 0; i < 2; i++) {
        picks.push(DISCOVERY_SEEDS[poolBatchCursor % DISCOVERY_SEEDS.length]);
        poolBatchCursor++;
      }
      const fetched = await Promise.all(picks.map(([kw, pf]) =>
        MusicAPI.search(kw, 18, 1, pf).catch(() => [])
      ));
      fetched.forEach(list => {
        const clean = (list || []).filter(s => !isLowQualityRecoSong(s));
        extraPool = dedupeSongs(extraPool.concat(clean));
      });
    }

    // 画像关键词：每次扩充按常听歌手/收藏歌手轮换抓取新歌（多平台混合）
    if (!profilePool.length || forceExpand) {
      try {
        Recommender.buildProfile(Store.getEvents(), Store.getFavorites(), Store.getDislikes());
        const p = Recommender.getProfileSummary();
        const favArtists = Store.getFavorites().map(f => (f.artist || '').split(/[、&/]/)[0].trim()).filter(Boolean);
        const allKws = [...new Set([
          ...p.topArtists.slice(0, 8).map(a => a.artist),
          ...favArtists.slice(0, 6),
          ...p.topTags.slice(0, 3).map(t => t.tag)
        ])].filter(Boolean);
        if (allKws.length) {
          const batchKws = [];
          const count = profilePool.length ? 2 : 3;
          for (let i = 0; i < Math.min(count, allKws.length); i++) {
            batchKws.push(allKws[profileArtistCursor % allKws.length]);
            profileArtistCursor++;
          }
          const platforms = ['tx', 'kg', 'wy'];
          const resList = await Promise.all(batchKws.map((kw, idx) =>
            MusicAPI.search(kw, 16, 1, platforms[(profileArtistCursor + idx) % platforms.length]).catch(() => [])
          ));
          resList.forEach(list => {
            const clean = (list || []).filter(s => !isLowQualityRecoSong(s));
            profilePool = dedupeSongs(profilePool.concat(clean));
          });
        }
      } catch (e) { /* 忽略 */ }
    }
    return candidatePool.concat(extraPool, profilePool);
  }

  async function buildRoamQueue(forceExpand = false) {
    const favorites = Store.getFavorites();
    const pool = dedupeSongs((await ensureCandidatePool(forceExpand)).concat(favorites))
      .filter(s => !isLowQualityRecoSong(s) && !unplayableSongIds.has(String(s.id)) && !unplayableSongIds.has(String(s.songId || '')));
    const exploreRate = parseInt($('#exploreSlider') ? $('#exploreSlider').value : 15) / 100;
    const exclude = new Set(unplayableSongIds);
    sessionRecoShown.forEach(id => exclude.add(id));
    let songs = Recommender.recommend(pool, Store.getEvents(), favorites, 30, Math.max(exploreRate, 0.2), Store.getDislikes(), exclude);
    if (songs.length < 15) {
      sessionRecoShown.clear();
      songs = Recommender.recommend(pool, Store.getEvents(), favorites, 30, Math.max(exploreRate, 0.2), Store.getDislikes(), unplayableSongIds);
    }
    songs.forEach(s => sessionRecoShown.add(String(s.id)));
    return songs;
  }

  /** QQ 音乐式自动续播：队列快放完时，动态扩充候选池并排除当前队列/不可播歌曲，持续追加新歌并同步漫游列表 */
  async function extendQueueWithReco(currentSongs) {
    try {
      const exclude = new Set(unplayableSongIds);
      (currentSongs || []).forEach(s => {
        if (s && s.id != null) exclude.add(String(s.id));
        if (s && s.songId != null) exclude.add(String(s.songId));
      });
      // 每次续播主动扩充一次新候选，保证列表持续更新不枯竭
      const pool = dedupeSongs(await ensureCandidatePool(true))
        .filter(s => !isLowQualityRecoSong(s) && !unplayableSongIds.has(String(s.id)) && !unplayableSongIds.has(String(s.songId || '')));
      const batch = Recommender.recommend(pool, Store.getEvents(), Store.getFavorites(), 20, 0.28, Store.getDislikes(), exclude)
        .filter(s => !exclude.has(String(s.id)) && !exclude.has(String(s.songId || '')));
      const fresh = [];
      for (const s of batch) {
        if (exclude.has(String(s.id))) continue;
        fresh.push(s);
        exclude.add(String(s.id));
        sessionRecoShown.add(String(s.id));
        if (fresh.length >= 15) break;
      }
      if (fresh.length) {
        Player.addToQueue(fresh);
        if (currentView === 'immersive' || roamSongs.length) {
          roamSongs = Player.getQueue().map(q => q.song);
          const counter = $('#immCounter');
          if (counter && currentView === 'immersive') {
            counter.textContent = `${roamIndex + 1} / ${roamSongs.length} · 私人漫游`;
          }
        }
      }
    } catch (e) { /* 续播失败静默：队列剩余歌曲照常循环 */ }
  }

  async function startRoaming() {
    showToast('正在生成私人漫游队列...');
    let songs = await buildRoamQueue(true);
    if (!songs.length) { showToast('暂无可推荐歌曲'); return; }

    roamSongs = songs;
    roamIndex = 0;
    enterImmersive();
    Player.setAutoSkipNoSource(true);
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
      const songs = await buildRoamQueue(true);
      if (songs.length) {
        roamSongs = songs; roamIndex = 0;
        Player.setAutoSkipNoSource(true);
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
        <div class="imm-kicker">✦ 私人漫游 · 个性化电台</div>
        <div class="imm-big-title">${esc(song.title)}</div>
        <div class="imm-small-artist">${esc(song.artist)}${song.album ? ' · ' + esc(song.album) : ''}</div>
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
      content.innerHTML = '<div class="empty-state"><svg viewBox="0 0 24 24" width="56" height="56"><path fill="currentColor" d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg><h3>还没有喜欢的歌曲</h3><p>点击歌曲列表中的 ♡ 收藏你喜欢的音乐</p><button class="hero-btn empty-cta" id="favEmptyGo">去发现页逛逛</button></div>';
      const go = $('#favEmptyGo');
      if (go) go.addEventListener('click', () => renderDiscover());
      return;
    }
    content.innerHTML = `
      <div class="page-header">
        <h1>我喜欢的音乐</h1>
        <p>共 ${favorites.length} 首 · 这些歌曲会显著提升推荐准确度</p>
        <div class="header-action-row">
          <button class="hero-btn" id="playFavs">▶ 播放全部</button>
          ${BatchBar.toggleBtnHtml()}
        </div>
      </div>
      <div class="song-list">
        <div class="list-header"><span>#</span><span>歌曲</span><span>歌手</span><span>专辑</span><span>时长</span><span></span></div>
        ${favorites.map((s, i) => songRowHTML(s, i)).join('')}
      </div>`;
    $('#playFavs').addEventListener('click', () => { Player.setQueue(favorites, 0); updatePlayerBar(); });
    bindSongRows(favorites);
  }

  /* ---------- 加入歌单 ---------- */
  let pendingAddSongs = [];
  function openAddToPlaylist(songOrList) {
    const list = (Array.isArray(songOrList) ? songOrList : [songOrList]).filter(Boolean);
    if (!list.length) return;
    pendingAddSongs = list;
    const nameEl = $('#addPlSongName');
    if (nameEl) {
      nameEl.textContent = list.length === 1
        ? `${list[0].title || ''}${list[0].artist ? ' · ' + list[0].artist : ''}`
        : `${list.length} 首歌曲`;
    }
    renderAddPlList();
    const ov = $('#addPlOverlay');
    if (ov) ov.style.display = 'flex';
    const inp = $('#addPlNewName');
    if (inp) { inp.value = ''; setTimeout(() => inp.focus(), 60); }
  }
  function closeAddPl() {
    const ov = $('#addPlOverlay');
    if (ov) ov.style.display = 'none';
    pendingAddSongs = [];
  }
  function renderAddPlList() {
    const box = $('#addPlList');
    if (!box) return;
    const pls = Store.getPlaylists();
    const key = s => String(s && s.source || '') + '|' + String(s && (s.songId || s.id) || '');
    box.innerHTML = pls.length
      ? pls.map(pl => {
          const inCount = pendingAddSongs.filter(s => (pl.songs || []).some(ps => key(ps) === key(s))).length;
          const allIn = inCount === pendingAddSongs.length;
          return `<div class="add-pl-item ${allIn ? 'in-it' : ''}" data-plid="${esc(pl.id)}">
            <span class="add-pl-item-name">${esc(pl.name)}</span>
            <span class="add-pl-item-count">${(pl.songs || []).length} 首${allIn ? ' · 已加入' : inCount ? ' · 部分已加入' : ''}</span>
          </div>`;
        }).join('')
      : '<div class="add-pl-empty">还没有歌单，在下面输入名字新建一个吧</div>';
    $$('#addPlList .add-pl-item').forEach(item => {
      item.addEventListener('click', () => {
        const pl = Store.getPlaylist(item.dataset.plid);
        if (!pl) { showToast('歌单不存在，请重新选择'); return; }
        let added = 0, dup = 0;
        pendingAddSongs.forEach(s => {
          const r = Store.addSongToPlaylist(item.dataset.plid, s);
          if (r && r.ok) added++;
          else if (r && r.reason === 'duplicate') dup++;
        });
        if (added) {
          showToast(`已加入「${pl.name}」${added} 首${dup ? `（${dup} 首已在歌单）` : ''}`);
          closeAddPl();
        } else {
          showToast('这些歌都已经在歌单里了');
          renderAddPlList();
        }
      });
    });
  }
  function doCreateAndAdd() {
    if (!pendingAddSongs.length) return;
    const inp = $('#addPlNewName');
    const name = (inp && inp.value.trim()) || `我的歌单 ${Store.getPlaylists().length + 1}`;
    const pl = Store.createPlaylist(name);
    let added = 0;
    pendingAddSongs.forEach(s => { const r = Store.addSongToPlaylist(pl.id, s); if (r && r.ok) added++; });
    showToast(`已新建「${name}」并加入 ${added} 首歌曲`);
    closeAddPl();
  }

  /* ---------- 导入 QQ 音乐歌单 ---------- */
  function openQQImport() {
    const ov = $('#qqImportOverlay');
    if (!ov) return;
    const inp = $('#qqImportInput');
    const list = $('#qqImportList');
    if (inp) inp.value = '';
    if (list) { list.style.display = 'none'; list.innerHTML = ''; }
    ov.style.display = 'flex';
    setTimeout(() => { if (inp) inp.focus(); }, 60);
  }
  function closeQQImport() {
    const ov = $('#qqImportOverlay');
    if (ov) ov.style.display = 'none';
  }
  async function doQQImportFetch() {
    const inp = $('#qqImportInput');
    const listEl = $('#qqImportList');
    if (!inp || !listEl) return;
    const uin = (inp.value || '').trim();
    if (!/^\d{4,12}$/.test(uin)) { showToast('请输入正确的 QQ 号（纯数字）'); return; }
    listEl.style.display = 'block';
    listEl.innerHTML = '<div class="add-pl-empty">正在获取该 QQ 号的公开歌单...</div>';
    const res = await MusicAPI.qqUserPlaylists(uin);
    if (!res || !res.ok || !res.list || !res.list.length) {
      listEl.innerHTML = `<div class="add-pl-empty">${esc((res && res.error) || '没有找到公开歌单')}<br>请确认对方已在 QQ 音乐「隐私设置」中公开了主页</div>`;
      return;
    }
    listEl.innerHTML =
      `<div class="add-pl-empty" style="padding:8px 10px 12px">用户「${esc(res.nickname || uin)}」的公开歌单，点击即可导入</div>` +
      res.list.map(p => `<div class="qq-import-item" data-qqplid="${esc(p.id)}" data-qqplname="${esc(p.name)}">
        ${p.cover ? `<img class="qq-import-cover" src="${esc(p.cover)}" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none'">` : '<div class="qq-import-cover"></div>'}
        <span class="add-pl-item-name">${esc(p.name)}</span>
        <span class="add-pl-item-count">${p.count || 0} 首</span>
      </div>`).join('');
    $$('#qqImportList .qq-import-item').forEach(item => {
      item.addEventListener('click', async () => {
        const id = item.dataset.qqplid;
        const fallbackName = item.dataset.qqplname;
        if (!id) return;
        item.style.opacity = '.55';
        showToast('正在拉取歌单...');
        let d = null;
        try { d = await MusicAPI.playlistDetail(id, 'tx'); } catch (e) { d = null; }
        if (!d || !d.songs || !d.songs.length) { showToast('歌单加载失败或为空，请重试'); item.style.opacity = ''; return; }
        // 整份导入到我的歌单：重名自动编号，内部自动去重（与「收藏到我的歌单」一致）
        const base = String(d.name || fallbackName || 'QQ 音乐歌单').slice(0, 34);
        let name = base, n = 2;
        while (Store.getPlaylists().some(p => p.name === name)) name = base + ' (' + (n++) + ')';
        const pl = Store.createPlaylist(name);
        let added = 0;
        d.songs.forEach(s => { const r = Store.addSongToPlaylist(pl.id, s); if (r && r.ok) added++; });
        closeQQImport();
        showToast(added ? `已导入「${name}」· ${added} 首` : `「${name}」里的歌都已在我的歌单中`);
        renderMyPlaylists();
      });
    });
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
        <button class="hero-btn ghost" id="plImportQQ">导入 QQ 音乐歌单</button>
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
            <button class="pl-corner-del" data-act="del" title="删除歌单"><svg viewBox="0 0 24 24" width="13" height="13"><path fill="currentColor" d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg></button>
            <button class="pl-hover-play" data-act="play" title="播放歌单"><svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M8 5v14l11-7z"/></svg></button>
          </div>
          <div class="my-pl-name" data-act="open" title="${esc(pl.name)}">${esc(pl.name)}</div>
          <div class="my-pl-meta">${d.getMonth() + 1}月${d.getDate()}日创建</div>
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
    const importQQBtn = $('#plImportQQ');
    if (importQQBtn) importQQBtn.addEventListener('click', openQQImport);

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
            const origHtml = t.innerHTML;
            t.dataset.confirm = '1';
            t.classList.add('confirm');
            t.textContent = '确认?';
            setTimeout(() => { if (t.isConnected) { t.dataset.confirm = ''; t.classList.remove('confirm'); t.innerHTML = origHtml; } }, 3000);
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
      content.innerHTML = '<div class="empty-state"><svg viewBox="0 0 24 24" width="56" height="56"><path fill="currentColor" d="M13 3c-4.97 0-9 4.03-9 9H1l3.89 3.89.07.14L8.9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42C8.27 19.99 10.51 21 13 21c4.97 0 9-4.03 9-9s-4.03-9-9-9zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z"/></svg><h3>还没有播放记录</h3><p>播放的歌曲会出现在这里</p><button class="hero-btn empty-cta" id="recentEmptyGo">去发现页逛逛</button></div>';
      const go = $('#recentEmptyGo');
      if (go) go.addEventListener('click', () => renderDiscover());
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
        <div class="header-action-row">
          <button class="hero-btn" id="playRecents">▶ 播放全部</button>
          ${BatchBar.toggleBtnHtml()}
        </div>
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
          showToast(res.ready ? '音源已切换：' + ((res.meta && res.meta.name) || item.dataset.file)
            : res.loadError ? '切换失败，脚本加载错误：' + res.loadError
            : '音源已切换（脚本未就绪，请到设置查看日志）');
          // 同步刷新：侧边栏快切菜单 + 设置页音源列表（若在设置页）
          await Promise.all([refreshSourceFooter(), refreshSourceList(), refreshSourceStatus()]);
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

  /** 刷新设置页「当前音源状态」卡（导入/切换后即时更新，元素不存在时跳过） */
  async function refreshSourceStatus() {
    let status = { ready: false, meta: null };
    try { status = await window.melody.lxStatus(); } catch (e) { Logger.warn('settings', '读取音源状态失败', e); }
    const meta = status.meta || {};
    const set = (sel, v) => { const el = $(sel); if (el) el.textContent = v; };
    set('#srcStatusName', meta.name || '未加载');
    set('#srcStatusVersion', meta.version || '-');
    set('#srcStatusAuthor', meta.author || '-');
    const readyEl = $('#srcStatusReady');
    if (readyEl) {
      readyEl.textContent = status.ready ? '✓ 已就绪' : '✗ 未就绪';
      readyEl.style.color = status.ready ? '#34c759' : '#ff3b30';
    }
    set('#srcStatusDesc', meta.desc || '');
  }

  /** 刷新设置页音源列表（模块级：快切菜单与设置页共用，元素不存在时自动跳过） */
  async function refreshSourceList() {    const el = $('#sourceList');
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
        showToast(res.ready ? '音源已切换并生效'
          : res.loadError ? '切换失败，脚本加载错误：' + res.loadError
          : '音源已切换（脚本未就绪，请查看运行日志）');
        await Promise.all([refreshSourceList(), refreshSourceFooter(), refreshSourceStatus()]);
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
    try { status = await window.melody.lxStatus(); } catch (e) { Logger.warn('settings', '读取音源状态失败', e); }

    const meta = status.meta || {};
    const platforms = [['wy','网易云音乐'],['tx','QQ音乐'],['kw','酷我音乐'],['kg','酷狗音乐'],['mg','咪咕音乐']];

    content.innerHTML = `
      <div class="page-header">
        <h1>设置</h1>
        <p>音源管理、播放测试与软件信息</p>
      </div>

      <div class="profile-card">
        <h3>🎨 主题外观</h3>
        <p class="settings-desc">选择喜欢的配色，立即生效并记住选择</p>
        <div class="theme-grid">
          ${THEMES.map(t => `<div class="theme-card" data-theme-id="${t.id}" title="${t.desc}">
            <span class="theme-swatch" style="background:${t.color}"></span>
            <span class="theme-name">${t.name}</span>
          </div>`).join('')}
        </div>
      </div>

      <div class="profile-card">
        <h3>✨ 动态效果</h3>
        <p class="settings-desc">支持高清高分屏渲染与最小化自动节能暂停：细雨、飘雪、樱花、落叶与萤火自然飘舞，在播放栏上缘产生溅水、积雪、停歇交互；低配电脑自动降级保持流畅</p>
        <div class="fx-grid">
          ${FX_MODES.map(f => `<div class="fx-card${f.id === AmbientFX.getMode() ? ' active' : ''}" data-fx="${f.id}" title="${f.desc}">
            <span class="fx-icon">${f.icon}</span>
            <span class="fx-name">${f.name}</span>
          </div>`).join('')}
        </div>
      </div>

      <div class="profile-card">
        <h3>🎵 音源列表</h3>
        <div class="settings-row-between">
          <span class="settings-sub">点击「使用」切换音源，立即生效并记住选择</span>
          <button class="hero-btn btn-compact" id="importSourceBtn">📁 导入音源脚本</button>
        </div>
        <div id="sourceList" class="source-list"><div class="loading-small">加载中...</div></div>
      </div>

      <div class="profile-card">
        <h3>📦 当前音源状态</h3>
        <div class="src-status-grid">
          <div><span class="settings-sub">名称：</span><b id="srcStatusName">${esc(meta.name || '未加载')}</b></div>
          <div><span class="settings-sub">版本：</span><b id="srcStatusVersion">${esc(meta.version || '-')}</b></div>
          <div><span class="settings-sub">作者：</span><b id="srcStatusAuthor">${esc(meta.author || '-')}</b></div>
          <div><span class="settings-sub">状态：</span><b id="srcStatusReady" class="${status.ready ? 'status-ok' : 'status-err'}">${status.ready ? '✓ 已就绪' : '✗ 未就绪'}</b></div>
        </div>
        <div id="srcStatusDesc" class="src-status-desc">${esc(meta.desc || '')}</div>
      </div>

      <details class="profile-card settings-fold">
        <summary class="settings-fold-sum">
          <span>🧪 开发者与音源调试工具（播放链接测试）</span>
          <span class="fold-arrow">展开 ▾</span>
        </summary>
        <div class="settings-fold-body">
          <p class="settings-desc">输入歌曲信息，测试音源能否解析出播放链接（歌名有助于妖狐等 API 匹配）</p>
          <div class="test-bar">
            <select id="testPlatform" class="settings-input">
              ${platforms.map(p => `<option value="${p[0]}">${p[1]}</option>`).join('')}
            </select>
            <input type="text" id="testSongId" class="settings-input w-id" placeholder="歌曲 ID，如 186661" value="186661">
            <input type="text" id="testSongName" class="settings-input w-name" placeholder="歌名（可选）" value="稻香">
            <select id="testQuality" class="settings-input">
              <option value="128k">128k</option><option value="320k">320k</option><option value="flac">FLAC</option><option value="master">母带</option>
            </select>
            <button class="hero-btn btn-compact" id="runTest">开始测试</button>
          </div>
          <div id="testResult" class="test-result">点击"开始测试"运行...</div>
        </div>
      </details>

      <div class="profile-card">
        <h3>ℹ️ 关于软件</h3>
        <div class="about-row"><span class="about-label">软件名称</span><b>AX Music</b></div>
        <div class="about-row"><span class="about-label">版本</span><b>v${window.melody && window.melody.appVersion ? window.melody.appVersion : ""}</b></div>
        <div class="about-row"><span class="about-label">软件作用</span><b>本地音乐播放器：多平台搜索播放、歌词与封面、个性化推荐、沉浸式漫游</b></div>
        <div class="about-row"><span class="about-label">作者</span><b>by 东风敬我桂花酒</b></div>
        <div class="about-row"><span class="about-label">开源许可</span><b>Apache License 2.0</b></div>
        <div class="about-row"><span class="about-label">内核</span><b>${/Chrome\/([\d.]+)/.exec(navigator.userAgent) ? 'Chromium ' + /Chrome\/([\d.]+)/.exec(navigator.userAgent)[1] : 'Electron'}</b></div>
        <div class="about-row"><span class="about-label">音源框架</span><b>LX Music 音源脚本兼容沙箱（不内置音源，用户自备导入）</b></div>
        <div class="about-row"><span class="about-label">搜索模块</span><b>洛雪 renderer.js 内置搜索 1:1 移植（小蜗/小枸/小秋/小芸/小蜜/聚合大会）</b></div>
        <div class="about-row"><span class="about-label">推荐引擎</span><b>画像 + 时间衰减 + 内容相似度 + ε-greedy 探索 + MMR 多样性</b></div>
        <div class="about-row"><span class="about-label">功能特性</span><b>沉浸式歌词漫游 · 封面取色背景 · 多音源切换 · 智能推荐播放</b></div>
        <div class="about-disclaimer">
          本软件仅供学习交流使用，音乐版权归各平台及版权方所有，请支持正版音乐。
        </div>
      </div>
    `;

    // 主题选择
    applyTheme(document.documentElement.dataset.theme || DEFAULT_THEME);
    $$('.theme-card').forEach(card => {
      card.addEventListener('click', () => {
        const id = card.dataset.themeId;
        setTheme(id);
        const t = THEMES.find(x => x.id === id);
        showToast('已切换主题：' + (t ? t.name : id));
      });
    });

    // 动态效果选择
    $$('.fx-card').forEach(card => {
      card.addEventListener('click', () => { setWeatherFx(card.dataset.fx); pushTrayState(); });
    });

    $('#importSourceBtn').addEventListener('click', async () => {
      const res = await window.melody.lxSourceImport();
      if (res && res.imported) {
        // 主进程导入后已自动激活并加载新音源，这里只做提示与刷新
        if (res.activated && res.activated.error) {
          showToast(`「${res.activated.name}」加载失败，已恢复原音源（脚本可能与本机环境不兼容）`);
        } else if (res.activated) {
          showToast(res.activated.ready
            ? `已导入并启用音源：${res.activated.name}`
            : `已导入并启用「${res.activated.name}」，脚本初始化中，稍后自动就绪`);
        } else {
          showToast(`已导入 ${res.imported} 个音源脚本`);
        }
      } else if (res && res.error) {
        showToast('导入失败：' + res.error);
      }
      await Promise.all([refreshSourceList(), refreshSourceFooter(), refreshSourceStatus()]);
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
  const PLAYLIST_PLATFORMS = [
    { id: 'wy', label: '网易云' },
    { id: 'tx', label: 'QQ 音乐' },
    { id: 'kg', label: '酷狗音乐' }
  ];
  // 歌手搜索平台（与歌单一致：网易云 / QQ 音乐 / 酷狗音乐）
  const ARTIST_PLATFORMS = PLAYLIST_PLATFORMS;
  function plPlatformLabel(id) {
    const p = PLAYLIST_PLATFORMS.find(x => x.id === id);
    return p ? p.label : '网易云';
  }
  let currentSearchKeyword = '';
  let currentSearchSource = 'kg';
  let currentSearchScope = 'song';   // song | playlist | artist
  let currentPlPlatform = 'wy';      // 歌单搜索平台
  let currentArtistPlatform = 'wy';  // 歌手搜索平台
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
              btn.innerHTML = `<img class="song-cover" src="${esc(url)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-cover="${esc(url)}">`;
            }
          });
          // 正在播放的这首：底栏/详情页封面同步换成校正后的官方图
          // （跳过 drawer 重建——高频回调里重建几十行播放列表 DOM 是卡顿来源）
          if (isPlaying) updatePlayerBar(true);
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
            <button class="scope-tab${currentSearchScope === 'artist' ? ' active' : ''}" data-scope="artist">歌手</button>
            <button class="scope-tab${currentSearchScope === 'playlist' ? ' active' : ''}" data-scope="playlist">歌单</button>
          </div>
          <div class="source-tabs" id="sourceTabs"${currentSearchScope === 'song' ? '' : ' style="display:none"'}>
            ${SEARCH_SOURCES.map(s => `<button class="source-tab${s.id === currentSearchSource ? ' active' : ''}" data-source="${s.id}">${s.label}</button>`).join('')}
          </div>
          <div class="pl-tabs" id="plTabs"${currentSearchScope === 'playlist' ? '' : ' style="display:none"'}>
            ${PLAYLIST_PLATFORMS.map(p => `<button class="pl-tab${p.id === currentPlPlatform ? ' active' : ''}" data-platform="${p.id}">${p.label}</button>`).join('')}
          </div>
          <div class="pl-tabs" id="artistPlatTabs"${currentSearchScope === 'artist' ? '' : ' style="display:none"'}>
            ${ARTIST_PLATFORMS.map(p => `<button class="pl-tab${p.id === currentArtistPlatform ? ' active' : ''}" data-platform="${p.id}">${p.label}</button>`).join('')}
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
      $$('#plTabs .pl-tab').forEach(tab => {
        tab.addEventListener('click', () => {
          if (tab.dataset.platform === currentPlPlatform) return;
          currentPlPlatform = tab.dataset.platform;
          doSearch(currentSearchKeyword, null, 'playlist');
        });
      });
      $$('#artistPlatTabs .pl-tab').forEach(tab => {
        tab.addEventListener('click', () => {
          if (tab.dataset.platform === currentArtistPlatform) return;
          currentArtistPlatform = tab.dataset.platform;
          doSearch(currentSearchKeyword, null, 'artist');
        });
      });
      resultBox = $('#searchResults');
    } else {
      $$('#scopeTabs .scope-tab').forEach(t => t.classList.toggle('active', t.dataset.scope === currentSearchScope));
      $$('#sourceTabs .source-tab').forEach(t => t.classList.toggle('active', t.dataset.source === currentSearchSource));
      const st = $('#sourceTabs');
      if (st) st.style.display = currentSearchScope === 'song' ? '' : 'none';
      const pt = $('#plTabs');
      if (pt) pt.style.display = currentSearchScope === 'playlist' ? '' : 'none';
      $$('#plTabs .pl-tab').forEach(t => t.classList.toggle('active', t.dataset.platform === currentPlPlatform));
      const ap = $('#artistPlatTabs');
      if (ap) ap.style.display = currentSearchScope === 'artist' ? '' : 'none';
      $$('#artistPlatTabs .pl-tab').forEach(t => t.classList.toggle('active', t.dataset.platform === currentArtistPlatform));
    }

    // ---- 歌单搜索 ----
    if (currentSearchScope === 'playlist') {
      resultBox.innerHTML = `<div class="loading-small">正在${plPlatformLabel(currentPlPlatform)}搜索歌单「${esc(keyword)}」...</div>`;
      let pls = [];
      try { pls = await MusicAPI.searchPlaylists(keyword.trim(), 24, currentPlPlatform); } catch (e) { pls = []; }
      if (searchToken !== lastSearchToken) return;
      renderPlaylistResults(pls, keyword, resultBox);
      return;
    }

    // ---- 歌手搜索 ----
    if (currentSearchScope === 'artist') {
      const aLabel = plPlatformLabel(currentArtistPlatform);
      resultBox.innerHTML = `<div class="loading-small">正在${aLabel}搜索歌手「${esc(keyword)}」...</div>`;
      let artists = [];
      try { artists = await MusicAPI.searchArtists(keyword.trim(), 30, currentArtistPlatform); } catch (e) { artists = []; }
      if (searchToken !== lastSearchToken) return;
      renderArtistResults(artists, keyword, resultBox);
      return;
    }

    resultBox.innerHTML = skeletonSongs(8);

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

  /** 渲染搜索结果列表（含多平台分组筛选标签） + 封面补齐/校正 */
  function renderSearchList(songs, resultBox) {
    const SRC_NAMES = { wy: '网易云', tx: 'QQ音乐', kg: '酷狗', kw: '酷我', mg: '咪咕' };
    const getSrc = s => (s && (s.source || (s.lx && s.lx.source))) || 'other';
    const counts = {};
    songs.forEach(s => { const k = getSrc(s); counts[k] = (counts[k] || 0) + 1; });
    const platforms = Object.keys(counts).filter(k => k !== 'other');

    const renderRows = (list) => {
      const listEl = resultBox.querySelector('.lx-song-list');
      if (!listEl) return;
      listEl.innerHTML = `
        <div class="list-header lx-header"><span>#</span><span>歌曲名</span><span>艺术家</span><span>专辑名</span><span>时长</span></div>
        ${list.map((s, i) => lxSongRowHTML(s, i)).join('')}`;
      bindSongRows(list);
    };

    const filterHtml = `
      <div class="search-platform-pills">
        ${platforms.length > 1 ? `
          <button class="sp-pill active" data-sp="all">全部 <span>${songs.length}</span></button>
          ${platforms.map(p => `<button class="sp-pill" data-sp="${p}">${SRC_NAMES[p] || p} <span>${counts[p]}</span></button>`).join('')}
        ` : `<span class="search-count-tip">共找到 ${songs.length} 首单曲</span>`}
        <span class="sp-spacer"></span>
        ${BatchBar.toggleBtnHtml()}
      </div>`;

    resultBox.innerHTML = `${filterHtml}<div class="lx-song-list"></div>`;
    renderRows(songs);

    resultBox.querySelectorAll('.sp-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        resultBox.querySelectorAll('.sp-pill').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const sp = btn.dataset.sp;
        const filtered = sp === 'all' ? songs : songs.filter(s => getSrc(s) === sp);
        renderRows(filtered);
      });
    });

    // 封面校正：全部改用 QQ 音乐等官方渠道的准确专辑图（不信音源自带图）
    enrichSearchCovers(songs, resultBox);
  }

  /* ---------- 歌曲详情（点封面进入，大封面 + 歌词） ---------- */
  let detailSong = null;
  let detailFromSearch = false;
  let detailFromView = 'discover';
  let detailFromArtistId = null; // 从歌手页/专辑页进入详情时，返回用
  let detailFromArtistPlatform = null;
  let detailFromArtistMeta = null;
  let detailFromArtistFrom = null;
  let detailFromAlbumId = null;
  let detailFromAlbumPlatform = null;
  let currentPlaylistDetailId = null;  // 当前打开的自建歌单，供详情页返回时定位

  /**
   * 从歌曲详情页的歌手名跳转到歌手页。
   * 播放器里的歌曲通常只有歌手名字符串、没有歌手 id，所以先按名字做单曲搜索
   * 精确定位真实歌手 id（/search type=1 比 type=100 歌手搜索可靠得多：
   * 搜「宋冬野」时歌手搜索第一位是「马頔」，而单曲搜索能准确统计到 id=5073）。
   * 定位不到时才回退到歌手页搜索，且绝不盲目取第一个结果。
   */
  async function openArtistFromSong(song) {
    if (!song) return;
    const name = (song.artists && song.artists[0]) || String(song.artist || '').split(/\s*\/\s*/)[0].trim();
    if (!name) { showToast('这首歌没有歌手信息'); return; }
    showToast(`正在查找歌手「${name}」...`);
    // 1) 用单曲搜索按名字精确统计真实歌手 id（最可靠）
    let located = null;
    try { located = await MusicAPI.locateArtistId(name); } catch (e) { located = null; }
    if (located && located.id) {
      const meta = {
        id: located.id, name: located.name || name,
        cover: located.cover || '', alias: [], albumSize: 0, musicSize: 0, platform: 'wy'
      };
      openArtistView(located.id, 'songs', 'wy', meta, 'detail');
      return;
    }
    // 2) 兜底：按歌曲来源平台做歌手搜索，只接受精确同名，不盲取 list[0]
    const sp = song.source || (song.lx && song.lx.source) || '';
    const platform = sp === 'tx' ? 'tx' : sp === 'kg' ? 'kg' : 'wy';
    let list = [];
    try { list = await MusicAPI.searchArtists(name, 30, platform); } catch (e) { list = []; }
    if ((!list || !list.length) && platform !== 'wy') {
      try { list = await MusicAPI.searchArtists(name, 30, 'wy'); } catch (e) { list = []; }
    }
    const norm = s => String(s || '').toLowerCase().replace(/\s+/g, '');
    const hit = (list || []).find(a => norm(a.name) === norm(name));
    if (!hit) { showToast('没找到这位歌手，试试搜索页'); return; }
    openArtistView(hit.id, 'songs', hit.platform || platform, hit, 'detail');
  }

  async function openSongDetail(song, list) {
    if (!song) return;
    detailSong = song;
    detailFromSearch = currentView === 'search';
    detailFromView = currentView;
    detailFromArtistId = currentView === 'artist' && artistViewState ? artistViewState.id : null;
    detailFromArtistPlatform = currentView === 'artist' && artistViewState ? artistViewState.platform : null;
    detailFromArtistMeta = currentView === 'artist' && artistViewState ? artistViewState.meta : null;
    detailFromArtistFrom = currentView === 'artist' && artistViewState ? artistViewState.from : null;
    detailFromAlbumId = currentView === 'album' ? currentAlbumId : null;
    detailFromAlbumPlatform = currentView === 'album' ? currentAlbumPlatform : null;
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
    const disliked = Store.hasDislike(song);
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
              <p id="detailArtist"><span class="detail-artist-link" id="detailArtistLink" title="查看歌手主页">${esc(song.artist || '未知歌手')}</span>${song.album ? ' · ' + esc(song.album) : ''}</p>
              <div class="detail-actions">
                <button class="dact dact-primary" id="detailPlay" title="播放这首歌">
                  <svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>
                  <span>播放</span>
                </button>
                <button class="dact${liked ? ' liked' : ''}" id="detailLike" title="加入我喜欢的">
                  <svg viewBox="0 0 24 24" width="19" height="19"><path fill="currentColor" d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
                  <span class="dact-label">${liked ? '已喜欢' : '喜欢'}</span>
                </button>
                <button class="dact" id="detailShare" title="分享歌曲">
                  <svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92s2.92-1.31 2.92-2.92-1.31-2.92-2.92-2.92z"/></svg>
                  <span>分享</span>
                </button>
                <button class="dact" id="detailAddPl" title="加入我的歌单">
                  <svg viewBox="0 0 24 24" width="19" height="19"><path fill="currentColor" d="M3 10h12v2H3zm0-4h12v2H3zm0 8h8v2H3zm14-1v3h-3v2h3v3h2v-3h3v-2h-3v-3z"/></svg>
                  <span>加入歌单</span>
                </button>
                <button class="dact${disliked ? ' disliked' : ''}" id="detailDislike" title="不感兴趣，之后减少此类风格的推荐"${disliked ? ' disabled' : ''}>
                  <svg viewBox="0 0 24 24" width="19" height="19"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm5 11H7v-2h10v2z"/></svg>
                  <span class="dact-label">${disliked ? '已减少推荐' : '不感兴趣'}</span>
                </button>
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

    const artistLinkEl = $('#detailArtistLink');
    if (artistLinkEl) artistLinkEl.addEventListener('click', () => { if (detailSong) openArtistFromSong(detailSong); });
    $('#detailBack').addEventListener('click', () => {
      exitImmersive();
      if (detailFromAlbumId && detailFromView === 'album') {
        openAlbumView(detailFromAlbumId, detailFromAlbumPlatform);
      } else if (detailFromArtistId && detailFromView === 'artist') {
        openArtistView(detailFromArtistId, 'songs', detailFromArtistPlatform, detailFromArtistMeta, detailFromArtistFrom);
      } else if (detailFromSearch && currentSearchKeyword && lastSearchResults.length) {
        doSearch(currentSearchKeyword, currentSearchSource);
      } else if (detailFromView === 'favorite') renderFavorites();
      else if (detailFromView === 'playlists') {
        const pl = currentPlaylistDetailId && Store.getPlaylist(currentPlaylistDetailId);
        if (pl) renderPlaylistSongs(pl); else renderMyPlaylists();
      }
      else if (detailFromView === 'recommend') renderRecommend();
      else renderDiscover();
    });
    function syncDetailPlayState() {
      const btn = $('#detailPlay');
      const wrap = $('#detailCoverWrap');
      if (!btn || !detailSong) return;
      const cur = Player.currentSong();
      const audio = Player.getAudio();
      const isCurPlaying = !!(cur && String(cur.id) === String(detailSong.id) && audio && !audio.paused && !audio.ended);
      btn.innerHTML = isCurPlaying
        ? '<svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg><span>暂停</span>'
        : '<svg viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M8 5v14l11-7z"/></svg><span>播放</span>';
      if (wrap) wrap.classList.toggle('is-playing', isCurPlaying);
    }
    window.__syncDetailPlay = syncDetailPlayState;
    syncDetailPlayState();

    // 按钮闭包统一读 detailSong（切歌时 updateDetailForSong 会更新它），避免操作上一首歌
    $('#detailPlay').addEventListener('click', () => {
      const s = detailSong;
      if (!s) return;
      const cur = Player.currentSong();
      if (cur && String(cur.id) === String(s.id)) {
        Player.toggle();
        setTimeout(syncDetailPlayState, 50);
        return;
      }
      const queue = list && list.length ? list : Player.getQueue().map(q => q.song);
      const arr = queue && queue.length ? queue : [s];
      const idx = Math.max(0, arr.findIndex(x => String(x.id) === String(s.id)));
      Player.setQueue(arr, idx);
      updatePlayerBar();
      setTimeout(syncDetailPlayState, 80);
      showToast('开始播放');
    });
    $('#detailLike').addEventListener('click', () => {
      const s = detailSong;
      if (!s) return;
      const isLiked = Store.toggleFavorite(s);
      const btn = $('#detailLike');
      btn.classList.toggle('liked', isLiked);
      const lb = btn.querySelector('.dact-label');
      if (lb) lb.textContent = isLiked ? '已喜欢' : '喜欢';
      showToast(isLiked ? '已加入我喜欢的' : '已取消喜欢');
    });
    $('#detailShare').addEventListener('click', () => { if (detailSong) shareSong(detailSong); });
    $('#detailAddPl').addEventListener('click', () => { if (detailSong) openAddToPlaylist(detailSong); });
    const dislikeBtn = $('#detailDislike');
    if (dislikeBtn) dislikeBtn.addEventListener('click', () => {
      if (!detailSong) return;
      Store.addDislike(detailSong);
      dislikeBtn.classList.add('disliked');
      dislikeBtn.disabled = true;
      const lb = dislikeBtn.querySelector('.dact-label');
      if (lb) lb.textContent = '已减少推荐';
      showToast('已标记不感兴趣，将减少此类推荐');
    });

    // 歌词 / 评论 Tab 切换；评论每次打开都实时从网易云拉取（闭包读 detailSong，切歌后评论跟随新歌）
    let cmtLoadedFor = null;
    $$('.detail-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        $$('.detail-tab').forEach(t => t.classList.toggle('active', t === tab));
        const isLyric = tab.dataset.tab === 'lyric';
        $('#detailLyricBody').style.display = isLyric ? '' : 'none';
        $('#detailCmtBody').style.display = isLyric ? 'none' : '';
        const sortWrap = $('#cmtSortWrap');
        if (sortWrap) sortWrap.style.display = isLyric ? 'none' : '';
        const s = detailSong;
        if (!isLyric && s && cmtLoadedFor !== s.title + '|' + s.artist) {
          cmtLoadedFor = s.title + '|' + s.artist;
          loadSongComments(s);
        }
      });
    });
    // 评论排序切换：热门 / 最新
    $$('#cmtSortWrap .cmt-sort-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        if (btn.dataset.sort === cmtSort) return;
        cmtSort = btn.dataset.sort;
        $$('#cmtSortWrap .cmt-sort-btn').forEach(b => b.classList.toggle('active', b === btn));
        if (detailSong) loadSongComments(detailSong);
      });
    });
    // 无限滚动：接近底部自动加载下一页
    $('#detailCmtBody').addEventListener('scroll', () => {
      const box = $('#detailCmtBody');
      if (!box || box.style.display === 'none' || !detailSong) return;
      if (box.scrollTop + box.clientHeight >= box.scrollHeight - 280 && cmtHasMore && !cmtLoading) {
        loadSongComments(detailSong, { append: true });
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
    if (!box || !song) return;
    try {
      const text = await MusicAPI.getLyric(song.id, song);
      // 竞态保护：切歌后丢弃旧歌歌词，避免覆盖新歌
      const cur = Player.currentSong();
      if (!cur || String(cur.id) !== String(song.id)) return;
      const lines = MusicAPI.parseLyric(text);
      lyricLines = lines;
      // 详情歌词区可能已被 updateDetailForSong 重建，重新取一次引用
      const target = $('#detailLyricBody');
      if (!target) return;
      target.innerHTML = lines.length
        ? lines.map((l, i) => `<div class="lyric-line" data-i="${i}">${esc(l.text)}</div>`).join('')
        : '<div class="no-lyric">暂无歌词</div>';
    } catch (e) {
      const target = $('#detailLyricBody');
      if (target) target.innerHTML = '<div class="no-lyric">暂无歌词</div>';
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
    if (like) {
      const isLiked = Store.isFavorite(song.id);
      like.classList.toggle('liked', isLiked);
      const lb = like.querySelector('.dact-label');
      if (lb) lb.textContent = isLiked ? '已喜欢' : '喜欢';
    }
    // 功能按键状态：不感兴趣要跟随新歌刷新（旧版切歌后仍显示上一首的「已减少推荐」）
    const dislike = $('#detailDislike');
    if (dislike) {
      const isDisliked = Store.hasDislike(song);
      dislike.classList.toggle('disliked', isDisliked);
      dislike.disabled = isDisliked;
      const lb = dislike.querySelector('.dact-label');
      if (lb) lb.textContent = isDisliked ? '已减少推荐' : '不感兴趣';
    }
    // 评论计数清零，等新歌评论加载后回填
    const cmtCount = $('#cmtCount');
    if (cmtCount) cmtCount.textContent = '';
    const cmtBody = $('#detailCmtBody');
    if (cmtBody) { cmtBody.innerHTML = '<div class="no-lyric">切到「评论」查看</div>'; cmtBody.style.display = 'none'; }
    const lyricBody = $('#detailLyricBody');
    if (lyricBody) { lyricBody.style.display = ''; lyricBody.innerHTML = '<div class="no-lyric">加载歌词中...</div>'; }
    const tabLyric = $('.detail-tab[data-tab="lyric"]');
    if (tabLyric) $$('.detail-tab').forEach(t => t.classList.toggle('active', t === tabLyric));
    const sortWrap = $('#cmtSortWrap');
    if (sortWrap) sortWrap.style.display = 'none';
    // 主动加载新歌歌词（onSongChange 中的写入有竞态，这里以本函数为准）
    loadDetailLyric(song);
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
  let lastDrawerKey = '';
  function updatePlayerBar(skipDrawer) {
    const song = Player.currentSong();
    if (song) {
      $('#barTitle').textContent = song.title;
      $('#barArtist').textContent = song.artist;
      const cover = $('#barCover');
      cover.innerHTML = song.cover ? `<img src="${esc(song.cover)}" loading="lazy" referrerpolicy="no-referrer" decoding="async">` : '<svg viewBox="0 0 24 24" width="28" height="28"><path fill="currentColor" d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg>';
      $('#barLike').classList.toggle('active', Store.isFavorite(song.id));
    }
    // 播放队列没变时跳过 drawer 重建：封面校正等高频回调里全量重建
    // 几十行 DOM 是搜索列表封面补全卡顿的主要来源
    const key = song ? String(song.id) + '|' + Player.getCurrentIndex() + '|' + Player.getQueue().length : '';
    if (skipDrawer && key === lastDrawerKey) return;
    lastDrawerKey = key;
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
    } catch (e) { Logger.warn('session', '保存播放会话失败', e); }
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
      if (currentView === 'detail' && window.__syncDetailPlay) window.__syncDetailPlay();
      syncDiscoverPlayingState();
    }
    if (info.playing === false) saveSessionNow(); // 暂停时立即记录（进度/切歌状态）
    if (info.loading !== undefined) {
      $('#playBtn').classList.toggle('loading', info.loading);
      syncDiscoverPlayingState();
    }
    pushTrayState(); // 播放状态变化时同步托盘菜单（内部去重）
  }

  async function onSongChange(song) {
    saveSessionNow(); // 换歌立即记录新歌与队列
    updatePlayerBar();
    syncDiscoverPlayingState();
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
      // 详情页歌词由 updateDetailForSong→loadDetailLyric 负责（那里有竞态保护 + 独立 DOM），此处只更新侧边栏与桌面歌词
      if (currentView !== 'detail') {
        lyricLines = MusicAPI.parseLyric(text);
        $('#lyricBody').innerHTML = lyricLines.length
          ? lyricLines.map((l, i) => `<div class="lyric-line" data-i="${i}">${esc(l.text)}</div>`).join('')
          : '<div class="no-lyric">暂无歌词</div>';
      }
      lyricPush(true);
    } catch (e) {
      const cur = Player.currentSong();
      if (!cur || String(cur.id) !== String(song.id)) return;
      if (currentView !== 'detail') {
        $('#lyricBody').innerHTML = '<div class="no-lyric">暂无歌词</div>';
        lyricLines = [];
      }
      lyricPush(true);
    }
    pushTrayState(); // 切歌后同步托盘歌曲信息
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

  /* ---------- 托盘状态同步（QQ 音乐式托盘菜单） ---------- */
  let lastTrayPayload = '';
  function pushTrayState() {
    if (!window.melody || !window.melody.trayState) return;
    const song = Player.currentSong();
    const a = Player.getAudio();
    const payload = {
      title: song ? String(song.title || '') : '',
      artist: song ? String(song.artist || '') : '',
      playing: !!(a && !a.paused && !a.ended && a.currentTime > 0),
      volume: a ? Math.round(a.volume * 100) : 70,
      muted: !!(a && a.muted),
      fx: (window.AmbientFX && AmbientFX.getMode()) || 'none'
    };
    const key = JSON.stringify(payload);
    if (key === lastTrayPayload) return;
    lastTrayPayload = key;
    window.melody.trayState(payload);
  }
  function setVolumeUi(v) {
    const slider = $('#volume');
    if (slider) { slider.value = String(v); paintRange(slider); }
  }
  function bindTrayCmd() {
    if (!window.melody || !window.melody.onTrayCmd) return;
    window.melody.onTrayCmd(cmd => {
      if (cmd === 'playpause') { Player.toggle(); updatePlayerBar(); }
      else if (cmd === 'next') { Player.next(); updatePlayerBar(); }
      else if (cmd === 'prev') { Player.prev(); updatePlayerBar(); }
      else if (cmd && cmd.indexOf('volume:') === 0) {
        const arg = cmd.slice(7);
        const a = Player.getAudio();
        if (arg === 'mute') {
          a.muted = !a.muted;
        } else {
          const delta = parseInt(arg, 10) || 0;
          const v = Math.max(0, Math.min(100, Math.round(a.volume * 100) + delta));
          a.muted = false;
          Player.setVolume(v);
          setVolumeUi(v);
        }
        pushTrayState();
      }
      else if (cmd && cmd.indexOf('fx:') === 0) {
        AmbientFX.setWeatherFx(cmd.slice(3));
        pushTrayState();
      }
      else if (cmd === 'nav:settings') {
        exitImmersive();
        renderSettings();
      }
    });
  }

  window.showToast = showToast;
  DesktopLyric.init({ getLyricLines: () => lyricLines });
  BatchBar.init({
    onAddToPlaylist: list => { if (list.length) openAddToPlaylist(list); },
    onSelectAll: () => {
      const pairs = $$('.song-row').map(r => ({ row: r, song: lastBoundSongs[parseInt(r.dataset.idx)] }));
      const n = BatchBar.selectRows(pairs);
      if (n) showToast(`已选中 ${n} 首`);
    }
  });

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
    // 导入 QQ 音乐歌单弹窗
    const qqImportOv = $('#qqImportOverlay');
    if (qqImportOv) qqImportOv.addEventListener('click', e => { if (e.target === qqImportOv) closeQQImport(); });
    const qqImportCancel = $('#qqImportCancel');
    if (qqImportCancel) qqImportCancel.addEventListener('click', closeQQImport);
    const qqImportFetch = $('#qqImportFetch');
    if (qqImportFetch) qqImportFetch.addEventListener('click', doQQImportFetch);
    const qqImportInput = $('#qqImportInput');
    if (qqImportInput) qqImportInput.addEventListener('keydown', e => { if (e.key === 'Enter') doQQImportFetch(); });
    // 播放栏「把当前歌曲加入歌单」
    const barAddPl = $('#barAddPl');
    if (barAddPl) barAddPl.addEventListener('click', () => {
      const song = Player.currentSong();
      if (!song) { showToast('还没有正在播放的歌曲'); return; }
      openAddToPlaylist(song);
    });
    // Esc 关闭弹窗
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      if (qqImportOv && qqImportOv.style.display !== 'none') { closeQQImport(); return; }
      if (addPlOv && addPlOv.style.display !== 'none') { closeAddPl(); return; }
      if (currentView === 'immersive') exitImmersive();
    });

    // 桌面歌词：播放栏按钮开关
    const wlBtn = $('#wordLyricBtn');
    if (wlBtn) wlBtn.addEventListener('click', () => {
      if (!DesktopLyric.isOpen() && !Player.currentSong()) { showToast('先播放一首歌再开桌面歌词吧'); return; }
      DesktopLyric.toggle();
    });
    // 歌词窗口里的上一首/播放/下一首 → 主界面播放器
    if (window.melody.onLyricCmd) {
      window.melody.onLyricCmd(cmd => {
        if (cmd === 'toggle') Player.toggle();
        else if (cmd === 'prev') { Player.prev(); updatePlayerBar(); }
        else if (cmd === 'next') { Player.next(); updatePlayerBar(); }
      });
    }
    // 桌面歌词锁定 / 解锁时给出操作提示（锁定后鼠标穿透，必须知道怎么解开）
    if (window.melody.onLyricLock) window.melody.onLyricLock(on => {
      showToast(on ? '桌面歌词已锁定：Ctrl+Alt+L 或右键托盘图标解锁' : '桌面歌词已解锁，可拖动位置');
    });
    // 从托盘菜单打开歌词窗口时，主界面同步进入推送状态
    if (window.melody.onLyricOpened) window.melody.onLyricOpened(() => {
      if (DesktopLyric.isOpen()) return;
      DesktopLyric.setOpen(true);
      DesktopLyric.push();
    });
    // 歌词窗口被关掉（点 × 或托盘关闭）时同步按钮状态
    if (window.melody.onLyricClosed) window.melody.onLyricClosed(() => {
      DesktopLyric.setOpen(false);
    });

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
        exitImmersive();
        if (view === 'discover') renderDiscover();
        else if (view === 'recommend') renderRecommend();
        else if (view === 'favorite') renderFavorites();
        else if (view === 'playlists') renderMyPlaylists();
        else if (view === 'recent') renderRecent();
        else if (view === 'settings') renderSettings();
      });
    });

    // 前进 / 后退（页面导航历史）
    const navBackBtn = $('#navBackBtn');
    const navFwdBtn = $('#navFwdBtn');
    if (navBackBtn) navBackBtn.addEventListener('click', navBack);
    if (navFwdBtn) navFwdBtn.addEventListener('click', navForward);
    document.addEventListener('keydown', e => {
      if (!e.altKey) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); navBack(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); navForward(); }
    });
    // 沉浸页进入/退出时同步箭头可用状态
    new MutationObserver(updateNavArrows).observe(document.body, { attributes: true, attributeFilter: ['class'] });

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
    function renderHistorySuggest() {
      const hist = searchHistory().slice(0, 8);
      if (!hist.length) { closeSuggest(); return; }
      suggestWords = hist;
      suggestActive = -1;
      panel.innerHTML = `<div class="suggest-head"><span>最近搜索</span></div>` + hist.map((w, i) =>
        `<div class="suggest-item" data-i="${i}" role="option"><svg class="sg-mark" viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M13 3a9 9 0 0 0-9 9H1l3.89 3.89.07.14L9 12H6a7 7 0 1 1 2.05 4.95l-1.42 1.42A9 9 0 1 0 13 3zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z"/></svg><span>${esc(w)}</span></div>`
      ).join('');
      panel.classList.add('open');
      $$('#suggestPanel .suggest-item').forEach(it => {
        it.addEventListener('mousedown', e => {
          e.preventDefault();
          const w = suggestWords[parseInt(it.dataset.i)];
          if (w) { input.value = w; box.classList.toggle('has-text', !!w); closeSuggest(); doSearch(w); }
        });
      });
    }

    input.addEventListener('input', () => {
      if (!input.value.trim()) { suggestSeq++; renderHistorySuggest(); return; }
      doSuggest();
    });
    input.addEventListener('focus', () => {
      if (input.value.trim()) doSuggest();
      else renderHistorySuggest();
    });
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
      const labels = { loop: '列表循环', shuffle: '随机播放', single: '单曲循环', smart: '智能推荐播放' };
      const idx = modes.indexOf(Player.getMode());
      const nextMode = modes[(idx + 1) % modes.length];
      Player.setMode(nextMode);
      updateModeIcon(nextMode);
      showToast('播放模式：' + labels[nextMode]);
      $('#modeBtn').title = labels[nextMode];
    });
    updateModeIcon(Player.getMode());

    $('#recommendBtn').addEventListener('click', () => startRoaming());

    $('#progress').addEventListener('mousedown', () => seeking = true);
    $('#progress').addEventListener('input', e => {
      paintRange(e.target);
      $('#curTime').textContent = Player.fmtTime((e.target.value / 100) * (Player.getAudio().duration || 0));
    });
    $('#progress').addEventListener('change', e => {
      Player.seek(parseFloat(e.target.value)); seeking = false; paintRange(e.target);
    });
    $('#volume').addEventListener('input', e => { paintRange(e.target); Player.setVolume(parseInt(e.target.value)); pushTrayState(); });
    paintRange($('#progress'));
    paintRange($('#volume'));

    // 抽屉
    $('#playlistBtn').addEventListener('click', () => { updateDrawer(); $('#playlistDrawer').classList.toggle('open'); });
    const qBtn = $('#queueBtn');
    if (qBtn) qBtn.addEventListener('click', () => { updateDrawer(); $('#playlistDrawer').classList.toggle('open'); });
    $('#closeDrawer').addEventListener('click', () => $('#playlistDrawer').classList.remove('open'));

    // 键盘快捷键（排除 Alt/Ctrl/Meta 组合：Alt+方向键是页面导航，避免切歌冲突）
    document.addEventListener('keydown', e => {
      if (e.target.tagName === 'INPUT') return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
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

  /* ---------- 页面导航历史（前进 / 后退） ---------- */
  // 包装所有视图切换函数：主动导航入栈、后退/前进恢复，搜索框左侧箭头按钮 + Alt+方向键
  const NAV_ORIG = {
    renderDiscover, renderRecommend, renderFavorites, renderMyPlaylists,
    renderRecent, renderSettings, doSearch, openPlaylistView, openArtistView, openAlbumView
  };
  let navHistory = [];
  let navFuture = [];
  let navRestoring = false;

  function navSnapshot(args) {
    try { return JSON.parse(JSON.stringify(args)); } catch (_) { return []; }
  }
  function navKey(entry) {
    // 主键 = 函数名 + 首参数（歌手页切 tab / 同词换搜索类型时替换栈顶而非新增节点）
    return entry.name + '|' + String(entry.args && entry.args[0]);
  }
  function updateNavArrows() {
    const immersive = document.body.classList.contains('immersive');
    const b = $('#navBackBtn'), f = $('#navFwdBtn');
    if (b) b.disabled = immersive || navHistory.length < 2;
    if (f) f.disabled = immersive || !navFuture.length;
  }
  function wrapNav(name) {
    const orig = NAV_ORIG[name];
    return function (...args) {
      if (!navRestoring) {
        const entry = { name, args: navSnapshot(args) };
        const top = navHistory[navHistory.length - 1];
        if (top && navKey(top) === navKey(entry)) {
          navHistory[navHistory.length - 1] = entry; // 同页 tab/类型切换：替换栈顶
        } else {
          navHistory.push(entry);
          if (navHistory.length > 60) navHistory.shift();
          navFuture = [];
        }
        updateNavArrows();
      }
      return orig.apply(this, args);
    };
  }
  function navCall(entry) {
    navRestoring = true;
    try {
      const r = NAV_ORIG[entry.name].apply(null, entry.args);
      if (r && typeof r.then === 'function') {
        Promise.resolve(r).finally(() => { navRestoring = false; updateNavArrows(); });
      } else {
        navRestoring = false;
      }
    } catch (e) {
      navRestoring = false;
      updateNavArrows();
      throw e;
    }
  }
  function navCanBack() { return navHistory.length >= 2 && !document.body.classList.contains('immersive'); }
  function navCanForward() { return !!navFuture.length && !document.body.classList.contains('immersive'); }
  function navBack() {
    if (!navCanBack()) return;
    navFuture.push(navHistory.pop());
    updateNavArrows();
    navCall(navHistory[navHistory.length - 1]);
  }
  function navForward() {
    if (!navCanForward()) return;
    const next = navFuture.pop();
    navHistory.push(next);
    updateNavArrows();
    navCall(next);
  }
  // 安装包装（函数声明提升，此处重赋值后所有调用点均走包装版）
  const NAV_WRAPPED = {};
  Object.keys(NAV_ORIG).forEach(n => { NAV_WRAPPED[n] = wrapNav(n); });
  renderDiscover = NAV_WRAPPED.renderDiscover;
  renderRecommend = NAV_WRAPPED.renderRecommend;
  renderFavorites = NAV_WRAPPED.renderFavorites;
  renderMyPlaylists = NAV_WRAPPED.renderMyPlaylists;
  renderRecent = NAV_WRAPPED.renderRecent;
  renderSettings = NAV_WRAPPED.renderSettings;
  doSearch = NAV_WRAPPED.doSearch;
  openPlaylistView = NAV_WRAPPED.openPlaylistView;
  openArtistView = NAV_WRAPPED.openArtistView;
  openAlbumView = NAV_WRAPPED.openAlbumView;

  async function init() {
    bindAgreement();
    await Store.init();
    // 应用上次选择的主题（localStorage 已在 head 内联脚本中先行设置，这里以本地数据为准）
    // v2.0.16 起默认主题改为「竹青」：旧版未主动换过主题（仍是旧默认珊瑚）的一次性迁移
    try {
      const st = Store.getSettings() || {};
      if (!st['theme-jade-migrated']) {
        if (st.theme === 'coral' || localStorage.getItem('ax-theme') === 'coral') {
          st.theme = 'jade';
          localStorage.setItem('ax-theme', 'jade');
          Store.setSetting('theme', 'jade');
        }
        Store.setSetting('theme-jade-migrated', 1);
      }
      applyTheme(st.theme || localStorage.getItem('ax-theme') || DEFAULT_THEME);
    }
    catch (e) { applyTheme(DEFAULT_THEME); }
    // 动态效果：恢复上次的下雨 / 下雪 / 落叶设置
    try { applyWeatherFx((Store.getSettings() || {}).weatherFx || 'none'); } catch (e) { Logger.warn('init', '恢复动态效果失败', e); }
    Player.setCallbacks(onPlayerUpdate, onSongChange);
    Player.setExtender(extendQueueWithReco);
    Player.setOnNoSource(markSongUnplayable);
    bindEvents();
    initSidebarUX();
    startLyricSync();
    // 桌面歌词推送由 DesktopLyric 内部管理：开启歌词窗才启动 interval，关闭即停

    // 恢复上次播放状态：底部栏直接显示上次听的歌曲，点播放继续并跳回上次进度
    try {
      const sess = Store.getSession();
      if (sess && Array.isArray(sess.songs) && sess.songs.length) {
        Player.restore(sess.songs, sess.index || 0, sess.position || 0, sess.mode);
        const labels = { loop: '列表循环', shuffle: '随机播放', single: '单曲循环', smart: '智能推荐播放' };
        const mb = $('#modeBtn');
        if (mb && sess.mode && labels[sess.mode]) mb.title = labels[sess.mode];
        updateModeIcon(sess.mode);
      }
    } catch (e) { Logger.warn('init', '恢复上次播放会话失败', e); }
    bindTrayCmd();
    pushTrayState(); // 启动即同步一次托盘（歌曲/音量/动态效果）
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
