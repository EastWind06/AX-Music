/**
 * LX-Renderer-Search
 *
 * 1:1 复用 LX Music 2.12.6 renderer.js 内置搜索模块。
 * 源码来源：LX Music 安装包 resources/app.asar -> dist/renderer.js.map
 *   src/renderer/utils/musicSdk/{wy,kg,tx,kw,mg}/musicSearch.js
 *   src/renderer/utils/musicSdk/{wy,tx}/utils/*.js
 *   src/renderer/utils/musicSdk/utils.js
 *   src/renderer/utils/request.js
 *   src/common/utils/common.ts
 *
 * 这里只把 ESM import/export 改写成 CommonJS，搜索请求、解析、音质映射逻辑保持原样。
 */
const crypto = require('crypto');
const { URLSearchParams } = require('url');
const { lxRequest } = require('./lx-sandbox');

/* -------------------------------------------------------------------------- */
/* renderer/utils/request.js —— 对齐 needle + JSON 解析                       */
/* -------------------------------------------------------------------------- */
function httpFetchOnce(url, opts, body) {
  return new Promise((resolve, reject) => {
    lxRequest(url, { ...opts, body }, (err, resp) => {
      if (err) return reject(err);
      if (typeof resp.body === 'string') {
        try { resp.body = JSON.parse(resp.body); } catch (_) { /* 保留原始文本 */ }
      }
      resolve(resp);
    });
  });
}

function httpFetch(url, options = {}, retry = 2) {
  const opts = { ...options };
  opts.timeout = opts.timeout || 15000;

  let body = opts.body;
  if (opts.form) {
    body = new URLSearchParams(opts.form).toString();
    opts.headers = { ...(opts.headers || {}), 'Content-Type': 'application/x-www-form-urlencoded' };
    delete opts.form;
  }

  return {
    promise: httpFetchOnce(url, opts, body).catch(err => {
      const retryable = /Proxy CONNECT|ETIMEDOUT|ESOCKETTIMEDOUT|ECONNRESET|socket hang up|timeout/i.test(err.message || '');
      if (!retryable || retry <= 0) throw err;
      return new Promise(r => setTimeout(r, 250 * (retry + 1)))
        .then(() => httpFetch(url, options, retry - 1).promise);
    })
  };
}

/* -------------------------------------------------------------------------- */
/* common/utils/common.ts + renderer/utils/index.ts                           */
/* -------------------------------------------------------------------------- */
const numFix = n => n < 10 ? `0${n}` : n.toString();

const sizeFormate = size => {
  if (!size) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const number = Math.floor(Math.log(size) / Math.log(1024));
  return `${(size / Math.pow(1024, Math.floor(number))).toFixed(2)} ${units[number]}`;
};

const formatPlayTime = time => {
  const m = Math.trunc(time / 60);
  const s = Math.trunc(time % 60);
  return m == 0 && s == 0 ? '--/--' : numFix(m) + ':' + numFix(s);
};

const HTML_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', hellip: '…'
};
function decodeName(str = '') {
  if (str == null) return '';
  return String(str).replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (m, code) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x'
        ? parseInt(code.slice(2), 16)
        : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return HTML_ENTITIES[code.toLowerCase()] || m;
  });
}

/* -------------------------------------------------------------------------- */
/* renderer/utils/musicSdk/utils.js                                           */
/* -------------------------------------------------------------------------- */
const toMD5 = str => crypto.createHash('md5').update(String(str)).digest('hex');

const formatSingerName = (singers, nameKey = 'name', join = '、') => {
  if (Array.isArray(singers)) {
    const singer = [];
    singers.forEach(item => {
      const name = item[nameKey];
      if (!name) return;
      singer.push(name);
    });
    return decodeName(singer.join(join));
  }
  return decodeName(String(singers ?? ''));
};

/* -------------------------------------------------------------------------- */
/* renderer/utils/musicSdk/wy/utils/crypto.js                                 */
/* -------------------------------------------------------------------------- */
const WY_IV = Buffer.from('0102030405060708');
const WY_EAPI_KEY = 'e82ckenh8dichen8';
const aesEncrypt = (buffer, mode, key, iv) => {
  const cipher = crypto.createCipheriv(mode, key, iv);
  return Buffer.concat([cipher.update(buffer), cipher.final()]);
};

