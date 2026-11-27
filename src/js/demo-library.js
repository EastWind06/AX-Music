/**
 * DemoLibrary - 内置演示曲库
 * 使用 SoundHelix 提供的免费示例音频（CC 授权，可自由使用）
 * 目的：在线音源被风控/离线时，推荐引擎仍能完整演示
 * 每首歌带有多维标签，用于内容推荐与画像匹配
 */
const DemoLibrary = (() => {
  // 音频源（SoundHelix 免费示例，共 16 首不同旋律）
  const AUDIO = n => `https://www.soundhelix.com/examples/mp3/SoundHelix-Song-${n}.mp3`;
  // 封面使用渐变色生成的 SVG data URI
  function cover(c1, c2, label) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs><rect width="300" height="300" fill="url(#g)"/><text x="150" y="160" font-size="72" text-anchor="middle" fill="rgba(255,255,255,.85)" font-family="sans-serif">${label}</text></svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  // 歌曲数据：[标题, 歌手, 专辑, 音频序号, 时长(ms), 标签, 配色]
  const RAW = [
    ['晨光序曲', '林晓峰', '清晨的旋律', 1, 372000, ['流行','轻音乐','励志'], '#f6d365','#fda085','☀'],
    ['夏夜微风', '陈雨桐', '夏日记忆', 2, 341000, ['流行','民谣','抒情'], '#a1c4fd','#c2e9fb','🌙'],
    ['城市霓虹', 'ECHO乐队', '电子都市', 3, 398000, ['电子','舞曲'], '#667eea','#764ba2','⚡'],
    ['山间小调', '陈雨桐', '远方', 4, 325000, ['民谣','轻音乐'], '#11998e','#38ef7d','⛰'],
    ['追梦之路', '林晓峰', '励志精选', 5, 405000, ['励志','流行','摇滚'], '#f093fb','#f5576c','✦'],
    ['江南烟雨', '墨青', '国风集', 6, 358000, ['古风','古典','轻音乐'], '#c2c6fa','#8a7fd4','☔'],
    ['心跳频率', 'ECHO乐队', '电子都市', 7, 366000, ['电子','舞曲','流行'], '#ff6a88','#ff99ac','♥'],
    ['旧时光', '陈雨桐', '回忆录', 8, 312000, ['抒情','民谣','伤感'], '#e0c3fc','#8ec5fc','◷'],
    ['破晓之光', '极光乐团', '新生', 9, 425000, ['摇滚','励志'], '#fa709a','#fee140','★'],
    ['月光奏鸣', '墨青', '国风集', 10, 388000, ['古风','古典','抒情'], '#4facfe','#00f2fe','☾'],
    ['旋转木马', 'ECHO乐队', '欢乐颂', 11, 334000, ['电子','流行','轻音乐'], '#fbc2eb','#a6c1ee','🎠'],
    ['那些年少', '林晓峰', '青春纪念册', 12, 367000, ['民谣','青春','抒情'], '#43e97b','#38f9d7','✿'],
    ['深海回响', '极光乐团', '深蓝', 13, 412000, ['摇滚','电子'], '#2af598','#009efd','≈'],
    ['雪落无声', '墨青', '四季', 14, 345000, ['古风','轻音乐','抒情'], '#e0eafc','#cfdef3','❄'],
    ['青春不散', '林晓峰', '青春纪念册', 15, 379000, ['流行','青春','励志'], '#ffecd2','#fcb69f','✧'],
    ['午夜电台', '陈雨桐', '夜色', 16, 356000, ['抒情','爵士','伤感'], '#30cfd0','#330867','♫']
  ];

  const songs = RAW.map((r, i) => ({
    id: 'demo-' + (i + 1),
    title: r[0], artists: [r[1]], artist: r[1], album: r[2],
    audioNo: r[3],
    duration: r[4],
    tags: r[5],
    cover: cover(r[6], r[7], r[8]),
    url: AUDIO(r[3]),
    demo: true
  }));

  function getAll() { return songs.slice(); }

  function search(keyword) {
    const kw = keyword.toLowerCase();
    return songs.filter(s =>
      s.title.toLowerCase().includes(kw) ||
      s.artist.toLowerCase().includes(kw) ||
      s.tags.some(t => t.includes(kw)) ||
      s.album.toLowerCase().includes(kw)
    );
  }

  function getById(id) { return songs.find(s => String(s.id) === String(id)) || null; }
  function getPlaylists() {
    return [
      { id: 'demo-pl-1', name: '华语流行精选', cover: cover('#f6d365','#fda085','♪'), description: '好听的流行音乐', playCount: 128000, demo: true },
      { id: 'demo-pl-2', name: '电子律动', cover: cover('#667eea','#764ba2','⚡'), description: '节奏控的天堂', playCount: 96000, demo: true },
      { id: 'demo-pl-3', name: '古风雅韵', cover: cover('#c2c6fa','#8a7fd4','☔'), description: '一曲梦回江南', playCount: 75000, demo: true },
      { id: 'demo-pl-4', name: '治愈民谣', cover: cover('#11998e','#38ef7d','⛰'), description: '温暖你的耳朵', playCount: 88000, demo: true },
      { id: 'demo-pl-5', name: '摇滚现场', cover: cover('#fa709a','#fee140','★'), description: '燃爆每一个细胞', playCount: 112000, demo: true },
      { id: 'demo-pl-6', name: '深夜抒情', cover: cover('#30cfd0','#330867','♫'), description: '一个人的静谧时光', playCount: 65000, demo: true }
    ];
  }
  function getPlaylistSongs(id) {
    const map = {
      'demo-pl-1': [0,1,4,10,14],
      'demo-pl-2': [2,6,10,12],
      'demo-pl-3': [5,9,13],
      'demo-pl-4': [1,3,7,11],
      'demo-pl-5': [4,8,12],
      'demo-pl-6': [1,7,13,15]
    };
    return (map[id] || []).map(i => songs[i]);
  }

  return { getAll, search, getById, getPlaylists, getPlaylistSongs };
})();
