/**
 * 批量操作工具栏模块
 * 支持在任意歌曲列表中使用 Ctrl/Cmd + 点击 多选歌曲，底部浮出批量操作栏
 */
window.BatchBar = (() => {
  const { $, $$, showToast } = window.UIUtils;

  let barEl = null;
  let selectedSongs = new Map(); // id -> song
  let _onAddToPlaylist = null;
  let _onSelectAll = null;

  function ensureBar() {
    if (barEl) return barEl;
    barEl = document.createElement('div');
    barEl.id = 'batchBar';
    barEl.className = 'batch-bar';
    barEl.innerHTML = `
      <span class="batch-count">已选 <b id="batchCount">0</b> 首</span>
      <div class="batch-actions">
        <button class="batch-btn" id="batchAll">全选</button>
        <button class="batch-btn primary" id="batchPlay">▶ 播放选中</button>
        <button class="batch-btn" id="batchAddPl">＋ 加入歌单</button>
        <button class="batch-btn ghost" id="batchClear">取消</button>
      </div>`;
    document.body.appendChild(barEl);

    barEl.querySelector('#batchAll').addEventListener('click', () => {
      if (_onSelectAll) _onSelectAll();
    });

    barEl.querySelector('#batchPlay').addEventListener('click', () => {
      const list = Array.from(selectedSongs.values());
      if (!list.length) return;
      Player.setQueue(list, 0);
      showToast(`开始播放选中的 ${list.length} 首歌曲`);
      clear();
    });

    barEl.querySelector('#batchAddPl').addEventListener('click', () => {
      const list = Array.from(selectedSongs.values());
      if (!list.length) return;
      if (_onAddToPlaylist) _onAddToPlaylist(list);
      clear();
    });

    barEl.querySelector('#batchClear').addEventListener('click', clear);
    return barEl;
  }

  function updateUI() {
    const bar = ensureBar();
    const count = selectedSongs.size;
    bar.querySelector('#batchCount').textContent = String(count);
    bar.classList.toggle('open', count > 0);
  }

  function clear() {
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

  function init(options = {}) {
    if (options.onAddToPlaylist) _onAddToPlaylist = options.onAddToPlaylist;
    if (options.onSelectAll) _onSelectAll = options.onSelectAll;
  }

  return { init, toggleRow, selectRows, clear, hasSelection: () => selectedSongs.size > 0 };
})();