const eapi = (url, object) => {
  const text = typeof object === 'object' ? JSON.stringify(object) : object;
  const message = `nobody${url}use${text}md5forencrypt`;
  const digest = crypto.createHash('md5').update(message).digest('hex');
  const data = `${url}-36cd479b6b5-${text}-36cd479b6b5-${digest}`;
  return {
    params: aesEncrypt(Buffer.from(data), 'aes-128-ecb', WY_EAPI_KEY, '').toString('hex').toUpperCase()
  };
};

const eapiRequest = (url, data, httpsFallback = false) => {
  const scheme = httpsFallback ? 'https' : 'http';
  return httpFetch(`${scheme}://interface.music.163.com/eapi/batch`, {
    method: 'post',
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/60.0.3112.90 Safari/537.36',
      origin: 'https://music.163.com'
    },
    form: eapi(url, data)
  }).promise.then(resp => {
    // 部分网络环境下 HTTP 入口被 403，原接口不变，只加 HTTPS 兜底
    if (!httpsFallback && resp.statusCode !== 200) return eapiRequest(url, data, true);
    return resp;
  });
};

/* -------------------------------------------------------------------------- */
/* renderer/utils/musicSdk/tx/utils/crypto.js + index.js                      */
/* -------------------------------------------------------------------------- */
const PART_1_INDEXES = [23, 14, 6, 36, 16, 40, 7, 19];
const PART_2_INDEXES = [16, 1, 32, 12, 19, 27, 8, 5];
const SCRAMBLE_VALUES = [89, 39, 179, 150, 218, 82, 58, 252, 177, 52, 186, 123, 120, 64, 242, 133, 143, 161, 121, 179];

const pickHashByIdx = (hash, indexes) => indexes.map(idx => hash[idx]).join('');
const base64Encode = data => Buffer.from(data).toString('base64').replace(/[\\/+=]/g, '');

async function zzcSign(text) {
  const hash = crypto.createHash('sha1').update(text).digest('hex');
  const part1 = pickHashByIdx(hash, PART_1_INDEXES);
  const part2 = pickHashByIdx(hash, PART_2_INDEXES);
  const part3 = SCRAMBLE_VALUES.map((value, i) => value ^ parseInt(hash.slice(i * 2, i * 2 + 2), 16));
  const b64Part = base64Encode(part3).replace(/[\\/+=]/g, '');
  return `zzc${part1}${b64Part}${part2}`.toLowerCase();
}

const signRequest = async data => {
  const sign = await zzcSign(JSON.stringify(data));
  return httpFetch(`https://u.y.qq.com/cgi-bin/musics.fcg?sign=${sign}`, {
    method: 'post',
    headers: { 'User-Agent': 'QQMusic 14090508(android 12)' },
    body: data
  }).promise;
};

/* -------------------------------------------------------------------------- */
/* renderer/utils/musicSdk/kw/util.js                                         */
/* -------------------------------------------------------------------------- */
const formatSinger = rawData => String(rawData || '').replace(/&/g, '、');

