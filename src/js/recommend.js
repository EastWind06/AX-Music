/**
 * Recommender - 个性化推荐引擎
 *
 * 借鉴 QQ 音乐「私人漫游 / 每日推荐」的思路，实现混合推荐：
 *  1. 用户画像：从播放/跳过/收藏/搜索/时长等行为中学习偏好权重（带指数时间衰减与 [-1, 1] 归一化）
 *  2. 基于内容：歌曲标签/歌手/风格的匹配得分（统一多歌手分隔符解析）
 *  3. 协同信号：与收藏歌曲的精确歌手/标签共现强度
 *  4. 探索 vs 利用：ε-greedy 平衡「听你喜欢的」与「发现新歌」
 *  5. 多样性：MMR（最大边际相关性）去冗余 + 负反馈双池隔离
 *  6. 新鲜度：结合 6 小时时间窗与近期播放序号双重降权，避免重复
 *  7. 可解释：为每首推荐生成准确推荐理由（含歌手命中）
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
  const RECENT_PENALTY_HOURS = 12;
  const RECENT_PENALTY_MS = RECENT_PENALTY_HOURS * 3600 * 1000;
  const ARTIST_SEP_RE = /\s*(?:\/|,|，|、|;|&)\s*/;

  let profile = { tags: {}, artists: {}, negTags: {}, negArtists: {}, totalWeight: 0 };

  /** 统一拆分多歌手字符串或数组（兼容 "许嵩 / 何曼婷"、"A, B"、"A、B" 等格式） */
  function splitArtists(val) {
    if (!val) return [];
    const list = Array.isArray(val) ? val : String(val).split(ARTIST_SEP_RE);
    const out = [];
    const seen = new Set();
    for (const item of list) {
      const name = String(item || '').trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(name);
      }
    }
    return out;
  }

  function artistsOf(song) {
    if (!song) return [];
    if (Array.isArray(song.artists) && song.artists.length) return splitArtists(song.artists);
    return splitArtists(song.artist);
  }

  /** 时间衰减函数 */
  function decay(ts) {
    const age = Date.now() - (ts || Date.now());
    return Math.pow(0.5, Math.max(0, age) / HALF_LIFE);
  }

  /** 字典归一化：支持正负双向钳位到 [-1, 1]（正向字典则为 [0, 1]） */
  function normalizeDict(dict, allowNegative = false) {
    const vals = Object.values(dict);
    if (!vals.length) return;
    const maxPos = Math.max(1, ...vals.map(v => Math.abs(v)));
    Object.keys(dict).forEach(k => {
      const v = dict[k] / maxPos;
      dict[k] = allowNegative ? Math.max(-1, Math.min(1, v)) : Math.max(0, Math.min(1, v));
    });
  }

  /** 从行为事件构建用户画像（dislikes 为「不感兴趣」负反馈） */
  function buildProfile(events, favorites, dislikes) {
    profile = { tags: {}, artists: {}, negTags: {}, negArtists: {}, totalWeight: 0 };
    const add = (dict, key, w) => {
      if (!key) return;
      dict[key] = (dict[key] || 0) + w;
    };

    (events || []).forEach(e => {
      const base = SIGNAL_WEIGHT[e.type] || 0;
      if (!base) return;
      // 若事件带有播放完成度比例 (0~1)，对 play 信号做细粒度调节
      let mult = 1;
      if (e.type === 'play' && typeof e.ratio === 'number' && Number.isFinite(e.ratio)) {
        mult = e.ratio >= 0.8 ? 1.5 : e.ratio < 0.15 ? 0.4 : 1;
      }
      const w = base * mult * decay(e.ts);
      (e.tags || []).forEach(t => add(profile.tags, t, w));
      splitArtists(e.artists && e.artists.length ? e.artists : e.artist).forEach(a => add(profile.artists, a, w));
      profile.totalWeight += Math.abs(w);
    });

    // 收藏是强信号，额外加权
    (favorites || []).forEach(f => {
      const w = 3.0 * decay(f.ts);
      (f.tags || []).forEach(t => add(profile.tags, t, w));
      artistsOf(f).forEach(a => add(profile.artists, a, w));
    });

    // 负反馈：不感兴趣是持久意愿，不随时间衰减（半衰期外仍生效），
    // 且权重高于普通喜欢信号——用户明确表达过「别推这类」
    (dislikes || []).forEach(d => {
      (d.tags || []).forEach(t => add(profile.negTags, t, 2.5));
      artistsOf(d).forEach(a => add(profile.negArtists, a, 2.5));
    });

    normalizeDict(profile.tags, true);
    normalizeDict(profile.artists, true);
    normalizeDict(profile.negTags, false);
    normalizeDict(profile.negArtists, false);
    return profile;
  }

  /** 计算单曲的歌手最高匹配分与命中歌手名 */
  function artistMatch(song) {
    const artists = artistsOf(song);
    let best = 0;
    let matchedArtist = '';
    for (const a of artists) {
      const w = profile.artists[a] || 0;
      if (w > best) {
        best = w;
        matchedArtist = a;
      }
    }
    return { score: best, artist: matchedArtist };
  }

  /** 计算单曲与用户画像的匹配得分 */
  function contentScore(song) {
    const tags = song.tags || [];
    const artists = artistsOf(song);
    let score = 0, hit = 0;
    tags.forEach(t => {
      if (profile.tags[t]) { score += profile.tags[t]; hit++; }
    });
    artists.forEach(a => {
      if (profile.artists[a]) { score += profile.artists[a] * 1.3; hit++; }
    });
    if (!hit) return 0;
    // 平均匹配 + 命中数加成，并限制下界避免异常负分
    return Math.max(-0.5, (score / hit) * (1 + Math.min(hit, 4) * 0.12));
  }

  /** 协同信号：歌曲与收藏歌曲共享歌手（精确匹配）/标签的共现强度 */
  function collabScore(song, favorites) {
    const songArtists = new Set(artistsOf(song).map(a => a.toLowerCase()));
    const songTags = song.tags || [];
    let s = 0;
    (favorites || []).forEach(f => {
      const favArtists = artistsOf(f);
      if (favArtists.some(a => songArtists.has(a.toLowerCase()))) s += 0.35;
      if (songTags.length && f.tags && f.tags.length) {
        const shared = songTags.filter(t => f.tags.includes(t)).length;
        s += shared * 0.15;
      }
    });
    return Math.min(s, 1.5);
  }

  /** 近期播放惩罚：结合 6 小时时间窗 + 最近 20 条播放位置 */
  function freshnessPenalty(song, recentIds, recentTsMap) {
    const id = String(song.id);
    let penalty = 1;
    const lastTs = recentTsMap.get(id);
    if (lastTs) {
      const age = Math.max(0, Date.now() - lastTs);
      if (age < RECENT_PENALTY_MS) {
        // 刚播过降到 0.08，随时间线性恢复到 1.0（6 小时后完全恢复）
        penalty = Math.min(penalty, 0.08 + 0.92 * (age / RECENT_PENALTY_MS));
      }
    }
    const idx = recentIds.indexOf(id);
    if (idx >= 0) {
      penalty = Math.min(penalty, Math.max(0.15, (idx + 1) / (recentIds.length + 1)));
    }
    return penalty;
  }

  /** 负反馈惩罚：按归一化权重加权累乘（反馈次数越多降权越狠） */
  function dislikePenalty(song) {
    const artists = artistsOf(song);
    let hits = 0;
    (song.tags || []).forEach(t => {
      const w = profile.negTags[t];
      if (w > 0) hits += 0.6 + 0.8 * w;
    });
    artists.forEach(a => {
      const w = profile.negArtists[a];
      if (w > 0) hits += 0.8 + 1.2 * w;
    });
    if (!hits) return 1;
    return Math.pow(0.55, hits);
  }

  /** 生成推荐理由 */
  function makeReason(song, scores) {
    if (scores.artist > 0.5 && scores.matchedArtist) return `你常听 ${scores.matchedArtist}`;
    const topTag = (song.tags || []).find(t => profile.tags[t] > 0.3);
    if (topTag) return `符合你喜欢的「${topTag}」`;
    if (scores.collab > 0.4) return '与你收藏的歌曲相似';
    if (scores.explore) return '帮你发现新风格';
    return '热门推荐';
  }

  /** Jaccard + 歌手相似度（用于 MMR 多样性，加强同歌手防连推） */
  function similarity(a, b) {
    const ta = new Set(a.tags || []);
    const tb = new Set(b.tags || []);
    let inter = 0;
    ta.forEach(t => { if (tb.has(t)) inter++; });
    const union = ta.size + tb.size - inter;
    let sim = union ? inter / union : 0;
    const artB = new Set(artistsOf(b).map(x => x.toLowerCase()));
    if (artistsOf(a).some(x => artB.has(x.toLowerCase()))) sim += 0.65;
    return Math.min(sim, 1);
  }

  /** 按歌名+主歌手生成去重键，防止跨平台同一首歌重复上榜 */
  function songDedupKey(song) {
    const t = String(song && song.title || '').toLowerCase().replace(/[\s（()）【】\[\]-—_·'.!！?？]/g, '');
    const a = artistsOf(song)[0] ? artistsOf(song)[0].toLowerCase() : '';
    return t + '|' + a;
  }

  /**
   * 核心：生成推荐队列
   * @param {Array} candidates - 候选歌曲池
   * @param {Array} events - 行为事件
   * @param {Array} favorites - 收藏
   * @param {number} count - 需要数量
   * @param {number} exploreRate - 探索比例 0~1（越大越随机）
   * @param {Array} dislikes - 「不感兴趣」列表
   * @param {Set|Array} excludeIds - 会话内已推过/已在队列/已知无音源的 ID 集合（优先排除）
   */
  function recommend(candidates, events, favorites, count = 30, exploreRate = 0.2, dislikes = [], excludeIds = null) {
    buildProfile(events, favorites, dislikes);
    const playEvents = (events || []).filter(e => e.type === 'play' || e.type === 'complete');
    const recentIds = playEvents.slice(-40).reverse().map(e => String(e.id));
    const recentTsMap = new Map();
    playEvents.forEach(e => {
      const k = String(e.id);
      const ts = e.ts || 0;
      if (!recentTsMap.has(k) || ts > recentTsMap.get(k)) recentTsMap.set(k, ts);
    });
    const dislikeKeys = new Set((dislikes || []).map(d => String(d.songId || d.id)));
    const excludeSet = excludeIds
      ? (excludeIds instanceof Set ? excludeIds : new Set(Array.from(excludeIds).map(String)))
      : null;

    if (!candidates || candidates.length === 0) return [];

    // 0. 跨平台同名同歌手去重 + 过滤不感兴趣
    const seenTitleArtist = new Set();
    const cleanCandidates = [];
    for (const song of candidates) {
      if (!song) continue;
      if (dislikeKeys.has(String(song.songId || song.id))) continue;
      const dk = songDedupKey(song);
      if (dk !== '|' && seenTitleArtist.has(dk)) continue;
      seenTitleArtist.add(dk);
      cleanCandidates.push(song);
    }

    // 1. 优先从未曝光/不在队列的候选里选；不足时再用非不感兴趣的歌曲补齐
    const primary = excludeSet
      ? cleanCandidates.filter(s => !excludeSet.has(String(s.id)) && !excludeSet.has(String(s.songId || '')))
      : cleanCandidates;
    const secondary = excludeSet
      ? cleanCandidates.filter(s => excludeSet.has(String(s.id)) || excludeSet.has(String(s.songId || '')))
      : [];

    const scoreList = (list, repeatPenalty = 1) => list.map(song => {
      const content = contentScore(song);
      const collab = collabScore(song, favorites);
      const artMatch = artistMatch(song);
      const fresh = freshnessPenalty(song, recentIds, recentTsMap);
      const dl = dislikePenalty(song);
      const noise = Math.random() * 0.16;
      const explore = Math.random() < exploreRate;
      const baseScore = explore
        ? (0.3 + Math.random() * 0.55)
        : Math.max(0.05, content * 0.72 + collab * 0.35 + 0.15);
      return {
        song,
        scores: {
          content,
          collab,
          artist: artMatch.score,
          matchedArtist: artMatch.artist,
          fresh,
          explore
        },
        dl,
        score: (baseScore * fresh * dl + noise * dl) * repeatPenalty
      };
    });

    const scored = scoreList(primary, 1).concat(
      primary.length < count ? scoreList(secondary, 0.25) : []
    );

    // 2. MMR 多样性选择：相关性 - λ * 与已选的最大相似度
    const lambda = 0.68;
    const target = Math.min(count, scored.length);
    const selected = [];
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
      chosen.song.recoScore = Math.max(10, Math.min(99, Math.round(chosen.score * 70)));
      selected.push(chosen);
    }

    return selected.map(s => s.song);
  }

  /** 获取画像摘要（用于 UI 展示） */
  function getProfileSummary() {
    const topTags = Object.entries(profile.tags)
      .filter(([, w]) => w > 0)
      .sort((a, b) => b[1] - a[1]).slice(0, 10)
      .map(([tag, w]) => ({ tag, weight: w }));
    const topArtists = Object.entries(profile.artists)
      .filter(([, w]) => w > 0)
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
