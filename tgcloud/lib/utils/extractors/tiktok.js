import { fetch } from '../../core/http.js';

export const TIKTOK_VM_REGEX =
  /https?:\/\/(?:(?:vm|vt|www)\.)?(?:vx)?tiktok\.com\/(?:t\/)?(?<id>[a-zA-Z0-9_-]+)/i;

export const TIKTOK_URL_REGEX =
  /https?:\/\/(?:(?:www|m)\.)?(?:vx)?tiktok\.com\/(?:(?:embed|@[\w.-]*)\/)?(?:v(?:ideo)?|p(?:hoto)?)\/(?<id>\d+)/i;

export const TIKTOK_LIVE_REGEX =
  /https?:\/\/(?:(?:www|m)\.)?(?:vx)?tiktok\.com\/(?:@(?<username>[\w.-]+)\/)?live(?:\?[^\s"'<>]*)?/i;

export function isTikTokLiveUrl(url) {
  return TIKTOK_LIVE_REGEX.test(url) || url.includes('/live') || url.includes('ugbiz_name=LIVE');
}

function extractUniversalData(html) {
  const marker = 'id="__UNIVERSAL_DATA_FOR_REHYDRATION__"';
  const markerPos = html.indexOf(marker);
  if (markerPos === -1) return null;

  const bodyStart = html.indexOf('>', markerPos);
  if (bodyStart === -1) return null;

  const scriptEnd = html.indexOf('</script', bodyStart);
  if (scriptEnd === -1) return null;

  return html.substring(bodyStart + 1, scriptEnd);
}

/**
 * Resolve vm.tiktok.com / vt.tiktok.com short URLs
 */
export async function resolveTikTokShortUrl(url) {
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'user-agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      },
    });
    return res.url || url;
  } catch {
    return url;
  }
}

/**
 * Method 1: TikWM Guest API (GET + POST fallback, with hd=1).
 * From DeltaBox/PagerApi.
 */