/* -------------------------------------------------------------------------- */
/* renderer/utils/musicSdk/wy/musicSearch.js                                  */
/* -------------------------------------------------------------------------- */
const wyMusicSearch = {
  limit: 30,
  total: 0,
  page: 0,
  allPage: 1,
  musicSearch(str, page, limit) {
    return eapiRequest('/api/search/song/list/page', {
      keyword: str,
      needCorrect: '1',
      channel: 'typing',
      offset: limit * (page - 1),
      scene: 'normal',
      total: page == 1,
      limit
    }).then(({ body }) => body);
  },
  getSinger(singers) {
    const arr = [];
    singers.forEach(singer => arr.push(singer.name));
    return arr.join('、');
  },
  handleResult(rawList) {
    if (!rawList) return [];
    return rawList.map(item => {
      item = item.baseInfo.simpleSongData;
      const types = [];
      const _types = {};
      let size;

      if (item.privilege.maxBrLevel == 'hires') {
        size = item.hr ? sizeFormate(item.hr.size) : null;
        types.push({ type: 'flac24bit', size });
        _types.flac24bit = { size };
      }
      switch (item.privilege.maxbr) {
        case 999000:
          size = item.sq ? sizeFormate(item.sq.size) : null;
          types.push({ type: 'flac', size });
          _types.flac = { size };
        case 320000:
          size = item.h ? sizeFormate(item.h.size) : null;
          types.push({ type: '320k', size });
          _types['320k'] = { size };
        case 192000:
        case 128000:
          size = item.l ? sizeFormate(item.l.size) : null;
          types.push({ type: '128k', size });
          _types['128k'] = { size };
      }
      types.reverse();

      return {
        singer: this.getSinger(item.ar),
        name: item.name,
        albumName: item.al.name,
        albumId: item.al.id,
        source: 'wy',
        interval: formatPlayTime(item.dt / 1000),
        songmid: item.id,
        img: item.al.picUrl,
        lrc: null,
        types,
        _types,
        typeUrl: {}
      };
    });
  },
  search(str, page = 1, limit, retryNum = 0) {
    if (++retryNum > 3) return Promise.reject(new Error('try max num'));
    if (limit == null) limit = this.limit;
    return this.musicSearch(str, page, limit).then(result => {
      if (!result || result.code !== 200) return this.search(str, page, limit, retryNum);
      const list = this.handleResult(result.data.resources || []);
      if (list == null) return this.search(str, page, limit, retryNum);
      this.total = result.data.totalCount || 0;
      this.page = page;
      this.allPage = Math.ceil(this.total / this.limit);
      return { list, allPage: this.allPage, limit: this.limit, total: this.total, source: 'wy' };
    });
  }
};

/* -------------------------------------------------------------------------- */
/* renderer/utils/musicSdk/kg/musicSearch.js                                  */
/* -------------------------------------------------------------------------- */
const kgMusicSearch = {
  limit: 30,
  total: 0,
  page: 0,
  allPage: 1,
  musicSearch(str, page, limit) {
    const searchRequest = httpFetch(`http://songsearch.kugou.com/song_search_v2?platform=AndroidFilter&iscorrection=1&keyword=${encodeURIComponent(str)}&hifiquality=0&pagesize=${limit}&PrivilegeFilter=0&page=${page}`);
    return searchRequest.promise.then(({ body }) => body);
  },
  filterData(rawData) {
    const types = [];
    const _types = {};
    if (rawData.FileSize !== 0) {
      const size = sizeFormate(rawData.FileSize);
      types.push({ type: '128k', size, hash: rawData.FileHash });
      _types['128k'] = { size, hash: rawData.FileHash };
    }
    if (rawData.HQFileSize !== 0) {
      const size = sizeFormate(rawData.HQFileSize);
      types.push({ type: '320k', size, hash: rawData.HQFileHash });
      _types['320k'] = { size, hash: rawData.HQFileHash };
    }
    if (rawData.SQFileSize !== 0) {
      const size = sizeFormate(rawData.SQFileSize);
      types.push({ type: 'flac', size, hash: rawData.SQFileHash });
      _types.flac = { size, hash: rawData.SQFileHash };
    }
    if (rawData.ResFileSize !== 0) {
      const size = sizeFormate(rawData.ResFileSize);
      types.push({ type: 'flac24bit', size, hash: rawData.ResFileHash });
      _types.flac24bit = { size, hash: rawData.ResFileHash };
    }
    return {
      singer: decodeName(formatSingerName(rawData.Singers, 'name')),
      name: decodeName(`${rawData.OriSongName}${rawData.Suffix ? ` ${rawData.Suffix}` : ''}`),
      albumName: decodeName(rawData.AlbumName),
      albumId: rawData.AlbumID,
      songmid: rawData.Audioid,
      albumAudioId: rawData.MixSongID,
      source: 'kg',
      interval: formatPlayTime(rawData.Duration),
      _interval: rawData.Duration,
      img: null,
      lrc: null,
      otherSource: null,
      hash: rawData.FileHash,
      types,
      _types,
      typeUrl: {}
    };
  },
  handleResult(rawData) {
    const ids = new Set();
    const list = [];
    rawData.forEach(item => {
      const key = item.Audioid + item.FileHash;
      if (ids.has(key)) return;
      ids.add(key);
      list.push(this.filterData(item));
      for (const childItem of item.Grp) {
        const key = item.Audioid + item.FileHash;
        if (ids.has(key)) continue;
        ids.add(key);
        list.push(this.filterData(childItem));
      }
    });
    return list;
  },
  search(str, page = 1, limit, retryNum = 0) {
    if (++retryNum > 3) return Promise.reject(new Error('try max num'));
    if (limit == null) limit = this.limit;
    return this.musicSearch(str, page, limit).then(result => {
      if (!result || result.error_code !== 0) return this.search(str, page, limit, retryNum);
      const list = this.handleResult(result.data.lists);
      if (list == null) return this.search(str, page, limit, retryNum);
      this.total = result.data.total;
      this.page = page;
      this.allPage = Math.ceil(this.total / limit);
      return Promise.resolve({ list, allPage: this.allPage, limit, total: this.total, source: 'kg' });
    });
  }
};

