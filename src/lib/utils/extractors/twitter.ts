import { field, text, list, count, isRecord } from '../../core/json.js';
import type { MediaItem } from '../media.js';
import { fetch } from '../../core/http.js';

function bestVideo(variants: unknown[]) {
  let best: string | undefined,
    rate = -1;
  for (const variant of variants) {
    const url = text(variant, 'url');
    const bitrate = count(variant, 'bitrate') ?? 0;
    if (url && text(variant, 'content_type') === 'video/mp4' && bitrate > rate) {
      best = url;
      rate = bitrate;
    }
  }
  return best;
}
export const TWITTER_URL_REGEX =
  /https?:\/\/(?:www\.)?(?:fx|vx|fixup)?(?:twitter|x)\.com\/(?:[^/\s]+)\/status\/(?<id>\d+)/i;

export const TCO_URL_REGEX = /https?:\/\/t\.co\/(?<id>[\w-]+)/i;

/**
 * Resolve t.co short links to canonical tweet URL
 */
export async function resolveTco(url: string) {
  try {
    const res = await fetch(url, { method: 'HEAD', redirect: 'follow' });
    return res.url || url;
  } catch {
    return url;
  }
}

/**
 * Method 1: FxTwitter API (Fastest, rich metadata, all video variants).
 * Sourced from DeltaBox/PagerApi.
 */
async function extractViaFxTwitter(tweetId: string) {
  try {
    const apiUrl = `https://api.fxtwitter.com/status/${tweetId}`;
    const res = await fetch(apiUrl, {
      headers: {
        'user-agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        accept: 'application/json',
      },
    });

    if (!res.ok) return null;
    const data = await res.json();
    const tweet = field(data, 'tweet');
    if (!tweet) return null;
    const author = {
      name: text(tweet, 'author', 'name'),
      username: text(tweet, 'author', 'screen_name'),
    };
    const caption = text(tweet, 'text') || '';
    const items: MediaItem[] = [];
    const media = field(tweet, 'media');
    const all = list(media, 'all');
    const entries = all.length
      ? all.map((item) => ({ item, kind: text(item, 'type') }))
      : [
          ...list(media, 'photos').map((item) => ({ item, kind: 'photo' })),
          ...list(media, 'videos').map((item) => ({ item, kind: 'video' })),
        ];
    for (const { item: m, kind } of entries) {
      const video = kind === 'video' || kind === 'gif';
      const url = (video ? bestVideo(list(m, 'variants')) : undefined) || text(m, 'url');
      if (url && (video || kind === 'photo'))
        items.push({
          type: video ? 'video' : 'photo',
          url,
          thumbnailUrl: text(m, 'thumbnail_url'),
          width: count(m, 'width'),
          height: count(m, 'height'),
        });
    }
    if (items.length > 0) {
      return {
        platform: 'twitter',
        id: tweetId,
        caption,
        author,
        stats: {
          likes: count(tweet, 'likes') ?? count(tweet, 'favorites'),
          comments: count(tweet, 'replies'),
          shares: count(tweet, 'retweets'),
          views: count(tweet, 'views'),
        },
        items,
      };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Method 2: Fallback VxTwitter API
 */
async function extractViaVxTwitter(tweetId: string) {
  try {
    const res = await fetch(`https://api.vxtwitter.com/Twitter/status/${tweetId}`, {
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      },
    });

    if (!res.ok) return null;
    const data = await res.json();
    if (!isRecord(data) || data.error) return null;

    const items: MediaItem[] = [];

    if (data.mediaURLs && Array.isArray(data.mediaURLs)) {
      for (const mUrl of data.mediaURLs) {
        if (typeof mUrl !== 'string') continue;
        const isVideo =
          mUrl.includes('.mp4') || mUrl.includes('/video/') || data.hasMedia === 'video';

        items.push({
          type: isVideo ? 'video' : 'photo',
          url: mUrl,
        });
      }
    }

    if (items.length === 0) return null;

    return {
      platform: 'twitter',
      id: tweetId,
      caption: text(data, 'text') || '',
      author: {
        name: text(data, 'user_name'),
        username: text(data, 'user_screen_name'),
      },
      items,
    };
  } catch {
    return null;
  }
}

/**
 * Extract Twitter media chaining:
 * FxTwitter API -> VxTwitter
 */
export async function extractTwitter(inputUrl: string) {
  let url = inputUrl;
  if (TCO_URL_REGEX.test(url)) {
    url = await resolveTco(url);
  }

  const match = url.match(TWITTER_URL_REGEX);
  if (!match?.groups?.id) return null;
  const tweetId = match.groups.id;

  const fxResult = await extractViaFxTwitter(tweetId);
  if (fxResult && fxResult.items.length > 0) {
    return fxResult;
  }

  const vxResult = await extractViaVxTwitter(tweetId);
  if (vxResult && vxResult.items.length > 0) {
    return vxResult;
  }

  return null;
}