async function extractViaTikWM(url) {
  const endpoints = ['https://www.tikwm.com/api/', 'https://tikwm.com/api/'];

  for (const endpoint of endpoints) {
    try {
      const getUrl = `${endpoint}?url=${encodeURIComponent(url)}&hd=1`;
      const res = await fetch(getUrl, {
        headers: {
          'user-agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          accept: 'application/json, text/plain, */*',
        },
      });

      if (res.ok) {
        const json = await res.json();
        if (json?.code === 0 && json.data) {
          return parseTikWMData(json.data);
        }
      }
    } catch {}

    try {
      const postRes = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
        body: `url=${encodeURIComponent(url)}&hd=1`,
      });

      if (postRes.ok) {
        const json = await postRes.json();
        if (json?.code === 0 && json.data) {
          return parseTikWMData(json.data);
        }
      }
    } catch {}
  }

  return null;
}

function parseTikWMData(data) {
  const items = [];

  if (Array.isArray(data.images) && data.images.length > 0) {
    for (const imgUrl of data.images) {
      items.push({
        type: 'photo',
        url: imgUrl,
      });
    }
  } else {
    const rawPlay = data.hdplay || data.play || data.wmplay;
    if (rawPlay) {
      const videoUrl = rawPlay.startsWith('http') ? rawPlay : `https://www.tikwm.com${rawPlay}`;

      items.push({
        type: 'video',
        url: videoUrl,
        thumbnailUrl: data.cover,
        width: data.width,
        height: data.height,
      });
    }
  }

  if (items.length === 0) return null;

  return {
    platform: 'tiktok',
    id: String(data.id || ''),
    caption: data.title || '',
    author: {
      name: data.author?.nickname,
      username: data.author?.unique_id,
    },
    stats: {
      likes: typeof data.digg_count === 'number' ? data.digg_count : undefined,
      comments: typeof data.comment_count === 'number' ? data.comment_count : undefined,
      views: typeof data.play_count === 'number' ? data.play_count : undefined,
      shares: typeof data.share_count === 'number' ? data.share_count : undefined,
    },
    items,
  };
}

/**
 * Method 2: Extract TikTok media via Web Rehydration Scraping
 */
async function extractViaWebRehydration(id) {
  try {
    const videoUrl = `https://www.tiktok.com/@_/video/${id}`;
    const res = await fetch(videoUrl, {
      headers: {
        'user-agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        accept:
          'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'accept-language': 'en-US,en;q=0.9',
      },
    });

    if (!res.ok) return null;
    const html = await res.text();

    const rawJson = extractUniversalData(html);
    if (!rawJson) return null;

    const data = JSON.parse(rawJson);
    const itemInfo = data?.__DEFAULT_SCOPE__?.['webapp.video-detail']?.itemInfo?.itemStruct;
    if (!itemInfo) return null;

    const items = [];

    if (Array.isArray(itemInfo.imagePost?.images) && itemInfo.imagePost.images.length > 0) {
      for (const img of itemInfo.imagePost.images) {
        const imgUrl = img.imageURL?.urlList?.[0] || img.displayImage?.urlList?.[0];
        if (imgUrl) {
          items.push({
            type: 'photo',
            url: imgUrl,
          });
        }
      }
    } else if (itemInfo.video?.playAddr) {
      items.push({
        type: 'video',
        url: itemInfo.video.playAddr,
        thumbnailUrl: itemInfo.video.cover,
        width: itemInfo.video.width,
        height: itemInfo.video.height,
      });
    }

    if (items.length === 0) return null;

    return {
      platform: 'tiktok',
      id: String(itemInfo.id || id),
      caption: itemInfo.desc || '',
      author: {
        name: itemInfo.author?.nickname,
        username: itemInfo.author?.uniqueId,
      },
      items,
    };
  } catch {
    return null;
  }
}

/**
 * Method 3: Extract TikTok LIVE stream details (Title, Host, Cover photo, Viewers)
 */
async function extractTikTokLive(url) {
  let title = 'TikTok LIVE';
  let coverUrl = '';
  let nickname = '';
  let username = '';
  let viewers;
  let isLiveActive = true;

  const urlMatch = url.match(/@(?<username>[\w.-]+)\/live/i);
  if (urlMatch?.groups?.username) {
    username = urlMatch.groups.username;
  }

  try {
    const res = await fetch(url, {
      redirect: 'follow',
      headers: {
        'user-agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        accept:
          'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'accept-language': 'en-US,en;q=0.9',
      },
    });

    const finalUrl = res.url || url;
    if (!username) {
      const matchFinal = finalUrl.match(/@(?<username>[\w.-]+)\/live/i);
      if (matchFinal?.groups?.username) {
        username = matchFinal.groups.username;
      }
    }

    const html = await res.text();
    const sigiMatch = html.match(/<script id="SIGI_STATE"[^>]*>([\s\S]*?)<\/script>/);
    if (sigiMatch) {
      try {
        const data = JSON.parse(sigiMatch[1]);

        const userInfo = data.LiveRoom?.liveRoomUserInfo;
        const liveRoom = userInfo?.liveRoom;
        const user = userInfo?.user;

        if (liveRoom?.title) title = liveRoom.title;
        if (typeof liveRoom?.status === 'number') {
          isLiveActive = liveRoom.status === 2;
        }
        coverUrl =
          liveRoom?.squareCoverImg ||
          liveRoom?.coverUrl ||
          user?.avatarLarger ||
          user?.avatarMedium ||
          '';
        if (user?.nickname) nickname = user.nickname;
        if (user?.uniqueId) username = user.uniqueId;
        viewers = liveRoom?.liveRoomStats?.userCount ?? liveRoom?.liveRoomStats?.enterCount;
      } catch {}
    }

    if (!coverUrl) {
      const coverMatch =
        html.match(/"squareCoverImg"\s*:\s*"([^"]+)"/) ||
        html.match(/"coverUrl"\s*:\s*"([^"]+)"/) ||
        html.match(/"avatarLarger"\s*:\s*"([^"]+)"/);
      if (coverMatch) {
        coverUrl = coverMatch[1].replace(/\\u002F/g, '/');
      }
    }
  } catch {}

  if (!coverUrl) {
    coverUrl =
      'https://p16-va-tiktok.ibyteimg.com/obj/musically-maliva-obj/c2ba83c0765971481b7a2d1e57c6b9bb.png';
  }

  const items = [
    {
      type: 'photo',
      url: coverUrl,
    },
  ];

  const status = isLiveActive ? 'Live' : 'Siaran berakhir';
  const notice = isLiveActive
    ? 'Siaran langsung TikTok tidak bisa diunduh sebagai MP4'
    : 'Siaran langsung ini sudah berakhir';

  const displayAuthor = username ? (username.startsWith('@') ? username : `@${username}`) : '';

  return {
    platform: 'tiktok',
    id: username || 'live',
    isLiveStream: true,
    caption: `[${status}] ${title}\n\n${notice}`,
    author: {
      name: nickname || displayAuthor || 'TikTok Creator',
      username: displayAuthor || undefined,
    },
    stats: {
      views: viewers,
    },
    items,
  };
}

/**
 * Extract TikTok media: TikWM API -> Web Rehydration Scraping -> LIVE stream extraction
 */
export async function extractTikTok(inputUrl) {
  let url = inputUrl;

  if (TIKTOK_VM_REGEX.test(url)) {
    url = await resolveTikTokShortUrl(url);
  }

  if (isTikTokLiveUrl(url)) {
    const liveResult = await extractTikTokLive(url);
    if (liveResult && liveResult.items.length > 0) {
      return liveResult;
    }
  }

  const tikwmResult = await extractViaTikWM(url);
  if (tikwmResult && tikwmResult.items.length > 0) {
    return tikwmResult;
  }

  const match = url.match(TIKTOK_URL_REGEX);
  if (match?.groups?.id) {
    const rehydResult = await extractViaWebRehydration(match.groups.id);
    if (rehydResult && rehydResult.items.length > 0) {
      return rehydResult;
    }
  }

  return null;
}