/* -------------------------------------------------------------------------- */
/* renderer/utils/musicSdk/tx/musicSearch.js                                  */
/* -------------------------------------------------------------------------- */
const txMusicSearch = {
  limit: 50,
  total: 0,
  page: 0,
  allPage: 1,
  successCode: 0,
  musicSearch(str, page, limit, retryNum = 0) {
    if (retryNum > 5) return Promise.reject(new Error('搜索失败'));
    const searchRequest = signRequest({
      comm: {
        _channelid: '0',
        _os_version: '6.2.9200-2',
        ct: '19',
        cv: '2151',
        guid: '1F70E520B2EAA7D25E11760783C53CA9',
        patch: '118',
        psrf_access_token_expiresAt: 0,
        psrf_qqaccess_token: '',
        psrf_qqopenid: '',
        psrf_qqunionid: '',
        tmeAppID: 'qqmusic',
        tmeLoginType: 0,
        uin: '0',
        wid: '7223299733393904640'
      },
      'music.search.SearchCgiService': {
        module: 'music.search.SearchCgiService',
        method: 'DoSearchForQQMusicDesktop',
        param: {
          grp: 1,
          num_per_page: limit,
          page_num: page,
          query: str,
          remoteplace: 'txt.newclient.top',
          search_type: 0,
          searchid: this.getSearchId()
        }
      }
    });
    return searchRequest.then(({ body }) => {
      const req = body?.['music.search.SearchCgiService'] ?? body?.req;
      if (!req || body.code != this.successCode || req.code != this.successCode) {
        return this.musicSearch(str, page, limit, ++retryNum);
      }
      return req.data;
    });
  },
  getSearchId() {
    let guid = '';
    for (let i = 0; i < 32; i++) guid += Math.floor(Math.random() * 16).toString(16);
    return guid.toUpperCase() + String(Math.floor(Math.random() * 100000)).padStart(5, '0');
  },
  handleResult(rawList) {
    if (!rawList || !Array.isArray(rawList)) return [];
    const list = [];
    rawList.forEach(item => {
      if (!item.file?.media_mid) return;
      const types = [];
      const _types = {};
      const file = item.file;
      if (file.size_128mp3 != 0) {
        const size = sizeFormate(file.size_128mp3);
        types.push({ type: '128k', size });
        _types['128k'] = { size };
      }
      if (file.size_320mp3 !== 0) {
        const size = sizeFormate(file.size_320mp3);
        types.push({ type: '320k', size });
        _types['320k'] = { size };
      }
      if (file.size_flac !== 0) {
        const size = sizeFormate(file.size_flac);
        types.push({ type: 'flac', size });
        _types.flac = { size };
      }
      if (file.size_hires !== 0) {
        const size = sizeFormate(file.size_hires);
        types.push({ type: 'flac24bit', size });
        _types.flac24bit = { size };
      }
      let albumId = '';
      let albumName = '';
      if (item.album) {
        albumName = item.album.name;
        albumId = item.album.mid;
      }
      list.push({
        singer: formatSingerName(item.singer, 'name'),
        name: item.title,
        albumName,
        albumId,
        source: 'tx',
        interval: item.interval ? formatPlayTime(item.interval) : null,
        songId: item.id,
        albumMid: item.album?.mid ?? '',
        strMediaMid: item.file.media_mid,
        songmid: item.mid,
        img: (albumId === '' || albumId === '空')
          ? item.singer?.length ? `https://y.gtimg.cn/music/photo_new/T001R500x500M000${item.singer[0].mid}.jpg` : ''
          : `https://y.gtimg.cn/music/photo_new/T002R500x500M000${albumId}.jpg`,
        types,
        _types,
        typeUrl: {}
      });
    });
    return list;
  },
  search(str, page = 1, limit) {
    if (limit == null) limit = this.limit;
    return this.musicSearch(str, page, limit).then(({ body, meta }) => {
      const list = this.handleResult(body.song.list);
      this.total = meta.sum;
      this.page = page;
      this.allPage = Math.ceil(this.total / limit);
      return Promise.resolve({ list, allPage: this.allPage, limit, total: this.total, source: 'tx' });
    });
  }
};

