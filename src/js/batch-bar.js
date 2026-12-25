/**
 * 批量操作工具栏模块
 * 支持：
 * 1) 列表右上角「批量管理」显式开关（开启后单击歌曲行即可勾选）
 * 2) 任意歌曲列表中 Ctrl/Cmd/Shift + 点击 快捷多选
 */
window.BatchBar = (() => {
  const { $, $$, showToast } = window.UIUtils;

  let barEl = null;
  let batchMode = false;
  let selectedSongs = new Map(); // id -> song
  let _onAddToPlaylist = null;
  let _onSelectAll = null;

  function ensureBar() {
    if (barEl) return barEl;
    barEl = document.createElement('div');
    barEl.id = 'batchBar';
    barEl.className = 'batch-bar';
    barEl.innerHTML = `
      <span class="batch-count" id="batchLabel">已选 <b id="batchCount">0</b> 首</span>
      <div class="batch-actions">
        <button class="batch-btn" id="batchAll">全选</button>
        <button class="batch-btn primary" id="batchPlay">▶ 播放选中</button>
        <button class="batch-btn" id="batchAddPl">＋ 加入歌单</button>
        <button class="batch-btn ghost" id="batchClear">退出批量</button>
      </div>`;
    document.body.appendChild(barEl);

    barEl.querySelector('#batchAll').addEventListener('click', () => {
      if (_onSelectAll) _onSelectAll();
    });

    barEl.querySelector('#batchPlay').addEventListener('click', () => {
      const list = Array.from(selectedSongs.values());
      if (!list.length) { showToast('请先点击歌曲行勾选歌曲'); return; }
      Player.setQueue(list, 0);
      showToast(`开始播放选中的 ${list.length} 首歌曲`);
      clear();
    });

    barEl.querySelector('#batchAddPl').addEventListener('click', () => {
      const list = Array.from(selectedSongs.values());
      if (!list.length) { showToast('请先点击歌曲行勾选歌曲'); return; }
      if (_onAddToPlaylist) _onAddToPlaylist(list);
      clear();
    });

    barEl.querySelector('#batchClear').addEventListener('click', clear);
    return barEl;
  }

  function updateUI() {
    const bar = ensureBar();
    const count = selectedSongs.size;
    const label = bar.querySelector('#batchLabel');
    if (label) {
      label.innerHTML = count > 0
        ? `已选 <b id="batchCount">${count}</b> 首`
        : '批量模式 · <span style="opacity:.8">点击歌曲行即可勾选</span>';
    }
    bar.classList.toggle('open', count > 0 || batchMode);
    $$('[data-batch-toggle]').forEach(btn => {
      btn.classList.toggle('active', batchMode || count > 0);
      btn.textContent = (batchMode || count > 0) ? '✓ 退出批量' : '☰ 批量管理';
    });
  }

  function setBatchMode(on) {
    batchMode = !!on;
    document.body.classList.toggle('batch-mode', batchMode);
    if (!batchMode) {
      selectedSongs.clear();
      $$('.song-row.batch-selected').forEach(r => r.classList.remove('batch-selected'));
    }
    updateUI();
  }

  function toggleBatchMode() {
    if (batchMode || selectedSongs.size > 0) clear();
    else setBatchMode(true);
  }

  function clear() {
    batchMode = false;
    document.body.classList.remove('batch-mode');
    selectedSongs.clear();
    $$('.song-row.batch-selected').forEach(r => r.classList.remove('batch-selected'));
    updateUI();
  }

  function toggleRow(row, song) {
    if (!row || !song || !song.id) return;
    const key = String(song.id);
    if (selectedSongs.has(key)) {
      selectedSongs.delete(key);
      row.classList.remove('batch-selected');
    } else {
      selectedSongs.set(key, song);
      row.classList.add('batch-selected');
    }
    updateUI();
  }

  /** 批量选中（Shift 范围选 / 全选共用）：幂等，已选中的不重复加入 */
  function selectRows(pairs) {
    let added = 0;
    (pairs || []).forEach(({ row, song }) => {
      if (!song || !song.id) return;
      const key = String(song.id);
      if (!selectedSongs.has(key)) {
        selectedSongs.set(key, song);
        added++;
      }
      if (row) row.classList.add('batch-selected');
    });
    updateUI();
    return added;
  }

  function toggleBtnHtml() {
    const active = batchMode || selectedSongs.size > 0;
    return `<button class="batch-toggle-btn${active ? ' active' : ''}" data-batch-toggle="1" title="开启后直接点击歌曲行即可多选（也可随时按住 Ctrl 点击）">${active ? '✓ 退出批量' : '☰ 批量管理'}</button>`;
  }

  function init(options = {}) {
    if (options.onAddToPlaylist) _onAddToPlaylist = options.onAddToPlaylist;
    if (options.onSelectAll) _onSelectAll = options.onSelectAll;
    document.addEventListener('click', e => {
      const t = e.target.closest('[data-batch-toggle]');
      if (t) {
        e.preventDefault();
        toggleBatchMode();
      }
    });
  }

  return {
    init,
    toggleRow,
    selectRows,
    clear,
    setBatchMode,
    toggleBatchMode,
    isBatchMode: () => batchMode,
    hasSelection: () => selectedSongs.size > 0,
    toggleBtnHtml
  };
})();
