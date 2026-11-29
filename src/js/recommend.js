/**
 * Recommender - 个性化推荐引擎
 *
 * 借鉴 QQ 音乐「私人漫游 / 每日推荐」的思路，实现混合推荐：
 *  1. 用户画像：从播放/跳过/收藏/搜索/时长等行为中学习偏好权重
 *  2. 基于内容：歌曲标签/歌手/风格的余弦相似度
 *  3. 协同信号：歌单共现（同歌单歌曲视为相似）
 *  4. 探索 vs 利用：ε-greedy 平衡「听你喜欢的」与「发现新歌」
 *  5. 多样性：MMR（最大边际相关性）去冗余
 *  6. 新鲜度：近期听过的降权，避免重复
 *  7. 可解释：为每首推荐生成推荐理由
 */
const Recommender = (() => {
  // 行为信号权重：收藏 > 听完 > 播放 > 跳过
  const SIGNAL_WEIGHT = {
    favorite: 5.0,
    complete: 3.0,
    play: 1.5,
    search: 1.0,
    skip: -2.0,
    unfavorite: -4.0
  };
  const HALF_LIFE = 7 * 24 * 3600 * 1000; // 行为半衰期 7 天
  const RECENT_PENALTY_HOURS = 6;

  let profile = { tags: {}, artists: {}, negTags: {}, negArtists: {}, totalWeight: 0 };

  /** 时间衰减函数 */
  function decay(ts) {
    const age = Date.now() - (ts || Date.now());
    return Math.pow(0.5, Math.max(0, age) / HALF_LIFE);
  }

  /** 从行为事件构建用户画像（dislikes 为「不感兴趣」负反馈） */
  function buildProfile(events, favorites, dislikes) {
    profile = { tags: {}, artists: {}, negTags: {}, negArtists: {}, totalWeight: 0 };
    const add = (dict, key, w) => {
      if (!key) return;
      dict[key] = (dict[key] || 0) + w;
    };

    events.forEach(e => {
      const base = SIGNAL_WEIGHT[e.type] || 0;
      if (!base) return;
      const w = base * decay(e.ts);
      (e.tags || []).forEach(t => add(profile.tags, t, w));
      if (e.artist) e.artist.split(',').forEach(a => add(profile.artists, a.trim(), w));
      profile.totalWeight += Math.abs(w);
    });

    // 收藏是强信号，额外加权
    favorites.forEach(f => {
      (f.tags || []).forEach(t => add(profile.tags, t, 3.0 * decay(f.ts)));
      if (f.artist) f.artist.split(',').forEach(a => add(profile.artists, a.trim(), 3.0 * decay(f.ts)));
    });

    // 负反馈：不感兴趣是持久意愿，不随时间衰减（半衰期外仍生效），
    // 且权重高于普通喜欢信号——用户明确表达过「别推这类」
    (dislikes || []).forEach(d => {
      (d.tags || []).forEach(t => add(profile.negTags, t, 2.5));
      if (d.artist) d.artist.split(',').forEach(a => add(profile.negArtists, a.trim(), 2.5));
    });

    // 归一化到 0~1
    const maxTag = Math.max(1, ...Object.values(profile.tags));
    Object.keys(profile.tags).forEach(k => profile.tags[k] /= maxTag);
    const maxArtist = Math.max(1, ...Object.values(profile.artists));
    Object.keys(profile.artists).forEach(k => profile.artists[k] /= maxArtist);
    const maxNegTag = Math.max(1, ...Object.values(profile.negTags));
    Object.keys(profile.negTags).forEach(k => profile.negTags[k] /= maxNegTag);
    const maxNegArtist = Math.max(1, ...Object.values(profile.negArtists));
    Object.keys(profile.negArtists).forEach(k => profile.negArtists[k] /= maxNegArtist);
    return profile;
  }

  /** 计算单曲与用户画像的匹配得分 */
  function contentScore(song) {
    const tags = song.tags || [];
    const artists = Array.isArray(song.artists) ? song.artists : (song.artist ? [song.artist] : []);
    let score = 0, hit = 0;
    tags.forEach(t => {
      if (profile.tags[t]) { score += profile.tags[t]; hit++; }
    });
    artists.forEach(a => {
      if (profile.artists[a]) { score += profile.artists[a] * 1.3; hit++; }
    });
    if (!hit) return 0;
    // 平均匹配 + 命中数加成
    return (score / hit) * (1 + Math.min(hit, 4) * 0.12);
  }

  /** 协同信号：歌曲与收藏歌曲共享歌手/标签的共现强度 */
  function collabScore(song, favorites) {
    let s = 0;
    favorites.forEach(f => {
      if (f.artist && artistsOf(song).some(a => f.artist.includes(a))) s += 0.35;
      const shared = (song.tags || []).filter(t => (f.tags || []).includes(t)).length;
      s += shared * 0.15;
    });
    return Math.min(s, 1.5);
  }

  function artistsOf(song) {
    return Array.isArray(song.artists) ? song.artists : (song.artist ? song.artist.split(',') : []);
  }

  /** 近期播放惩罚 */
  function freshnessPenalty(song, recentIds) {
    const idx = recentIds.indexOf(String(song.id));
    if (idx < 0) return 1;
    return Math.max(0.05, idx / recentIds.length);
  }

  /** 负反馈惩罚：命中「不感兴趣」的标签/歌手越多降权越狠（乘性，作用于所有分支含探索） */
  function dislikePenalty(song) {
    const artists = artistsOf(song);
    let hits = 0;
    (song.tags || []).forEach(t => { if (profile.negTags[t]) hits += 1.0; });
    artists.forEach(a => { if (profile.negArtists[a]) hits += 1.4; });
    if (!hits) return 1;
    // 乘性衰减：一次反馈显著少推，多次反馈趋近不再出现（「减少」而非一刀切屏蔽）
    return Math.pow(0.55, hits);
  }

  /** 生成推荐理由 */
  function makeReason(song, scores) {
    const artists = artistsOf(song);
    if (scores.artist > 0.5) return `你常听 ${artists[0]}`;
    const topTag = (song.tags || []).find(t => profile.tags[t] > 0.3);
    if (topTag) return `符合你喜欢的「${topTag}」`;
    if (scores.collab > 0.4) return '与你收藏的歌曲相似';
    if (scores.explore) return '帮你发现新风格';
    return '热门推荐';
  }

  /**  cosine 相似度（用于 MMR 多样性） */
  function similarity(a, b) {
    const ta = new Set(a.tags || []);
    const tb = new Set(b.tags || []);
    let inter = 0;
    ta.forEach(t => { if (tb.has(t)) inter++; });
    const union = ta.size + tb.size - inter;
    let sim = union ? inter / union : 0;
    if (artistsOf(a).some(x => artistsOf(b).includes(x))) sim += 0.4;
    return Math.min(sim, 1);
  }

  /**
   * 核心：生成推荐队列
   * @param {Array} candidates - 候选歌曲池
   * @param {Array} events - 行为事件
   * @param {Array} favorites - 收藏
   * @param {number} count - 需要数量
   * @param {number} exploreRate - 探索比例 0~1（越大越随机）
   */
  function recommend(candidates, events, favorites, count = 30, exploreRate = 0.2, dislikes = []) {
    buildProfile(events, favorites, dislikes);
    const recentIds = events.filter(e => e.type === 'play' || e.type === 'complete')
      .slice(-20).reverse().map(e => String(e.id));
    const dislikeKeys = new Set((dislikes || []).map(d => String(d.songId || d.id)));

    if (!candidates || candidates.length === 0) return [];

    // 1. 为每首候选打分（点过「不感兴趣」的同一首歌直接剔除）
    const scored = candidates.filter(song => !dislikeKeys.has(String(song.songId || song.id))).map(song => {
      const content = contentScore(song);
      const collab = collabScore(song, favorites);
      const fresh = freshnessPenalty(song, recentIds);
      const dl = dislikePenalty(song);
      const noise = Math.random() * 0.08; // 轻微随机扰动
      const explore = Math.random() < exploreRate;
      const baseScore = explore
        ? (0.3 + Math.random() * 0.5)   // 探索：随机分，但保留一定基础
        : (content * 0.75 + collab * 0.35 + 0.15); // 利用：偏好评分为主
      return {
        song,
        scores: { content, collab, fresh, explore },
        dl,
        score: baseScore * fresh * dl + noise * dl
      };
    });

    // 2. MMR 多样性选择：相关性 - λ * 与已选的最大相似度
    const lambda = 0.72; // 相关性权重，越小越多样
    const target = Math.min(count, scored.length);
    const selected = [];
    // 负反馈命中的歌垫底补位：候选充足时不出现（否则 MMR 的多样性红利会把
    // 分数低但风格独特的它们重新捞回前排），候选不足时才按分数补足
    const poolMain = scored.filter(x => x.dl >= 0.99).sort((a, b) => b.score - a.score);
    const poolBack = scored.filter(x => x.dl < 0.99).sort((a, b) => b.score - a.score);
    const pickFrom = (pool, selectedArr) => {
      let bestIdx = 0, bestMMR = -Infinity;
      for (let i = 0; i < pool.length; i++) {
        const cand = pool[i];
        let maxSim = 0;
        selectedArr.forEach(sel => {
          maxSim = Math.max(maxSim, similarity(cand.song, sel.song));
        });
        const mmr = lambda * cand.score - (1 - lambda) * maxSim;
        if (mmr > bestMMR) { bestMMR = mmr; bestIdx = i; }
      }
      return pool.splice(bestIdx, 1)[0];
    };
    while (selected.length < target) {
      const pool = poolMain.length ? poolMain : poolBack;
      const chosen = pickFrom(pool, selected);
      chosen.song.recoReason = makeReason(chosen.song, chosen.scores);
      chosen.song.recoScore = Math.min(99, Math.round(chosen.score * 70));
      selected.push(chosen);
    }

    return selected.map(s => s.song);
  }

  /** 获取画像摘要（用于 UI 展示） */
  function getProfileSummary() {
    const topTags = Object.entries(profile.tags)
      .sort((a, b) => b[1] - a[1]).slice(0, 10)
      .map(([tag, w]) => ({ tag, weight: w }));
    const topArtists = Object.entries(profile.artists)
      .sort((a, b) => b[1] - a[1]).slice(0, 10)
      .map(([artist, w]) => ({ artist, weight: w }));
    const negTagList = Object.entries(profile.negTags)
      .sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([tag, w]) => ({ tag, weight: w }));
    const negArtistList = Object.entries(profile.negArtists)
      .sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([artist, w]) => ({ artist, weight: w }));
    return { topTags, topArtists, negTags: negTagList, negArtists: negArtistList, totalWeight: profile.totalWeight };
  }

  return { recommend, buildProfile, getProfileSummary, contentScore };
})();