/* -------------------------------------------------------------------------- */
/* renderer/utils/musicSdk/kw/musicSearch.js                                  */
/* -------------------------------------------------------------------------- */
const kwMusicSearch = {
  regExps: { mInfo: /level:(\w+),bitrate:(\d+),format:(\w+),size:([\w.]+)/ },
  limit: 30,
  total: 0,
  page: 0,
  allPage: 1,
  musicSearch(str, page, limit, httpsFallback = false) {
    const scheme = httpsFallback ? 'https' : 'http';
    return httpFetch(`${scheme}://search.kuwo.cn/r.s?client=kt&all=${encodeURIComponent(str)}&pn=${page - 1}&rn=${limit}&uid=794762570&ver=kwplayer_ar_9.2.2.1&vipver=1&show_copyright_off=1&newver=1&ft=music&cluster=0&strategy=2012&encoding=utf8&rformat=json&vermerge=1&mobi=1&issubtitle=1`).promise
      .then(resp => {
        // 部分网络环境下 HTTP 入口返回 404，洛雪原逻辑不变，这里只加 HTTPS 兜底
        if (!httpsFallback && resp.statusCode !== 200) return this.musicSearch(str, page, limit, true);
        return resp;
      });
  },
  handleResult(rawData) {
    const result = [];
    if (!rawData) return result;
    for (let i = 0; i < rawData.length; i++) {
      const info = rawData[i];
      const songId = info.MUSICRID.replace('MUSIC_', '');
      if (!info.N_MINFO) return null;
      const types = [];
      const _types = {};
      let infoArr = info.N_MINFO.split(';');
      for (let info of infoArr) {
        info = info.match(this.regExps.mInfo);
        if (info) {
          switch (info[2]) {
            case '4000':
              types.push({ type: 'flac24bit', size: info[4] });
              _types.flac24bit = { size: info[4].toLocaleUpperCase() };
              break;
            case '2000':
              types.push({ type: 'flac', size: info[4] });
              _types.flac = { size: info[4].toLocaleUpperCase() };
              break;
            case '320':
              types.push({ type: '320k', size: info[4] });
              _types['320k'] = { size: info[4].toLocaleUpperCase() };
              break;
            case '128':
              types.push({ type: '128k', size: info[4] });
              _types['128k'] = { size: info[4].toLocaleUpperCase() };
              break;
          }
        }
      }
      types.reverse();
      const interval = parseInt(info.DURATION);
      result.push({
        name: decodeName(info.SONGNAME),
        singer: formatSinger(decodeName(info.ARTIST)),
        source: 'kw',
        songmid: songId,
        albumId: decodeName(info.ALBUMID || ''),
        interval: Number.isNaN(interval) ? 0 : formatPlayTime(interval),
        albumName: info.ALBUM ? decodeName(info.ALBUM) : '',
        lrc: null,
        img: null,
        otherSource: null,
        types,
        _types,
        typeUrl: {}
      });
    }
    return result;
  },
  search(str, page = 1, limit, retryNum = 0) {
    if (retryNum > 2) return Promise.reject(new Error('try max num'));
    if (limit == null) limit = this.limit;
    return this.musicSearch(str, page, limit).then(({ body: result }) => {
      if (!result || (result.TOTAL !== '0' && result.SHOW === '0')) return this.search(str, page, limit, ++retryNum);
      const list = this.handleResult(result.abslist);
      if (list == null) return this.search(str, page, limit, ++retryNum);
      this.total = parseInt(result.TOTAL);
      this.page = page;
      this.allPage = Math.ceil(this.total / limit);
      return Promise.resolve({ list, allPage: this.allPage, total: this.total, limit, source: 'kw' });
    });
  }
};

/* -------------------------------------------------------------------------- */
/* renderer/utils/musicSdk/mg/musicSearch.js                                  */
/* -------------------------------------------------------------------------- */
const createSignature = (time, str) => {
  const deviceId = '963B7AA0D21511ED807EE5846EC87D20';
  const signatureMd5 = '6cdc72a439cef99a3418d2a78aa28c73';
  const sign = toMD5(`${str}${signatureMd5}yyapp2d16148780a1dcc7408e06336b98cfd50${deviceId}${time}`);
  return { sign, deviceId };
};

const mgMusicSearch = {
  limit: 20,
  total: 0,
  page: 0,
  allPage: 1,
  musicSearch(str, page, limit) {
    const time = Date.now().toString();
    const signData = createSignature(time, str);
    const searchRequest = httpFetch(`https://jadeite.migu.cn/music_search/v3/search/searchAll?isCorrect=0&isCopyright=1&searchSwitch=%7B%22song%22%3A1%2C%22album%22%3A0%2C%22singer%22%3A0%2C%22tagSong%22%3A1%2C%22mvSong%22%3A0%2C%22bestShow%22%3A1%2C%22songlist%22%3A0%2C%22lyricSong%22%3A0%7D&pageSize=${limit}&text=${encodeURIComponent(str)}&pageNo=${page}&sort=0&sid=USS`, {
      headers: {
        uiVersion: 'A_music_3.6.1',
        deviceId: signData.deviceId,
        timestamp: time,
        sign: signData.sign,
        channel: '0146921',
        'User-Agent': 'Mozilla/5.0 (Linux; U; Android 11.0.0; zh-cn; MI 11 Build/OPR1.170623.032) AppleWebKit/534.30 (KHTML, like Gecko) Version/4.0 Mobile Safari/534.30'
      }
    });
    return searchRequest.promise.then(({ body }) => body);
  },
  filterData(rawData) {
    const list = [];
    const ids = new Set();
    rawData.forEach(item => {
      item.forEach(data => {
        if (!data.songId || !data.copyrightId || ids.has(data.copyrightId)) return;
        ids.add(data.copyrightId);
        const types = [];
        const _types = {};
        data.audioFormats && data.audioFormats.forEach(type => {
          let size;
          switch (type.formatType) {
            case 'PQ':
              size = sizeFormate(type.asize ?? type.isize);
              types.push({ type: '128k', size });
              _types['128k'] = { size };
              break;
            case 'HQ':
              size = sizeFormate(type.asize ?? type.isize);
              types.push({ type: '320k', size });
              _types['320k'] = { size };
              break;
            case 'SQ':
              size = sizeFormate(type.asize ?? type.isize);
              types.push({ type: 'flac', size });
              _types.flac = { size };
              break;
            case 'ZQ24':
              size = sizeFormate(type.asize ?? type.isize);
              types.push({ type: 'flac24bit', size });
              _types.flac24bit = { size };
              break;
          }
        });
        let img = data.img3 || data.img2 || data.img1 || null;
        if (img && !/https?:/.test(data.img3)) img = 'http://d.musicapp.migu.cn' + img;
        list.push({
          singer: formatSingerName(data.singerList),
          name: data.name,
          albumName: data.album,
          albumId: data.albumId,
          songmid: data.songId,
          copyrightId: data.copyrightId,
          source: 'mg',
          interval: formatPlayTime(data.duration),
          img,
          lrc: null,
          lrcUrl: data.lrcUrl,
          mrcUrl: data.mrcurl,
          trcUrl: data.trcUrl,
          types,
          _types,
          typeUrl: {}
        });
      });
    });
    return list;
  },
  search(str, page = 1, limit, retryNum = 0) {
    if (++retryNum > 3) return Promise.reject(new Error('try max num'));
    if (limit == null) limit = this.limit;
    return this.musicSearch(str, page, limit).then(result => {
      if (!result || result.code !== '000000') return Promise.reject(new Error(result ? result.info : '搜索失败'));
      const songResultData = result.songResultData || { resultList: [], totalCount: 0 };
      const list = this.filterData(songResultData.resultList);
      if (list == null) return this.search(str, page, limit, retryNum);
      this.total = parseInt(songResultData.totalCount);
      this.page = page;
      this.allPage = Math.ceil(this.total / limit);
      return { list, allPage: this.allPage, limit, total: this.total, source: 'mg' };
    });
  }
};

const MODULES = { wy: wyMusicSearch, kg: kgMusicSearch, tx: txMusicSearch, kw: kwMusicSearch, mg: mgMusicSearch };

/**
 * 与洛雪搜索页一致：all 时并行搜索全部平台，按平台顺序拼接结果。
 */
/* ---------------- 网易云官方榜单（热歌榜/新歌榜，推荐候选池 + 发现页） ---------------- */
const CHART_IDS = { hot: 3778678, new: 3779629 }; // 网易云音乐热歌榜 / 新歌榜
const chartCache = { at: 0, hot: [], new: [], updateTime: '' };
const pad2 = n => String(n).padStart(2, '0');

async function fetchChart(id, limit) {
  const r = await httpFetch(`https://music.163.com/api/v3/playlist/detail?id=${id}&n=${limit}`, {
    headers: { Referer: 'https://music.163.com', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
  }).promise;
  const pl = r.body && r.body.playlist;
  if (!pl || !Array.isArray(pl.tracks) || !pl.tracks.length) throw new Error('榜单数据为空');
  const tracks = pl.tracks.map(t => ({
    id: String(t.id),
    songmid: String(t.id),
    source: 'wy',
    name: t.name || '',
    singer: (t.ar || []).map(a => a.name).join(' / '),
    albumName: (t.al && t.al.name) || '',
    img: ((t.al && t.al.picUrl) || '').replace(/^http:/, 'https:'),
    interval: `${pad2(Math.floor((t.dt || 0) / 60000))}:${pad2(Math.floor((t.dt || 0) / 1000) % 60)}`,
    types: t.hr ? [{ type: 'flac' }] : []
  }));
  let updateTime = '';
  try {
    const d = new Date(pl.updateTime);
    updateTime = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  } catch (_) { /* 无更新时间 */ }
  return { tracks, updateTime };
}

/** 获取热歌榜 + 新歌榜（30 分钟缓存） */
async function getCharts(limit = 100) {
  if (chartCache.hot.length && Date.now() - chartCache.at < 30 * 60 * 1000) {
    return { hot: chartCache.hot.slice(0, limit), new: chartCache.new.slice(0, limit), updateTime: chartCache.updateTime };
  }
  const [hot, nw] = await Promise.all([
    fetchChart(CHART_IDS.hot, limit).catch(() => ({ tracks: [], updateTime: '' })),
    fetchChart(CHART_IDS.new, limit).catch(() => ({ tracks: [], updateTime: '' }))
  ]);
  if (!hot.tracks.length && !nw.tracks.length) throw new Error('榜单获取失败');
  chartCache.hot = hot.tracks;
  chartCache.new = nw.tracks;
  chartCache.updateTime = hot.updateTime || nw.updateTime;
  chartCache.at = Date.now();
  return { hot: chartCache.hot.slice(0, limit), new: chartCache.new.slice(0, limit), updateTime: chartCache.updateTime };
}

async function search(keyword, source = 'all', limit = 30) {
  const sources = source === 'all' ? ['kg', 'wy', 'tx', 'kw', 'mg'] : [source];
  const results = [];
  // 与洛雪一样展示全部平台；这里串行执行，避免系统代理对并发 CONNECT 限流
  for (const id of sources) {
    try {
      const mod = MODULES[id];
      if (!mod) throw new Error('未知平台');
      const data = await mod.search(String(keyword).trim(), 1, limit);
      results.push({ source: id, list: data.list || [], total: data.total || 0 });
    } catch (err) {
      results.push({ source: id, list: [], error: err.message });
    }
  }

  const merged = [];
  results.forEach(r => merged.push(...r.list));
  return {
    songs: merged,
    results: results.reduce((acc, r) => { acc[r.source] = r.list; return acc; }, {}),
    errors: results.reduce((acc, r) => { if (r.error) acc[r.source] = r.error; return acc; }, {})
  };
}

module.exports = { search, getCharts, MODULES, httpFetch, sizeFormate, formatPlayTime, decodeName };
